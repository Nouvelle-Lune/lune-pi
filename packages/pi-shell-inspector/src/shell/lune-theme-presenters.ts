/**
 * Tool presenters that let the Lune Core Theme draw this extension's tools as transcript rows.
 *
 * The theme lives in another package, so both sides share only one versioned global symbol and
 * declare its contract structurally. Either package can load first, the theme may be switched off
 * or reloaded at runtime, and without it every tool keeps its own rendering: a missing registry
 * simply means no presenter is ever consulted.
 *
 * Background `bash` calls are presented, along with a short-lived detail on a foreground call after it
 * crosses the move hint delay. Foreground calls still delegate to pi's built-in tool and keep the
 * built-in command row structure untouched.
 *
 * Every value a presenter emits is model-controlled or comes from persisted session details, so it
 * passes through `cleanSingleLine` first: a stray escape sequence must never reach a row, and a
 * malformed details payload must never throw out of a transcript render.
 */
import { stripTerminalSequences } from "@earendil-works/pi-tui";

import { formatKeyLabel } from "./key-label.ts";
import { collapseShellCommand } from "./shell-command.ts";

/** Registry key of the tool-presenter protocol; the value exists only while the theme is active. */
const LUNE_TOOL_PRESENTERS = Symbol.for("@lune_99/pi-core-theme/tool-presenter/v1");

type LuneStage = "thinking" | "search" | "read" | "edit" | "run" | "agent";
type LuneActivityStatus = "running" | "done" | "failed" | "cancelled" | "waiting";
type LuneTone = "text" | "muted" | "dim" | "accent" | "success" | "warning" | "error";

interface LuneToolPresenterContext {
    readonly toolName: string;
    readonly toolCallId?: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly cwd?: string;
    readonly isPartial: boolean;
    readonly isError: boolean;
    readonly result?: {
        readonly content: readonly { readonly type: string; readonly text?: string }[];
        readonly details?: unknown;
    };
}

interface LuneToolMetaItem {
    readonly label: string;
    readonly value: string;
    readonly tone?: LuneTone;
}

interface LuneToolFieldItem {
    readonly label: string;
    readonly value: string;
    readonly tone?: LuneTone;
}

type LuneToolBlock =
    | { readonly kind: "meta"; readonly items: readonly LuneToolMetaItem[] }
    | { readonly kind: "section"; readonly title: string }
    | { readonly kind: "fields"; readonly items: readonly LuneToolFieldItem[] }
    | { readonly kind: "markdown"; readonly text: string; readonly maxLines?: number }
    | {
          readonly kind: "text";
          readonly text: string;
          readonly tone?: LuneTone;
          readonly maxLines?: number;
      };

/** The shell a call is about; its start, checks and notice share the id. */
interface LuneToolSubject {
    readonly id: string;
    readonly label?: string;
    readonly status?: LuneActivityStatus;
    readonly detail?: string;
}

interface LuneToolHeadingPresentation {
    readonly stage?: LuneStage;
    readonly status?: LuneActivityStatus;
    readonly summary?: string;
    readonly detail?: string;
    readonly detailTone?: LuneTone;
    readonly subjects?: readonly LuneToolSubject[];
}

interface LuneToolExpandedPresentation {
    readonly blocks: readonly LuneToolBlock[];
    readonly fullOutput?: { readonly title?: string; readonly text: string };
}

interface LuneToolPresenter {
    readonly version: 1;
    presentHeading?(context: LuneToolPresenterContext): LuneToolHeadingPresentation | undefined;
    presentExpanded?(context: LuneToolPresenterContext): LuneToolExpandedPresentation | undefined;
}

interface LuneToolPresenterRegistry {
    readonly version: 1;
    readonly presenters: Map<string, LuneToolPresenter>;
}

function registerToolPresenter(name: string, presenter: LuneToolPresenter): () => void {
    const hosts = globalThis as Record<symbol, unknown>;
    let registry = hosts[LUNE_TOOL_PRESENTERS] as LuneToolPresenterRegistry | undefined;
    if (!registry || registry.version !== 1 || !(registry.presenters instanceof Map)) {
        registry = { version: 1, presenters: new Map() };
        Object.defineProperty(hosts, LUNE_TOOL_PRESENTERS, {
            value: registry,
            configurable: true,
        });
    }
    registry.presenters.set(name, presenter);
    return () => {
        if (registry.presenters.get(name) === presenter) {
            registry.presenters.delete(name);
        }
    };
}

const foregroundHintSources = new Set<ForegroundHintSource>();

interface ForegroundHintSource {
    readonly moveKey: string;
    isLongRunning(id: string): boolean;
}

function foregroundMoveHint(toolCallId: string | undefined): string | undefined {
    if (!toolCallId) return undefined;

    for (const source of foregroundHintSources) {
        if (source.isLongRunning(toolCallId)) {
            return `${formatKeyLabel(source.moveKey)} to move to background`;
        }
    }

    return undefined;
}

/** Control bytes that survive `stripTerminalSequences`, including the C1 range. */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]+/g;

/**
 * One sanitized value for a single-line slot.
 *
 * Escapes are stripped rather than shown, line breaks and control bytes become spaces, and the
 * remaining runs of spaces collapse, so one value occupies exactly the cells its text needs.
 */
function cleanSingleLine(value: unknown): string {
    if (typeof value !== "string") {
        return "";
    }

    return stripTerminalSequences(value)
        .replace(/[\r\n\t]+/g, " ")
        .replace(CONTROL_CHARS, " ")
        .replace(/ +/g, " ")
        .trim();
}

function stringArg(args: Readonly<Record<string, unknown>>, key: string): string {
    const value = args[key];

    return typeof value === "string" ? value : "";
}

/** One job as a presenter reads it: the fields a row needs, already safe for a single line. */
interface JobPresentation {
    readonly id: string;
    readonly command: string;
    readonly label?: string;
    readonly status: string;
    readonly output?: string;
}

/**
 * Normalize one persisted job list.
 *
 * Session files and older versions can hold anything here, so every entry is validated instead of
 * trusted: a null or primitive entry is skipped and a missing string becomes the empty one.
 */
function jobPresentations(value: unknown): JobPresentation[] {
    if (!Array.isArray(value)) {
        return [];
    }

    const jobs: JobPresentation[] = [];

    for (const entry of value) {
        if (typeof entry !== "object" || entry === null) {
            continue;
        }

        const job = entry as Record<string, unknown>;
        const label = cleanSingleLine(job.label);
        const output = typeof job.output === "string" ? job.output : undefined;

        jobs.push({
            id: cleanSingleLine(job.id),
            command: typeof job.command === "string" ? job.command : "",
            status: cleanSingleLine(job.status),
            ...(label ? { label } : {}),
            ...(output === undefined ? {} : { output }),
        });
    }

    return jobs;
}

/** A value that still identifies a job when its label and command are empty. */
function jobIdentity(job: JobPresentation): string {
    return job.label ?? (cleanSingleLine(job.command) || job.id);
}

interface BackgroundBashPresentation {
    readonly isBackground: boolean;
    readonly shellJobId?: string;
    /** Started in the foreground; the user moved it to a background shell. */
    readonly movedToBackground?: boolean;
    /** What a moved call printed before the move. */
    readonly output?: string;
}

/** Details of a background `bash` call; an unknown mode or payload never counts as background. */
function backgroundBashPresentation(context: LuneToolPresenterContext): BackgroundBashPresentation {
    const details = context.result?.details;
    const fromArgs = context.args.mode === "background";

    if (typeof details !== "object" || details === null) {
        return { isBackground: fromArgs };
    }

    const source = details as Record<string, unknown>;
    const shellJobId = cleanSingleLine(source.shellJobId);

    const movedToBackground = source.movedToBackground === true;
    const output = movedToBackground && typeof source.output === "string" ? source.output : "";

    return {
        isBackground: fromArgs || source.background === true,
        ...(shellJobId ? { shellJobId } : {}),
        ...(movedToBackground ? { movedToBackground } : {}),
        ...(output.trim().length > 0 ? { output } : {}),
    };
}

interface BackgroundShellPresentation {
    readonly kind: "background_shell_list" | "background_shell_inspect";
    readonly jobs: readonly JobPresentation[];
    readonly unknownIds: readonly string[];
}

function backgroundShellPresentation(
    context: LuneToolPresenterContext,
): BackgroundShellPresentation | undefined {
    const details = context.result?.details;

    if (typeof details !== "object" || details === null) {
        return undefined;
    }

    const source = details as Record<string, unknown>;
    const kind = source.kind;

    if (kind !== "background_shell_list" && kind !== "background_shell_inspect") {
        return undefined;
    }

    return {
        kind,
        jobs: jobPresentations(source.jobs),
        unknownIds: Array.isArray(source.unknownIds)
            ? source.unknownIds.map(cleanSingleLine).filter((id) => id.length > 0)
            : [],
    };
}

type KillStatus = "unknown" | "not-running" | "killed";

interface KillPresentation {
    readonly status?: KillStatus;
    readonly jobId: string;
    readonly command?: string;
    readonly label?: string;
}

function killPresentation(context: LuneToolPresenterContext): KillPresentation | undefined {
    const details = context.result?.details;

    if (typeof details !== "object" || details === null) {
        return undefined;
    }

    const source = details as Record<string, unknown>;
    const status =
        source.status === "unknown" || source.status === "not-running" || source.status === "killed"
            ? source.status
            : undefined;
    const command = typeof source.command === "string" ? source.command : undefined;
    const label = cleanSingleLine(source.label);

    return {
        ...(status === undefined ? {} : { status }),
        jobId: cleanSingleLine(source.jobId),
        ...(command === undefined ? {} : { command }),
        ...(label ? { label } : {}),
    };
}

/** The heading summary of an inspect call: the first two requested jobs, then a count. */
function requestedSummary(ids: readonly string[], jobs: readonly JobPresentation[]): string {
    const parts = ids.map((id) => {
        const job = jobs.find((entry) => entry.id === id);

        return job ? jobIdentity(job) : id;
    });

    const shown = parts.slice(0, 2).join(" · ");

    return cleanSingleLine(parts.length > 2 ? `${shown} +${parts.length - 2}` : shown);
}

/** A job's state in the theme's vocabulary: a kill was asked for, so it is not a failure. */
const ACTIVITY_STATUS: ReadonlyMap<string, LuneActivityStatus> = new Map([
    ["running", "running"],
    ["completed", "done"],
    ["failed", "failed"],
    ["killed", "cancelled"],
]);

/** The job a call starts, whose state is only known to the calls after it. */
function jobSubject(id: string | undefined, label: string): readonly LuneToolSubject[] {
    return id ? [{ id, ...(label ? { label } : {}) }] : [];
}

/** The requested jobs as subjects; one the manager does not know keeps only its id. */
function jobSubjects(
    ids: readonly string[],
    jobs: readonly JobPresentation[],
): readonly LuneToolSubject[] {
    return ids.map((id) => {
        const job = jobs.find((entry) => entry.id === id);

        return {
            id,
            label: job?.label,
            status: job && ACTIVITY_STATUS.get(job.status),
            detail: job?.status,
        };
    });
}

const STATUS_ORDER: readonly string[] = ["running", "completed", "failed", "killed"];

/** `2 running · 1 completed`, with unknown ids counted separately from real job states. */
function summarizeStatuses(jobs: readonly JobPresentation[], unknown: number): string {
    const parts = STATUS_ORDER.map((status) => {
        const count = jobs.filter((job) => job.status === status).length;

        return count > 0 ? `${count} ${status}` : undefined;
    }).filter((part) => part !== undefined);

    if (unknown > 0) {
        parts.push(`${unknown} unknown`);
    }

    return parts.length > 0 ? parts.join(" · ") : "no jobs";
}

/** Requested ids of an inspect call, in the order the model asked for them. */
function requestedJobIds(args: Readonly<Record<string, unknown>>): readonly string[] {
    const jobs = args.jobs;

    if (!Array.isArray(jobs)) {
        return [];
    }

    const ids: string[] = [];

    for (const job of jobs) {
        const id = cleanSingleLine((job as { jobID?: unknown } | null)?.jobID);

        if (id) {
            ids.push(id);
        }
    }

    return ids;
}

/** Neutral hint that points at the inspector holding the detached job. */
const BACKGROUND_HINT: LuneToolHeadingPresentation = {
    detail: "↗ background · /shell",
    detailTone: "muted",
};

/** The same hint for a foreground call the user moved there. */
const MOVED_HINT: LuneToolHeadingPresentation = {
    detail: "↗ moved to background · /shell",
    detailTone: "muted",
};

const bashPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context) {
        const details = backgroundBashPresentation(context);

        if (!details.isBackground) {
            const hint = context.isPartial ? foregroundMoveHint(context.toolCallId) : undefined;
            return hint ? { detail: hint, detailTone: "muted" } : undefined;
        }

        const label = cleanSingleLine(context.args.label);
        const command = collapseShellCommand(stringArg(context.args, "command"));
        const summary = label ? `${label} · ${command}` : command;

        return {
            stage: "run",
            summary: cleanSingleLine(summary),
            subjects: jobSubject(details.shellJobId ?? context.toolCallId, label),
            // A failed call keeps the theme's own error summary instead of a neutral runtime hint.
            ...(context.isError ? {} : details.movedToBackground ? MOVED_HINT : BACKGROUND_HINT),
        };
    },

    presentExpanded(context) {
        const details = backgroundBashPresentation(context);

        if (!details.isBackground) {
            return undefined;
        }

        const label = cleanSingleLine(context.args.label);
        const items: LuneToolMetaItem[] = [{ label: "mode", value: "background" }];

        if (label) {
            items.push({ label: "label", value: label });
        }

        if (details.shellJobId) {
            items.push({ label: "job", value: details.shellJobId });
        }

        const blocks: LuneToolBlock[] = [
            { kind: "meta", items },
            { kind: "section", title: "command" },
            { kind: "text", text: stringArg(context.args, "command") },
        ];

        // The row showed this output while the call ran in the foreground; the move keeps it.
        if (details.output !== undefined) {
            blocks.push(
                { kind: "section", title: "output before the move" },
                { kind: "text", text: details.output },
            );
        }

        return {
            blocks,
            ...(details.output !== undefined
                ? { fullOutput: { title: "output before the move", text: details.output } }
                : {}),
        };
    },
};

const backgroundShellPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context) {
        const ids = requestedJobIds(context.args);
        const details = backgroundShellPresentation(context);

        if (ids.length === 0) {
            const jobs = details?.kind === "background_shell_list" ? details.jobs : [];

            return {
                stage: "run",
                summary: "all jobs",
                detail: details ? summarizeStatuses(jobs, 0) : undefined,
            };
        }

        const jobs = details?.kind === "background_shell_inspect" ? details.jobs : [];

        return {
            stage: "run",
            summary: requestedSummary(ids, jobs),
            subjects: jobSubjects(ids, jobs),
            detail: details ? summarizeStatuses(jobs, details.unknownIds.length) : undefined,
        };
    },

    presentExpanded(context) {
        const details = backgroundShellPresentation(context);

        if (!details) {
            return undefined;
        }

        const jobs = details.jobs;
        const running = jobs.filter((job) => job.status === "running").length;
        const items: LuneToolMetaItem[] = [
            { label: "total", value: String(jobs.length + details.unknownIds.length) },
        ];

        if (running > 0) {
            items.push({ label: "running", value: String(running), tone: "warning" });
        }

        const blocks: LuneToolBlock[] = [
            { kind: "meta", items },
            {
                kind: "fields",
                items: jobs.map((job) => ({
                    label: job.label ?? (job.id || "job"),
                    // A job without a recorded command states its state alone; a trailing
                    // separator would read as missing information.
                    value: cleanSingleLine(
                        job.command
                            ? `${job.status} · ${collapseShellCommand(job.command)}`
                            : job.status,
                    ),
                })),
            },
        ];

        const withOutput = jobs.filter(
            (job): job is JobPresentation & { output: string } =>
                job.output !== undefined && job.output.trim().length > 0,
        );

        if (withOutput.length > 0) {
            blocks.push({ kind: "section", title: "output" });

            for (const job of withOutput) {
                blocks.push({ kind: "text", text: `${jobIdentity(job)}\n${job.output}` });
            }
        }

        return {
            blocks,
            ...(withOutput.length > 0
                ? {
                      fullOutput: {
                          title: "background shells · full output",
                          text: withOutput
                              .map((job) => `${jobIdentity(job)}\n${job.output}`)
                              .join("\n\n"),
                      },
                  }
                : {}),
        };
    },
};

const killBackgroundShellPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context) {
        const details = killPresentation(context);
        const status = details?.status;
        const command = details?.command ? collapseShellCommand(details.command) : "";
        const summary =
            details?.label ?? (command || details?.jobId || stringArg(context.args, "jobID"));

        return {
            stage: "run",
            summary: cleanSingleLine(summary),
            subjects: details?.jobId
                ? [
                      {
                          id: details.jobId,
                          label: details.label,
                          status: status === "killed" ? "cancelled" : undefined,
                          detail: status === "killed" ? "killed" : undefined,
                      },
                  ]
                : [],
            detail:
                status === "killed"
                    ? "killed"
                    : status === "not-running"
                      ? "not running"
                      : status === "unknown"
                        ? "unknown"
                        : undefined,
            detailTone: status === "killed" ? "warning" : "muted",
        };
    },

    presentExpanded(context) {
        const details = killPresentation(context);

        if (!details) {
            return undefined;
        }

        const items: LuneToolMetaItem[] = [{ label: "job", value: details.jobId }];

        if (details.status !== undefined && details.status !== "unknown") {
            items.push({ label: "status", value: details.status });
        }

        if (details.label) {
            items.push({ label: "label", value: details.label });
        }

        if (details.status === "unknown" || !details.command) {
            return { blocks: [{ kind: "meta", items }] };
        }

        return {
            blocks: [
                { kind: "meta", items },
                { kind: "section", title: "command" },
                { kind: "text", text: details.command },
            ],
        };
    },
};

/**
 * The registry holds one presenter per tool name, and several loads can share this module while
 * their sessions run side by side. Registering per load would let the first session to end take the
 * presenters away from the ones still running, so the set is registered once and released by the
 * last load that used it.
 */
let presenterLease: { release: () => void; loads: number } | undefined;

function registerAllPresenters(): () => void {
    const releases = [
        registerToolPresenter("bash", bashPresenter),
        registerToolPresenter("background_shell", backgroundShellPresenter),
        registerToolPresenter("kill_background_shell", killBackgroundShellPresenter),
    ];

    return () => {
        for (const release of releases) {
            release();
        }
    };
}

/**
 * Retain this extension's presenters for one load and return its release.
 *
 * Presenters read only the call and its result, never a manager, so one registration serves every
 * load in the process. The release is idempotent and must run when its load ends: a presenter that
 * outlives every load would keep drawing rows for an extension that is gone.
 */
export function registerShellToolPresenters(source?: ForegroundHintSource): () => void {
    if (source) foregroundHintSources.add(source);
    presenterLease ??= { release: registerAllPresenters(), loads: 0 };
    presenterLease.loads += 1;

    const owner = presenterLease;
    let released = false;

    return () => {
        if (released) {
            return;
        }
        released = true;
        if (source) foregroundHintSources.delete(source);

        // A lease released and registered again belongs to newer loads; this one owns nothing.
        if (presenterLease !== owner) {
            return;
        }

        owner.loads -= 1;

        if (owner.loads > 0) {
            return;
        }

        presenterLease = undefined;
        owner.release();
    };
}
