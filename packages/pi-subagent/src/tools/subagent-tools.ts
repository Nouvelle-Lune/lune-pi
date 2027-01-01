import {
    defineTool,
    type AgentToolResult,
    type Theme,
    type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text } from "@earendil-works/pi-tui";
import Type, { type TSchema } from "typebox";

import type { ToolCatalog } from "../catalog.ts";
import type { AgentDefinition } from "../definitions.ts";
import { AUTO_MODEL } from "../models.ts";
import { createOutputTag } from "../run/guide.ts";
import { REPORT_TOOL_NAME } from "../run/report-tool.ts";
import type { RunManager, StartParams } from "../run/run-manager.ts";
import type { Run, SendOutcome, WorktreeRelease } from "../run/run.ts";
import { ISOLATION_MODES, THINKING_LEVELS } from "../run/types.ts";
import { stringEnum } from "../schema.ts";
import { formatRunList, formatRunStatus, formatStarted, ONE_SHOT_OUTLOOK } from "./format.ts";
import {
    archiveDetails,
    sendDetails,
    startDetails,
    statusListDetails,
    statusOneDetails,
    stopDetails,
    type SubagentToolDetails,
} from "./tool-details.ts";

export const SUBAGENT_TOOL_NAMES = [
    "subagent_start",
    "subagent_send",
    "subagent_status",
    "subagent_stop",
    "subagent_archive",
] as const;

/** A catalog description keeps only the first sentence of each tool's own description. */
const CATALOG_DESCRIPTION_CHARS = 100;

const RUN_ID_DESCRIPTION =
    "The run ID that subagent_start returned, such as 8416992c. Pass the ID, not the run's name or " +
    "title.";

const TASK_DESCRIPTION =
    "The run's first message; it does not inherit your conversation. Give the goal, relevant " +
    "context and paths, expected output, acceptance checks and action limits. For edits, assign " +
    "the files or scope it owns.";

export interface SubagentToolsOptions {
    manager: RunManager;
    definitions: readonly AgentDefinition[];
    /** `provider/id` references the `model` parameter allows. */
    models: readonly string[];
    /** Auto mode only: the schema has no `model`, and inline runs use `model: auto`. */
    autoOnly: boolean;
    catalog: ToolCatalog;
    /** Print or JSON mode: Pi exits after the main agent's final reply. False when left out. */
    oneShot?: boolean;
}

/** An unknown field fails the call; an optional field sent as `null` counts as left out. */
const CLOSED = { additionalProperties: false } as const;

/**
 * Pi Goal continues the main agent at once after a turn that just ends, so its own rules for
 * waiting, which it states with the objective, come first in every mode.
 */
const GOAL_WAIT_RULE = "An active goal's own rules for waiting always take precedence.";

/** How the main agent gets reports in a session that stays open. */
const WAIT_GUIDELINE =
    "Reports arrive as messages when turns end; do not poll subagent_status. Continue other useful " +
    `work, or end your turn to wait if none remains. ${GOAL_WAIT_RULE}`;

/** Pi exits after the final reply, so the main agent cannot end its turn to wait for a report. */
const ONE_SHOT_WAIT_GUIDELINE =
    "This one-shot session exits after your final reply, which interrupts subagent runs that still " +
    "work, and their reports may never reach you. Do not delegate required sequential work when you " +
    "have no other useful work to do meanwhile; do it yourself. Do not poll subagent_status. If a " +
    `report is missing when you finish, say so in your reply. ${GOAL_WAIT_RULE}`;

/**
 * The main agent's five tools. Only `subagent_start` depends on the session's settings, through its
 * schema and the inline settings it names; it is rebuilt only when the allowed models or Auto mode
 * only change. The mode changes how the tools tell the agent to wait, and it never changes within a
 * session.
 */
export function createSubagentTools(options: SubagentToolsOptions): ToolDefinition[] {
    const { manager, oneShot = false } = options;
    const hasAgents = options.definitions.length > 0;

    const start = defineTool({
        name: "subagent_start",
        label: "Subagent Start",
        description:
            "Start a separate Pi session for a bounded task in the background. Delegate when " +
            "independent execution, isolated context or a fresh verification pass improves speed " +
            "or quality. Handle quick tasks and tightly coupled steps directly. " +
            (hasAgents
                ? "Use agent to run a listed role with its own settings. Omit agent for an inline " +
                  `run that sets ${inlineSettings(options.autoOnly)} in the call. `
                : "") +
            (options.autoOnly
                ? "The user's auto settings choose the model and thinking of an inline run. "
                : "") +
            'Use isolation "shared" to work in your current directory, including uncommitted ' +
            'changes; use "worktree" for a separate Git checkout at HEAD, without uncommitted or ' +
            "untracked files. Tool selection and worktrees are not a security sandbox. Call once " +
            "per run; independent starts can run in parallel. The call returns the run ID " +
            "immediately.",
        promptSnippet: "Delegate bounded work to a background session and receive its report.",
        promptGuidelines: [
            "Give a subagent run a brief title so the user can recognize it.",
            "Keep your work distinct from delegated work unless overlap is intentional verification. Coordinate shared-file edits so writers do not overlap.",
            oneShot ? ONE_SHOT_WAIT_GUIDELINE : WAIT_GUIDELINE,
            "When a subagent run reports needs_input, answer with subagent_send if you can. Ask the user only when only the user can answer.",
            "Validate subagent findings and changes you rely on. Worktree changes stay there until explicitly reviewed and integrated; nothing merges automatically.",
        ],
        parameters: Type.Object(startProperties(options), CLOSED),

        async execute(_toolCallId, params, signal, onUpdate, ctx) {
            // The schema is built at runtime, so its static type is loose; Pi has validated the
            // arguments against it.
            const input = params as unknown as StartParams;
            const run = await manager.start(input, ctx, {
                signal,
                onProgress: (text) =>
                    onUpdate?.({ content: [{ type: "text", text }], details: undefined }),
            });

            return {
                content: [{ type: "text", text: formatStarted(run, oneShot) }],
                details: startDetails(run, input.task),
            };
        },

        renderCall(args, theme) {
            const input = args as Partial<StartParams>;

            return callLine(theme, "subagent_start", [
                input.agent ?? "inline",
                preview(input.task),
            ]);
        },

        renderResult: renderText,
    });

    const send = defineTool({
        name: "subagent_send",
        label: "Subagent Send",
        description:
            "Send a message to a subagent run of the current branch. A running run receives it as " +
            "a steer message in its current turn. An idle, failed or interrupted run starts a new " +
            "turn with it, in the same session and working directory. Use it to answer a " +
            "needs_input question, to correct a run, or to continue its work. Returns once the run " +
            "accepted the message. A message to an archived run unarchives it.",
        promptSnippet: "Answer, steer or continue a subagent run.",
        parameters: Type.Object(
            {
                runId: Type.String({ description: RUN_ID_DESCRIPTION }),
                message: Type.String({ description: "The message for the run." }),
            },
            CLOSED,
        ),

        async execute(_toolCallId, params, signal, onUpdate) {
            const run = manager.branchRun(params.runId);
            const outcome = await manager.send(run, params.message, "main-agent", {
                signal,
                onProgress: (text) =>
                    onUpdate?.({ content: [{ type: "text", text }], details: undefined }),
            });

            return {
                content: [{ type: "text", text: sendText(run.id, outcome, oneShot) }],
                details: sendDetails(run, outcome, params.message),
            };
        },

        renderCall(args, theme) {
            return callLine(theme, "subagent_send", [args.runId, preview(args.message)]);
        },

        renderResult: renderText,
    });

    const status = defineTool({
        name: "subagent_status",
        label: "Subagent Status",
        description:
            "Read subagent runs of the current branch without changing them: state, start values, " +
            "workspace, token usage, a running turn's tool calls and the last turn's report. " +
            "Without runId it lists unarchived " +
            "runs with a preview of each report; with runId it returns that run's whole report, " +
            "archived or not.",
        promptSnippet: "Read the state and last report of subagent runs.",
        parameters: Type.Object(
            {
                runId: Type.Optional(
                    Type.String({
                        description:
                            "One run ID, such as 8416992c. Default: every unarchived run. Pass " +
                            "the ID, not the run's name or title.",
                    }),
                ),
            },
            CLOSED,
        ),

        async execute(_toolCallId, params): Promise<AgentToolResult<SubagentToolDetails>> {
            if (params.runId === undefined) {
                const { here, elsewhere, archive } = manager.runsByBranch();

                return {
                    content: [
                        { type: "text", text: formatRunList(here, elsewhere.length, archive) },
                    ],
                    details: statusListDetails(here, elsewhere.length, archive),
                };
            }

            const run = manager.branchRun(params.runId);
            const archivedBy = manager.archivedBy(run);

            return {
                content: [
                    { type: "text", text: formatRunStatus(run, archivedBy, createOutputTag()) },
                ],
                details: statusOneDetails(run, archivedBy),
            };
        },

        renderCall(args, theme) {
            return callLine(theme, "subagent_status", [args.runId ?? "all runs"]);
        },

        renderResult: renderText,
    });

    const stop = defineTool({
        name: "subagent_stop",
        label: "Subagent Stop",
        description:
            "Stop the current turn of a subagent run of the current branch. The run becomes " +
            "interrupted; its session and worktree stay, and subagent_send continues it. You get " +
            "no turn-end message for a run you stop; this result holds its state.",
        promptSnippet: "Stop a running subagent run.",
        parameters: Type.Object(
            { runId: Type.String({ description: RUN_ID_DESCRIPTION }) },
            CLOSED,
        ),

        async execute(_toolCallId, params) {
            const run = manager.branchRun(params.runId);
            const stopped = await manager.stop(run, "main-agent");
            const text = stopped
                ? `Stopped run ${run.id}.\n\n${formatRunStatus(run, undefined, createOutputTag())}`
                : `Run ${run.id} is not running; its state is ${run.state}.`;

            return { content: [{ type: "text", text }], details: stopDetails(run, stopped) };
        },

        renderCall(args, theme) {
            return callLine(theme, "subagent_stop", [args.runId]);
        },

        renderResult: renderText,
    });

    const archive = defineTool({
        name: "subagent_archive",
        label: "Subagent Archive",
        description:
            "Hide settled subagent runs of the current branch from the user's run list and from " +
            "subagent_status without runId. Sessions and reports stay; subagent_status with a " +
            "runId still reads a run, and subagent_send restores it. A worktree without any " +
            "changes is removed, and subagent_send creates it again; one with changes stays.",
        promptSnippet: "Archive subagent runs you no longer need.",
        promptGuidelines: [
            "Archive runs with subagent_archive once you have used their reports and expect no follow-up. Keep runs with open questions or unintegrated worktree changes.",
        ],
        parameters: Type.Object(
            {
                runIds: Type.Array(Type.String(), {
                    minItems: 1,
                    description: "Run IDs to archive, such as 8416992c, not names or titles.",
                }),
            },
            CLOSED,
        ),

        async execute(_toolCallId, params) {
            const { archive: archivedBy } = manager.runsByBranch();
            const lines: string[] = [];
            const archiving: Run[] = [];
            let refused = 0;

            for (const runId of new Set(params.runIds)) {
                let run: Run;

                try {
                    run = manager.branchRun(runId);
                } catch (error) {
                    lines.push(
                        `Not archived: ${error instanceof Error ? error.message : String(error)}`,
                    );
                    refused += 1;
                    continue;
                }

                const label = `${run.id} "${run.title}"`;

                if (run.state === "running") {
                    lines.push(`Not archived: ${label} is running.`);
                    refused += 1;
                } else if (archivedBy.has(run.id)) {
                    lines.push(`Already archived: ${label}.`);
                } else {
                    lines.push(`Archived ${label}.`);
                    archiving.push(run);
                }
            }

            if (refused === lines.length) {
                throw new Error(lines.join("\n"));
            }

            manager.archive(archiving, "main-agent");

            for (const { run, release } of await manager.releaseWorktrees(archiving)) {
                lines.push(releaseText(run, release));
            }

            return {
                content: [{ type: "text", text: lines.join("\n") }],
                details: archiveDetails(archiving, [...new Set(params.runIds)], refused),
            };
        },

        renderCall(args, theme) {
            return callLine(theme, "subagent_archive", [
                Array.isArray(args.runIds) ? args.runIds.join(", ") : undefined,
            ]);
        },

        renderResult: renderText,
    });

    return [start, send, status, stop, archive];
}

/** The agent comes first, so a call names its role before writing the task and inline settings. */
function startProperties(options: SubagentToolsOptions): Record<string, TSchema> {
    const properties: Record<string, TSchema> = {};
    const agents = options.definitions.map((definition) => definition.name);

    if (agents.length > 0) {
        properties.agent = Type.Optional(
            stringEnum(agents, {
                description:
                    "An agent from the subagents list. It runs with its definition's model, " +
                    "thinking, tools and isolation, so give only task and title with it. Leave " +
                    `it out to set ${options.autoOnly ? inlineSettings(true) : "these"} in this call.`,
            }),
        );
    }

    properties.title = Type.Optional(
        Type.String({
            description:
                "A brief one-line title for this run, shown in the /agents inspector, Dock and " +
                "run notifications.",
        }),
    );
    properties.task = Type.String({ description: TASK_DESCRIPTION });

    const inlineOnly = agents.length > 0 ? "Only without agent. " : "";

    if (!options.autoOnly && options.models.length > 0) {
        properties.model = Type.Optional(
            stringEnum([AUTO_MODEL, ...options.models], {
                description:
                    `${inlineOnly}provider/id, or "${AUTO_MODEL}" to route both the model and ` +
                    "thinking for each task. Omit thinking with auto. Default: your current model.",
            }),
        );
    }

    if (!options.autoOnly) {
        properties.thinking = Type.Optional(
            stringEnum(THINKING_LEVELS, {
                description:
                    `${inlineOnly}Only for a fixed or inherited model; omit with model auto, ` +
                    "which chooses both model and thinking. Default: your current level.",
            }),
        );
    }
    properties.tools = Type.Optional(
        Type.Array(Type.String(), {
            description: `${inlineOnly}${toolsDescription(options.catalog)}`,
        }),
    );
    properties.isolation = Type.Optional(
        stringEnum(ISOLATION_MODES, { description: `${inlineOnly}Default: "shared".` }),
    );

    return properties;
}

/** The settings an inline run takes from the call; under Auto mode only, the model is auto. */
function inlineSettings(autoOnly: boolean): string {
    return autoOnly ? "tools and isolation" : "model, thinking, tools and isolation";
}

function toolsDescription(catalog: ToolCatalog): string {
    const tools = catalog.tools
        .filter((tool) => tool.name !== REPORT_TOOL_NAME)
        .map((tool) => `${tool.name}: ${firstSentence(tool.description)}`);

    return [
        "Exact names of the task tools the run gets. Choose only tools needed for this task; " +
            "prefer read-only tools for investigation. Default: the defaultTools setting. The " +
            "run always gets report as well.",
        "Available:",
        ...tools.map((line) => `- ${line}`),
        "- mcp__<server>__<tool>: a tool of an MCP server configured for the run's working directory.",
    ].join("\n");
}

function firstSentence(text: string): string {
    const line = text.replace(/\s+/g, " ").trim();
    const end = line.search(/[.!?](\s|$)/);
    const sentence = end === -1 ? line : line.slice(0, end + 1);

    return sentence.length > CATALOG_DESCRIPTION_CHARS
        ? `${sentence.slice(0, CATALOG_DESCRIPTION_CHARS - 1)}…`
        : sentence;
}

function releaseText(run: Run, release: WorktreeRelease): string {
    return release.removed
        ? `Removed the unchanged worktree of ${run.id}.`
        : `Kept the worktree of ${run.id} at ${run.snapshot?.worktree?.path}: ${release.kept}.`;
}

function sendText(runId: string, outcome: SendOutcome, oneShot: boolean): string {
    switch (outcome) {
        case "started":
            return (
                `Run ${runId} started a new turn with your message. ` +
                (oneShot ? ONE_SHOT_OUTLOOK : "A message arrives when the turn ends.")
            );
        case "steered":
            return `Run ${runId} is running; your message steers its current turn.`;
        case "deferred":
            return `Run ${runId} is ending its turn; your message starts the next turn after it.`;
    }
}

function callLine(theme: Theme, tool: string, parts: readonly (string | undefined)[]): Text {
    return new Text(callText(theme, tool, parts), 0, 0);
}

function callText(theme: Theme, tool: string, parts: readonly (string | undefined)[]): string {
    const shown = shownParts(parts);

    return (
        theme.fg("toolTitle", theme.bold(tool)) +
        (shown.length > 0 ? ` ${theme.fg("muted", shown.join(" · "))}` : "")
    );
}

function shownParts(parts: readonly (string | undefined)[]): string[] {
    return parts.filter((part): part is string => part !== undefined && part !== "");
}

/** The call is drawn while the model still streams its arguments, so a value can be missing. */
function preview(text: unknown): string | undefined {
    if (typeof text !== "string") {
        return undefined;
    }

    const line = stripTerminalSequences(text).replace(/\s+/g, " ").trim();

    return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/** The result text: its first line, or all of it when expanded. */
function renderText(
    result: { content: readonly { type: string; text?: string }[] },
    options: { expanded: boolean },
    theme: Theme,
    context: { isError: boolean },
): Text {
    const text = result.content
        .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
        .join("\n")
        .trim();
    const shown = options.expanded ? text : (text.split("\n")[0] ?? "");

    return new Text(theme.fg(context.isError ? "error" : "toolOutput", shown), 0, 0);
}
