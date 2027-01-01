import { argsSummary } from "../render/text.ts";
import { outputNote, userMessageHeading } from "../run/guide.ts";
import type { Run } from "../run/run.ts";
import type {
    ArchiveActor,
    AutoRating,
    AutoRisk,
    RunSnapshot,
    RunUsage,
    TurnRecord,
} from "../run/types.ts";

// Progress comparisons need the same evidence without time passing between two observations.
type StatusClock = "elapsed" | "started";

/** How much of a summary or task a run list shows; one run shows all of it. */
const PREVIEW_CHARS = 200;
const DIAGNOSTICS_SHOWN = 5;

/** In print and JSON mode, what follows a started turn in place of a promised message. */
export const ONE_SHOT_OUTLOOK =
    "This session exits after your final reply; a run that still works then is interrupted, and its " +
    "report may never reach you.";

/** The workspace lines `subagent_start` and `subagent_status` return. */
export function workspaceLines(run: Run): string[] {
    const snapshot = run.snapshot;

    if (!snapshot) {
        return [];
    }

    const lines = [`Isolation: ${snapshot.isolation}`, `Working directory: ${snapshot.cwd}`];

    if (snapshot.worktree) {
        lines.push(
            `Worktree: ${snapshot.worktree.path}` +
                (run.worktreeRemoved
                    ? " (removed unchanged; the next message to the run creates it again)"
                    : ""),
            `Base commit: ${snapshot.worktree.baseCommit}`,
        );
    }

    return lines;
}

/** The start values and where each came from. */
export function startValueLines(run: Run): string[] {
    const snapshot = run.snapshot;

    if (!snapshot) {
        return [];
    }

    return [
        `Agent: ${snapshot.definition ? snapshot.definition.name : "inline"}`,
        `Model: ${snapshot.model} (${modelOrigin(snapshot)})`,
        `Thinking: ${snapshot.thinking} (${thinkingOrigin(snapshot)})`,
        `Tools: ${snapshot.tools.join(", ")} (from ${snapshot.sources.tools})`,
        ...(snapshot.skills
            ? [`Skills: ${snapshot.skills.map((skill) => skill.name).join(", ")}`]
            : []),
        ...(snapshot.maxRequests === undefined
            ? []
            : [`Request limit: ${snapshot.maxRequests} per turn`]),
    ];
}

function modelOrigin(snapshot: RunSnapshot): string {
    const auto = snapshot.autoModel;

    if (!auto) {
        return `from ${snapshot.sources.model}`;
    }

    const origin = `auto from ${snapshot.sources.model}`;

    switch (auto.by) {
        case "rating": {
            const { tier, modelFrom, risk } = auto;
            const lowest = risk?.floor ?? tier.used;
            const model =
                modelFrom === lowest
                    ? `the ${lowest} tier's model`
                    : modelFrom === "main"
                      ? `no tier from ${lowest} up has a model, so the main agent's model`
                      : `the ${lowest} tier has no model, so the ${modelFrom} tier's model`;

            return (
                `${origin}: the classifier ${auto.classifier} rated the task ${ratingText(tier)}` +
                (risk ? `, ${riskText(risk)}` : "") +
                `; ${model}`
            );
        }
        case "no-classifier":
            return `${origin}: no classifier is selected, so the main agent's model`;
        case "nothing-to-rate":
            return `${origin}: no auto tier has a model and the thinking is set, so the main agent's model`;
        case "classifier-failed":
            return `${origin}: the main agent's model. ${auto.error}`;
        default:
            // A run that an earlier version started records its auto choice in another form.
            return origin;
    }
}

function thinkingOrigin(snapshot: RunSnapshot): string {
    const auto = snapshot.autoModel;

    return snapshot.sources.thinking === "auto" && auto?.by === "rating" && auto.thinking
        ? `auto: the classifier rated the thinking ${ratingText(auto.thinking)}`
        : `from ${snapshot.sources.thinking}`;
}

/** `complex (71%)`, and the level used instead when the classifier was unsure. */
export function ratingText(rating: AutoRating<string>): string {
    const share = rating.probabilities[rating.rated];

    return (
        rating.rated +
        (share === undefined ? "" : ` (${formatPercent(share)})`) +
        (rating.used === rating.rated
            ? ""
            : `, unsure at ${formatPercent(rating.confidence)} confidence, so ${rating.used}`)
    );
}

/** `high risk (72%), so at least the deep tier`, or `not high risk (12%)`. */
export function riskText(risk: AutoRisk): string {
    return risk.high
        ? `high risk (${formatPercent(risk.probability)})` +
              (risk.floor ? `, so at least the ${risk.floor} tier` : "")
        : `not high risk (${formatPercent(risk.probability)})`;
}

export function formatStarted(run: Run, oneShot = false): string {
    return [
        startedHeading(run),
        ...titleLines(run),
        ...startValueLines(run),
        ...workspaceLines(run),
        "The run works in the background. " +
            (oneShot ? ONE_SHOT_OUTLOOK : "A message arrives when its turn ends."),
    ].join("\n");
}

/**
 * One run in full: everything `subagent_status` knows, the last turn's whole report included.
 * `archivedBy` is who archived the run, when the branch archives it. For the main agent, `outputTag`
 * marks what the run wrote; without it, the text is for the user, who sees whose report it is.
 */
export function formatRunStatus(
    run: Run,
    archivedBy?: ArchiveActor,
    outputTag?: string,
    clock: StatusClock = "elapsed",
): string {
    const lines = [heading(run), ...titleLines(run), ...archivedLines(archivedBy)];

    if (run.loadError) {
        lines.push(`The run file could not be read: ${run.loadError}`);

        return lines.join("\n");
    }

    lines.push(...startValueLines(run), ...workspaceLines(run));
    lines.push(`Turns: ${run.turns}`, `Usage: ${formatUsage(run.usage)}`);
    lines.push(...runningLines(run, clock));
    lines.push(...diagnosticLines(run));
    lines.push(...currentUserLines(run, false));
    lines.push("", "Task:", run.snapshot?.task ?? "");

    if (run.lastTurn) {
        lines.push(
            "",
            ...(outputTag === undefined ? [] : [outputNote(outputTag)]),
            ...turnLines(run.lastTurn, false, outputTag),
        );
    }

    return lines.join("\n");
}

/**
 * The unarchived runs of the current branch, one block each, with previews instead of whole
 * reports. `runs` holds every run of the branch; `archive` says which of them are archived, and
 * the list names those by ID only.
 */
export function formatRunList(
    runs: readonly Run[],
    elsewhere: number,
    archive: ReadonlyMap<string, ArchiveActor> = new Map(),
    clock: StatusClock = "elapsed",
): string {
    const listed = runs.filter((run) => !archive.has(run.id));
    const hidden = runs.filter((run) => archive.has(run.id)).map((run) => run.id);
    const blocks = listed.map((run) => {
        if (run.loadError) {
            return [heading(run), `The run file could not be read: ${run.loadError}`].join("\n");
        }

        return [
            heading(run),
            ...titleLines(run),
            ...startValueLines(run).slice(0, 1),
            ...workspaceLines(run),
            `Turns: ${run.turns} · Usage: ${formatUsage(run.usage)}`,
            ...runningLines(run, clock),
            ...currentUserLines(run, true),
            ...diagnosticLines(run),
            ...(run.lastTurn ? turnLines(run.lastTurn, true) : []),
        ].join("\n");
    });
    const notes: string[] = [];

    if (runs.length === 0) {
        notes.push("No subagent runs on the current branch.");
    } else if (listed.length === 0) {
        notes.push(
            `Every run on the current branch is archived: ${hidden.join(", ")}. ` +
                "Pass a runId to read one.",
        );
    } else {
        notes.push("Call subagent_status with a runId for a run's whole report.");

        if (hidden.length > 0) {
            notes.push(`Archived, not listed: ${hidden.join(", ")}.`);
        }
    }

    if (elsewhere > 0) {
        notes.push(
            `${elsewhere} run${elsewhere === 1 ? " belongs" : "s belong"} to other branches and ` +
                `${elsewhere === 1 ? "is" : "are"} not listed.`,
        );
    }

    return [...blocks, notes.join(" ")].join("\n\n");
}

export function formatUsage(usage: RunUsage): string {
    return [
        `${formatTokens(usage.input)} input`,
        `${formatTokens(usage.output)} output`,
        `${formatTokens(usage.cacheRead)} cache read`,
        `${formatTokens(usage.cacheWrite)} cache write`,
        `$${usage.cost.toFixed(3)}`,
    ].join(" · ");
}

export function formatTokens(count: number): string {
    if (count < 1000) {
        return String(count);
    }

    if (count < 1_000_000) {
        return `${(count / 1000).toFixed(1)}k`;
    }

    return `${(count / 1_000_000).toFixed(1)}M`;
}

/** `4.2s` / `1m 4s` / `1h 2m`. */
export function formatDuration(ms: number): string {
    const seconds = ms / 1000;

    if (seconds < 60) {
        return `${seconds.toFixed(1)}s`;
    }

    const totalSeconds = Math.floor(seconds);
    const minutes = Math.floor(totalSeconds / 60);

    if (minutes < 60) {
        return `${minutes}m ${totalSeconds % 60}s`;
    }

    return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** `82%`: a value from 0 to 1 as a whole percentage. */
export function formatPercent(value: number): string {
    return `${Math.round(value * 100)}%`;
}

function heading(run: Run): string {
    return `Run ${run.id}: ${run.state}${run.readOnly ? ", read-only" : ""}`;
}

/** One line after the heading and title of a run that the branch archives. */
function archivedLines(archivedBy: ArchiveActor | undefined): string[] {
    if (archivedBy === undefined) {
        return [];
    }

    return [archivedBy === "user" ? "Archived by the user." : "Archived by you."];
}

function startedHeading(run: Run): string {
    return `Started run ${run.id}: ${run.state}.`;
}

/** The user-facing title stays out of the handle position, so it cannot be read as a run ID. */
function titleLines(run: Run): string[] {
    const title = run.snapshot?.title;

    return title === undefined ? [] : [`Title: ${title}`];
}

function runningLines(run: Run, clock: StatusClock): string[] {
    if (run.state !== "running") {
        return [];
    }

    const started = run.turnStartedAt;
    const lines = [
        !started
            ? "Turn running"
            : clock === "started"
              ? `Turn started at ${started}`
              : `Turn running for ${formatDuration(Date.now() - Date.parse(started))}`,
    ];

    lines.push(`Tool calls this turn: ${run.turnToolCalls}`);

    for (const tool of run.runningTools.values()) {
        const timing =
            clock === "started"
                ? `started at ${tool.startedAt}`
                : formatDuration(Date.now() - tool.startedAt);
        lines.push(`Running tool: ${tool.name} ${argsSummary(tool.args)} (${timing})`);
    }

    if (run.activity) {
        lines.push(run.activity);
    }

    return lines;
}

/** What the user wrote during the turn in progress, which no notice has carried yet. */
function currentUserLines(run: Run, preview: boolean): string[] {
    const messages = run.turnUserMessages;

    if (messages.length === 0) {
        return [];
    }

    const lines = [
        "The user wrote to the run during this turn.",
        ...userMessageLines(messages, preview),
    ];

    return preview ? lines : ["", ...lines];
}

/** Every message in full, each after a blank line, or the last one as a preview. */
function userMessageLines(messages: readonly string[], preview: boolean): string[] {
    if (!preview) {
        return messages.flatMap((text, index) => [
            "",
            userMessageHeading(index, messages.length),
            text,
        ]);
    }

    const last = messages.at(-1);

    if (last === undefined) {
        return [];
    }

    return [
        messages.length === 1
            ? `User message: ${clip(last)}`
            : `User messages: ${messages.length}, the last: ${clip(last)}`,
    ];
}

function diagnosticLines(run: Run): string[] {
    const shown = run.diagnostics
        .filter((diagnostic) => diagnostic.level !== "info")
        .slice(-DIAGNOSTICS_SHOWN);

    if (shown.length === 0) {
        return [];
    }

    return [
        "Diagnostics:",
        ...shown.map((diagnostic) => `  ${diagnostic.level}: ${diagnostic.message}`),
    ];
}

function turnLines(turn: TurnRecord, preview: boolean, outputTag?: string): string[] {
    const open = outputTag === undefined ? [] : [`<${outputTag}>`];
    const close = outputTag === undefined ? [] : [`</${outputTag}>`];
    const duration = Date.parse(turn.endedAt) - Date.parse(turn.startedAt);
    const lines = [
        `Last turn: ${turn.state}, ended ${turn.endedAt}` +
            (Number.isFinite(duration) ? ` after ${formatDuration(duration)}` : ""),
    ];

    if (turn.stoppedBy) {
        lines.push(`Stopped by: ${turn.stoppedBy}`);
    }

    if (turn.requestLimit !== undefined) {
        lines.push(`The turn reached its limit of ${turn.requestLimit} model requests.`);
    }

    if (turn.userWrote) {
        const messages = turn.userMessages ?? [];

        lines.push(
            "The user wrote to the run during that turn.",
            ...userMessageLines(messages, preview),
        );

        if (!preview && messages.length > 0) {
            lines.push("");
        }
    }

    if (turn.error) {
        lines.push(`Error: ${turn.error}`);
    }

    for (const earlier of turn.earlierReports ?? []) {
        lines.push(`Earlier report in that turn, replaced by a later one: ${earlier.status}`);

        if (preview) {
            continue;
        }

        lines.push(...open);

        if (earlier.reason) {
            lines.push(`Reason: ${earlier.reason}`);
        }

        if (earlier.question) {
            lines.push(`Question: ${earlier.question}`);
        }

        lines.push("Summary:", earlier.summary, ...close, "");
    }

    if (turn.report) {
        lines.push(`Report: ${turn.report.status}`, ...open);

        if (turn.report.reason) {
            lines.push(`Reason: ${turn.report.reason}`);
        }

        if (turn.report.question) {
            lines.push(`Question: ${turn.report.question}`);
        }

        lines.push(preview ? `Summary: ${clip(turn.report.summary)}` : "Summary:");

        if (!preview) {
            lines.push(turn.report.summary, ...close);
        }
    } else {
        const message = turn.unreportedMessage ?? "";

        lines.push("No task status: the turn ended without a report.");

        if (preview) {
            lines.push(`Last message: ${message === "" ? "none" : clip(message)}`);
        } else {
            lines.push(
                ...(message === ""
                    ? ["The run left no message.", ""]
                    : ["Last message:", ...open, message, ...close]),
            );
        }
    }

    return lines;
}

function clip(text: string): string {
    const line = text.replace(/\s+/g, " ").trim();

    return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS)}…` : line;
}
