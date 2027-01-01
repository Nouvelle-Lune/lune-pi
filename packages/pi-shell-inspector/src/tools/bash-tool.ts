/**
 * The `bash` tool pi-shell-inspector registers in place of pi's built-in one.
 *
 * pi uses the definition registered under an existing name instead of the built-in one.
 * `mode: "foreground"` (the default) delegates the call to the built-in bash tool;
 * `mode: "background"` starts a managed shell job whose execution continues after the call returned
 * and is reported by the shell dock. A foreground call runs on a backend `ForegroundRuns` lends it,
 * so the user can move it to a background shell while it runs; the call then answers at once.
 *
 * pi's `withBuiltInRenderers` only fills renderers a definition does not supply, so the wrapper
 * ships its own: a foreground row delegates to the built-in bash renderers (keeping the standard
 * `$ <command>` look and never drifting from it), while a background row renders empty because the
 * detached job is reported by the shell dock and the `/shell` inspector, not by a transcript row
 * that could never stream the output. A moved foreground row keeps the output it streamed.
 *
 * The same module also defines the lifecycle controls for background mode: `background_shell`, the
 * pull side (the immediate `bash` result cannot report a detached job, so the model needs a way to
 * ask for a job's current status or intermediate output before the completion notification
 * arrives), and `kill_background_shell`, which stops one managed job through its job id instead of
 * a pid. All definitions of one extension load share its `ShellManager`, so a job started through
 * one is visible to the others.
 */
import {
    createBashTool,
    createBashToolDefinition,
    defineTool,
    type BashToolDetails,
    type ContextEvent,
    type AgentToolResult,
} from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";

import { Type, type Static, type TObject } from "typebox";

import {
    backgroundStartOutputSchema,
    findToolRoundEntryId,
    startBackgroundShell,
} from "./background-bash.ts";

import { jobExcerpt, modelLog, type JobOutput } from "../shell/job-output.ts";
import { commandPreview } from "../shell/shell-command.ts";
import { excerpt, logReference } from "../shell/log-preview.ts";
import { MovedToBackground, type ForegroundRuns } from "../shell/foreground-runs.ts";
import { formatDuration } from "../shell/inspector/job-format.ts";
import type { ShellJob, ShellJobStatus, ShellManager } from "../shell/shell-manager.ts";

/** Details of a foreground call the user moved to a background shell. */
export interface MovedToBackgroundDetails {
    shellJobId: string;
    background: true;
    movedToBackground: true;
    /** The log preview when the call answered; absent when nothing was printed yet. */
    output?: string;
}

export function isMovedToBackground(details: unknown): details is MovedToBackgroundDetails {
    return (
        typeof details === "object" &&
        details !== null &&
        (details as { movedToBackground?: unknown }).movedToBackground === true
    );
}

// Pi's unknown-field error names the rejected key but not the fields that preserve the intent.
// Check names only; Pi still validates values and removes optional nulls after prepareArguments.
function checkFields<T extends TObject>(
    args: unknown,
    schema: T,
    usage: string,
    prefix = "",
): Static<T> {
    if (args && typeof args === "object" && !Array.isArray(args)) {
        const unknown = Object.keys(args).filter((key) => !Object.hasOwn(schema.properties, key));
        if (unknown.length) {
            const fields = unknown.map((key) => prefix + key).join(", ");
            throw new Error(`Unknown field(s): ${fields}. Expected: ${usage}`);
        }
    }
    return args as Static<T>;
}

function resultText(output: JobOutput, details: BashToolDetails | undefined): string {
    const preview = excerpt(modelLog(output));
    return (
        preview.text +
        logReference(details?.fullOutputPath, details?.fullOutputError, preview.omitted)
    );
}

const LONG_COMMAND_SECONDS = 30;

// Append the timing only to Pi's request copy. The transcript already has a timer and
// a different duration alone must not turn repeated output into progress.
export function includeShellTimings({ messages }: ContextEvent): void {
    for (const message of messages) {
        if (message.role !== "toolResult" || message.toolName !== "bash" || message.isError)
            continue;
        const details = message.details;
        if (!details || typeof details !== "object" || !("luneShellElapsedSeconds" in details))
            continue;
        const seconds = details.luneShellElapsedSeconds;
        const block = message.content[0];
        if (
            typeof seconds === "number" &&
            Number.isFinite(seconds) &&
            seconds >= LONG_COMMAND_SECONDS &&
            message.content.length === 1 &&
            block?.type === "text"
        ) {
            message.content = [
                { ...block, text: block.text + `\n\n[Elapsed: ${seconds} seconds]` },
            ];
        }
    }
}

export function BashTool(manager: ShellManager, runs: ForegroundRuns) {
    const baseBash = createBashToolDefinition(process.cwd());
    const description =
        "Run bash in the current directory. Long logs keep the start and end (2,000 lines / 50 KiB) with a full log path. " +
        "Background mode runs the command asynchronously and returns immediately. Managed jobs report completion while this session is open; session shutdown stops them, and /tree stops jobs outside the destination branch.";

    const parameters = Type.Object(
        {
            ...baseBash.parameters.properties,
            mode: Type.Optional(
                Type.Union([Type.Literal("foreground"), Type.Literal("background")], {
                    description: '"foreground" waits for completion.',
                    default: "foreground",
                }),
            ),
            label: Type.Optional(
                Type.String({
                    description: "Short label for /shell; ignored in foreground mode.",
                }),
            ),
        },
        { additionalProperties: false },
    );

    return defineTool({
        ...baseBash,
        description,
        parameters,
        prepareArguments: (args) =>
            checkFields(
                args,
                parameters,
                'bash({command: string, mode?: "foreground" | "background", timeout?: seconds, label?: string})',
            ),

        outputSchema: baseBash.outputSchema
            ? Type.Union([baseBash.outputSchema, backgroundStartOutputSchema])
            : undefined,

        promptSnippet: "Run shell commands in the foreground or as managed background jobs.",
        promptGuidelines: [
            "Use foreground when you need the result to proceed. Set timeout in seconds for commands that might hang.",
            "Use background for independent work. Do not poll or sleep to wait. Follow an active goal's wait instructions. Otherwise yield for notifications in interactive sessions; in one-shot runs, finish required work before returning.",
            "Long or batched code must emit live human-readable progress to a pipe: flush stage and counts or periodic updates throughout, not just start and finish.",
        ],

        renderCall(args, theme, context) {
            if ((args.mode ?? "foreground") === "background") {
                return new Container();
            }
            return baseBash.renderCall!(args, theme, context);
        },

        renderResult(result, options, theme, context) {
            if ((context.args.mode ?? "foreground") === "background") {
                return new Container();
            }

            type BaseResult = Parameters<NonNullable<typeof baseBash.renderResult>>[0];
            if (!isMovedToBackground(result.details)) {
                return baseBash.renderResult!(result as BaseResult, options, theme, context);
            }

            // The row keeps the output the call streamed, and says where the command went on.
            const moved = { content: [{ type: "text", text: result.details.output ?? "" }] };
            const component = baseBash.renderResult!(
                moved as unknown as BaseResult,
                options,
                theme,
                context,
            );
            if (component instanceof Container) {
                component.addChild(
                    new Text(`\n${theme.fg("muted", "↗ moved to background · /shell")}`, 0, 0),
                );
            }
            return component;
        },

        async execute(toolCallId, params, signal, onUpdate, ctx) {
            // Foreground is the default: delegate the call to the built-in tool. The manager only
            // learns of a foreground call once the user moves it to the background.
            if ((params.mode ?? "foreground") === "foreground") {
                // The built-in tool binds its cwd at construction time, and ctx.cwd can differ from
                // process.cwd(); rebuild it per call. Only its own parameters are passed on: `mode`
                // and `label` are wrapper-only.
                const builtInParams = { command: params.command, timeout: params.timeout };

                if (runs.isNested(toolCallId)) {
                    return createBashTool(ctx.cwd).execute(
                        toolCallId,
                        builtInParams,
                        signal,
                        onUpdate,
                    );
                }

                const run = runs.begin({
                    id: toolCallId,
                    command: params.command,
                    cwd: ctx.cwd,
                    anchorEntryId: findToolRoundEntryId(ctx),
                    signal,
                });
                let lastUpdate: BashToolDetails | undefined;
                try {
                    const result = await createBashTool(ctx.cwd, {
                        operations: run.operations,
                    }).execute(toolCallId, builtInParams, signal, (update) => {
                        lastUpdate = update.details;
                        onUpdate?.(update);
                    });
                    const data = result.structuredContent;
                    const text = resultText(run.output, result.details) || "(no output)";
                    const status =
                        result.isError && data && typeof data === "object" && "exit_code" in data
                            ? `\n\nCommand exited with code ${data.exit_code}`
                            : "";
                    const seconds =
                        data && typeof data === "object" && "wall_time_seconds" in data
                            ? data.wall_time_seconds
                            : undefined;
                    const details =
                        !result.isError &&
                        typeof seconds === "number" &&
                        seconds >= LONG_COMMAND_SECONDS
                            ? { ...result.details, luneShellElapsedSeconds: seconds }
                            : result.details;
                    return {
                        ...result,
                        details,
                        content: [{ type: "text" as const, text: text + status }],
                    };
                } catch (error) {
                    if (error instanceof MovedToBackground) {
                        return movedToBackgroundResult(manager, error.jobId, params.command);
                    }
                    // Pi throws cancellations and timeouts with a separate final status paragraph.
                    // Keep it intact, including any diagnosis about inherited pipes.
                    if (error instanceof Error) {
                        const status = error.message.split("\n\n").at(-1)!;
                        const timeout = status.startsWith("Command timed out after ");
                        if (
                            timeout ||
                            status === "Command aborted" ||
                            status === "Command terminated without an exit code"
                        ) {
                            const log = resultText(run.output, lastUpdate);
                            const hint = timeout
                                ? "\nCheck partial work before retrying with a larger timeout (seconds)."
                                : "";
                            const text = (log ? log + "\n\n" : "") + status + hint;
                            // Pi discards details on throw. Keep a spilled timeout's log identifiable
                            // to both the renderer and consumers comparing repeated failures.
                            if (
                                timeout &&
                                (lastUpdate?.fullOutputPath || lastUpdate?.fullOutputError)
                            ) {
                                return {
                                    isError: true,
                                    content: [{ type: "text" as const, text }],
                                    details: lastUpdate,
                                };
                            }
                            throw new Error(text, { cause: error });
                        }
                    }
                    throw error;
                } finally {
                    run.end();
                }
            }

            // Background returns at once; the detached execution settles the job later.
            return startBackgroundShell({
                manager,
                toolCallId,
                command: params.command,
                label: params.label,
                timeout: params.timeout,
                ctx,
            });
        },
    });
}

const backgroundJobsSchema = Type.Object(
    {
        jobs: Type.Optional(
            Type.Array(
                Type.Object(
                    {
                        jobID: Type.String({
                            description: "Background shell ID to inspect.",
                        }),
                        includeOutput: Type.Optional(
                            Type.Boolean({
                                description: "Include a bounded preview of the current screen.",
                                default: false,
                            }),
                        ),
                    },
                    { additionalProperties: false },
                ),
                {
                    description: "Omit jobs or pass [] to list all shells.",
                },
            ),
        ),
    },
    { additionalProperties: false },
);

/** One job as both inspection tools report it; the command and label are what a presenter shows. */
export interface BackgroundShellJobDetails {
    id: string;
    command: string;
    label?: string;
    status: ShellJobStatus;
}

/** An inspected job carries its screen when the request asked for output. */
export interface BackgroundShellInspectedJobDetails extends BackgroundShellJobDetails {
    /** The job's screen as logical lines joined by newlines; the same text the caller receives. */
    output?: string;
}

/** Structured result of `background_shell`: either the whole job list or the requested jobs. */
export type BackgroundShellDetails =
    | { kind: "background_shell_list"; jobs: BackgroundShellJobDetails[] }
    | {
          kind: "background_shell_inspect";
          jobs: BackgroundShellInspectedJobDetails[];
          unknownIds: string[];
      };

/** Structured result of `kill_background_shell`: which answer the kill produced. */
export type KillBackgroundShellDetails =
    | { kind: "kill_background_shell"; status: "unknown"; jobId: string }
    | {
          kind: "kill_background_shell";
          status: "not-running";
          jobId: string;
          command: string;
          label?: string;
          previousStatus: ShellJobStatus;
      }
    | {
          kind: "kill_background_shell";
          status: "killed";
          jobId: string;
          command: string;
          label?: string;
          durationMs: number;
      };

/**
 * A text answer plus the structured facts behind it.
 *
 * The content text stays the model-facing contract; `details` is display data for presenters and is
 * never read back by the tools themselves.
 */
function shellToolResult<TDetails>(text: string, details: TDetails): AgentToolResult<TDetails> {
    return {
        content: [{ type: "text" as const, text }],
        details,
    };
}

/** One job summary line, the shape both the list and the inspect path report. */
function formatJobLine(job: Readonly<ShellJob>): string {
    return `${job.id}: ${job.status} - ${commandPreview(job.command)}`;
}

/**
 * The job's output as its terminal screen - the same text `/shell` shows.
 *
 * The raw stream is a VT instruction sequence (`\r` redraws, SGR colour, erase-line), which is
 * noise in a model context, so the screen is what gets reported. xterm parses queued writes on a
 * later tick, which is why a read issued right after `appendOutput` would still see the previous
 * screen: writing an empty chunk first flushes through that same queue.
 */
async function readJobScreen(manager: ShellManager, job: Readonly<ShellJob>): Promise<string[]> {
    await new Promise<void>((resolve) => job.terminal.write("", () => resolve()));
    return manager.getScreenLines(job.id);
}

/**
 * The answer of a foreground call whose command the user moved to background shell `id`.
 *
 * The built-in tool would have answered with the command's output, so the output printed so far is
 * part of the answer. Use the accumulated log even when the screen has scrolled past its start.
 */
function movedToBackgroundResult(
    manager: ShellManager,
    id: string,
    command: string,
): AgentToolResult<MovedToBackgroundDetails> {
    // The move started the job just before the built-in tool rejected, and nothing in between
    // can clear it.
    const job = manager.getJob(id);
    if (!job) {
        throw new Error(`Background shell ${id} is gone right after the move`);
    }
    const output = excerpt(modelLog(job.output)).text;
    const elapsed = formatDuration(Date.now() - job.startedAt);

    const lines = [
        `The user moved this command to the background after ${elapsed}; it keeps running as background shell ${id}.`,
        "Its completion is reported to you like that of any background shell. Use background_shell to read its output before then, or kill_background_shell to stop it.",
        "",
    ];
    if (output.length === 0) {
        lines.push("It printed no output before the move.");
    } else {
        lines.push("Output before the move:", output);
    }
    if (job.output.fullOutputPath !== undefined) {
        lines.push("", `Full output so far: ${job.output.fullOutputPath}`);
    }

    return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
        details: {
            shellJobId: id,
            background: true,
            movedToBackground: true,
            ...(output.length === 0 ? {} : { output }),
        },
        structuredContent: {
            background: true,
            shell_job_id: id,
            command,
        },
    };
}

/** One requested id as inspection resolves it: the answer text plus the details of what was found. */
interface InspectedJob {
    text: string;
    entry?: BackgroundShellInspectedJobDetails;
    unknownId?: string;
}

/**
 * Build the `background_shell` tool definition.
 *
 * This is the only pull path to a detached job: a background `bash` call returns before its command
 * printed anything and its transcript row is suppressed, so until the job settles this tool is how
 * the model learns whether it still runs and what it printed so far. State comes from the load's
 * `ShellManager` - the same jobs the dock and `/shell` read - and never from a chat transcript.
 *
 * Output is opt-in per job because a screen can hold up to pi's output tail limit; listing statuses
 * is cheap, while every requested screen is charged to the model's context.
 */
export function BackgroundShellTool(manager: ShellManager) {
    return defineTool({
        name: "background_shell",
        label: "Background Shell",
        description:
            "List background shells, or inspect selected background shells and optionally read their current output.",
        parameters: backgroundJobsSchema,
        prepareArguments(args) {
            const usage =
                "background_shell({jobs: [{jobID: string, includeOutput?: boolean}]}) or {} to list";
            const input = checkFields(args, backgroundJobsSchema, usage);
            if (Array.isArray(input?.jobs)) {
                input.jobs.forEach((job, index) =>
                    checkFields(
                        job,
                        backgroundJobsSchema.properties.jobs.items,
                        usage,
                        `jobs[${index}].`,
                    ),
                );
            }
            return input;
        },

        promptSnippet:
            "Check background shells started by bash mode=background: their status and current output.",
        promptGuidelines: [
            "Use background_shell for needed intermediate output, not polling. Batch checks; omit jobs to list IDs.",
        ],

        async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
            // Omitted and empty `jobs` mean the same thing: list every shell.
            const jobs = params.jobs ?? [];
            if (jobs.length === 0) {
                const allJobs = manager.getAllJobsList();
                const details: BackgroundShellDetails = {
                    kind: "background_shell_list",
                    jobs: allJobs.map((job) => ({
                        id: job.id,
                        command: job.command,
                        status: job.status,
                        ...(job.label === undefined ? {} : { label: job.label }),
                    })),
                };
                if (allJobs.length === 0) {
                    return shellToolResult("No background shells.", details);
                }
                return shellToolResult(allJobs.map(formatJobLine).join("\n"), details);
            }

            // One block per requested shell, in the order asked for. An unknown id is answered
            // inline instead of thrown, so one stale id cannot fail the whole query.
            const count = jobs.filter((job) => job.includeOutput).length;
            const inspected = await Promise.all(
                jobs.map(async (job): Promise<InspectedJob> => {
                    const jobInfo = manager.getJob(job.jobID);
                    if (!jobInfo) {
                        return {
                            text: `Unknown background shell: ${job.jobID}`,
                            unknownId: job.jobID,
                        };
                    }

                    const line = formatJobLine(jobInfo);
                    const entry: BackgroundShellInspectedJobDetails = {
                        id: jobInfo.id,
                        command: jobInfo.command,
                        status: jobInfo.status,
                        ...(jobInfo.label === undefined ? {} : { label: jobInfo.label }),
                    };
                    if (job.includeOutput !== true) {
                        return { text: line, entry };
                    }

                    const screen = await readJobScreen(manager, jobInfo);
                    const output = jobExcerpt(jobInfo.output, count, {
                        text: screen.join("\n"),
                        lines: screen.length,
                    }).text;
                    return {
                        text: `${line}\n${output || "(no output yet)"}`,
                        entry: output ? { ...entry, output } : entry,
                    };
                }),
            );

            const details: BackgroundShellDetails = {
                kind: "background_shell_inspect",
                jobs: inspected.flatMap((result) => (result.entry ? [result.entry] : [])),
                unknownIds: inspected.flatMap((result) =>
                    result.unknownId ? [result.unknownId] : [],
                ),
            };

            return shellToolResult(inspected.map((result) => result.text).join("\n\n"), details);
        },
    });
}

const killBackgroundShellSchema = Type.Object(
    {
        jobID: Type.String({
            description: "Background shell ID to kill.",
        }),
    },
    { additionalProperties: false },
);

/**
 * Build the `kill_background_shell` tool definition.
 *
 * The stable handle on a detached shell is the shell manager's job id, and the model never sees a
 * pid, so stopping a shell early has to abort the job through the manager rather than a generic
 * process-kill command. A kill is not a clear: the job keeps its output and terminal, stays
 * readable through `background_shell` and `/shell`, and is only removed by an explicit clear.
 */
export function KillBackgroundShellTool(manager: ShellManager) {
    return defineTool({
        name: "kill_background_shell",
        label: "Kill Background Shell",
        description: "Stop one managed background shell and abort its process tree.",
        parameters: killBackgroundShellSchema,
        prepareArguments: (args) =>
            checkFields(args, killBackgroundShellSchema, "kill_background_shell({jobID: string})"),

        promptSnippet: "Stop a managed background shell started by bash mode=background.",
        promptGuidelines: [
            "Stop only unwanted work, using the job ID from bash or background_shell. Stopped jobs stay inspectable until cleared.",
        ],

        async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
            const job = manager.getJob(params.jobID);

            // Unknown ids and jobs that already settled are caller mistakes, not tool failures, so
            // they are answered inline instead of thrown.
            if (!job) {
                return shellToolResult(`Unknown background shell: ${params.jobID}`, {
                    kind: "kill_background_shell",
                    status: "unknown",
                    jobId: params.jobID,
                } satisfies KillBackgroundShellDetails);
            }

            // settleJob is the manager's single terminal-state entry point, so an agent kill goes
            // through the same killed outcome path as `/shell`'s kill key; a refusal means the job
            // is no longer running and the kill must leave it untouched. This result is the agent's
            // report of the kill, so `byAgent` keeps the settled-shell notice from repeating it.
            const settled = manager.settleJob(params.jobID, {
                type: "killed",
                error: "Shell killed by agent",
                byAgent: true,
            });

            if (!settled) {
                return shellToolResult(
                    `Background shell ${params.jobID} is not running: ${job.status}`,
                    {
                        kind: "kill_background_shell",
                        status: "not-running",
                        jobId: job.id,
                        command: job.command,
                        ...(job.label === undefined ? {} : { label: job.label }),
                        previousStatus: job.status,
                    } satisfies KillBackgroundShellDetails,
                );
            }

            // The manager settled the live job, so its finish time is the kill time.
            const killed = manager.getJob(params.jobID);
            return shellToolResult(`Background shell ${params.jobID} killed.`, {
                kind: "kill_background_shell",
                status: "killed",
                jobId: job.id,
                command: job.command,
                ...(job.label === undefined ? {} : { label: job.label }),
                durationMs: Math.max(0, (killed?.finishedAt ?? Date.now()) - job.startedAt),
            } satisfies KillBackgroundShellDetails);
        },
    });
}
