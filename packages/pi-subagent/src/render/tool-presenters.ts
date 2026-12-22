import { stripTerminalSequences } from "@earendil-works/pi-tui";

import {
    activityStatus,
    registerToolPresenter,
    type LuneActivityStatus,
    type LuneToolBlock,
    type LuneToolFieldItem,
    type LuneToolMetaItem,
    type LuneToolPresenter,
    type LuneToolPresenterContext,
    type LuneToolSubject,
    type LuneTone,
} from "./lune-theme.ts";

/** The longest one-line preview of a task, a message or a result. */
const PREVIEW_CHARS = 60;
/** How many run IDs a collapsed archive heading names before counting the rest. */
const HEADING_IDS = 3;

/** A body that reads as markdown is rendered as such; plain prose keeps its own tone. */
const MARKDOWN_LINE = /(^|\n)[ \t]{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|\|)/;
const MARKDOWN_INLINE = /\*\*|__|`[^`]+`/;

/** Control characters a terminal would act on once the escape sequences are gone. */
const CONTROL_CHARACTERS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

type DetailsRecord = Readonly<Record<string, unknown>>;

/**
 * A model-controlled value reduced to one printable line: escape sequences, line breaks and other
 * control characters would otherwise move the cursor or spoof the row they land in.
 */
function cleanSingleLine(value: unknown): string {
    if (typeof value !== "string") {
        return "";
    }

    return stripTerminalSequences(value)
        .replace(/[\r\n\t]+/g, " ")
        .replace(CONTROL_CHARACTERS, "")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * The registry holds one presenter per tool name, and several loads can share this module while
 * their sessions run side by side. Registering per load would let the first session to end take the
 * presenters away from the ones still running, so the set is registered once and released by the
 * last load that used it.
 */
let presenterLease: { release: () => void; loads: number } | undefined;

function registerAllPresenters(): () => void {
    const releases = [
        registerToolPresenter("subagent_start", startPresenter),
        registerToolPresenter("subagent_send", sendPresenter),
        registerToolPresenter("subagent_status", statusPresenter),
        registerToolPresenter("subagent_stop", stopPresenter),
        registerToolPresenter("subagent_archive", archivePresenter),
    ];

    return () => {
        for (const release of releases) {
            release();
        }
    };
}

/**
 * Retain the subagent presenters for one load and return its release. The release is idempotent and
 * must run when its load ends: a presenter that outlives every load would keep drawing rows for an
 * extension that is gone.
 */
export function acquireSubagentToolPresenters(): () => void {
    presenterLease ??= { release: registerAllPresenters(), loads: 0 };
    presenterLease.loads += 1;

    const owner = presenterLease;
    let released = false;

    return () => {
        if (released) {
            return;
        }

        released = true;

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

const startPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context) {
        const details = detailsOf(context, "subagent_start");
        const role = textOf(context.args, "agent") ?? textOf(details, "agent") ?? "inline";
        const title = textOf(context.args, "title");
        const task = textOf(context.args, "task") ?? textOf(details, "task");
        const summary = [role, title ?? previewText(task)].filter(isText).join(" · ");
        const runId = textOf(details, "runId");
        const detail =
            runId === undefined
                ? undefined
                : `#${runId}${textOf(details, "isolation") === "worktree" ? " · worktree" : ""}`;

        return {
            stage: "agent",
            summary,
            ...(detail === undefined ? {} : { detail }),
            detailTone: "muted",
            subjects: runSubject(runId, title ?? role),
        };
    },

    presentExpanded(context) {
        const details = detailsOf(context, "subagent_start");
        const task = rawTextOf(context.args, "task") ?? rawTextOf(details, "task");
        const meta = metaItems([
            ["role", textOf(details, "agent") ?? textOf(context.args, "agent") ?? "inline"],
            ["id", textOf(details, "runId")],
            ["isolation", textOf(details, "isolation")],
            ["model", textOf(details, "model")],
            ["thinking", textOf(details, "thinking")],
        ]);
        const blocks: LuneToolBlock[] = [];

        if (meta.length > 0) {
            blocks.push({ kind: "meta", items: meta });
        }

        if (task !== undefined) {
            blocks.push({ kind: "section", title: "task" }, bodyBlock(task));
        }

        return task === undefined
            ? { blocks }
            : { blocks, fullOutput: { title: "Task", text: task } };
    },
};

const sendPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context) {
        const details = detailsOf(context, "subagent_send");
        const runId = textOf(details, "runId") ?? textOf(context.args, "runId");
        const title = textOf(details, "title");
        const message = textOf(context.args, "message") ?? textOf(details, "message");
        const outcome = textOf(details, "outcome");
        const summary = [
            runId === undefined
                ? undefined
                : `#${runId}${title === undefined ? "" : ` "${title}"`}`,
            previewText(message),
        ]
            .filter(isText)
            .join(" · ");

        return {
            stage: "agent",
            summary,
            subjects: runSubject(runId, title),
            ...(outcome === undefined
                ? {}
                : {
                      detail: outcome,
                      detailTone: outcome === "steered" ? ("accent" as const) : ("muted" as const),
                  }),
        };
    },

    presentExpanded(context) {
        const details = detailsOf(context, "subagent_send");
        const message = rawTextOf(context.args, "message") ?? rawTextOf(details, "message");
        const meta = metaItems([
            ["id", textOf(details, "runId") ?? textOf(context.args, "runId")],
            ["title", textOf(details, "title")],
            ["delivery", textOf(details, "outcome")],
        ]);
        const blocks: LuneToolBlock[] = [];

        if (meta.length > 0) {
            blocks.push({ kind: "meta", items: meta });
        }

        if (message !== undefined) {
            blocks.push({ kind: "section", title: "message" }, { kind: "markdown", text: message });
        }

        return blocks.length === 0 ? undefined : { blocks };
    },
};

const statusPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context) {
        const list = detailsOf(context, "subagent_status_list");

        if (list !== undefined) {
            const runs = recordsOf(list, "runs");
            const waiting = runs.some(isWaiting);

            return {
                stage: "read",
                summary: "all runs",
                detail: runCounts(runs),
                detailTone: waiting ? ("warning" as const) : ("muted" as const),
                ...(waiting ? { status: "waiting" as const } : {}),
            };
        }

        const single = detailsOf(context, "subagent_status_one");

        if (single !== undefined) {
            const state = textOf(single, "state");
            const waiting = textOf(single, "reportStatus") === "needs_input";
            const detail = waiting ? "needs input" : state;

            return {
                stage: "read",
                subjects: runSubject(textOf(single, "runId"), textOf(single, "title"), {
                    status: waiting ? "waiting" : runStatus(state),
                    detail,
                }),
                summary: runHeading(textOf(single, "runId"), textOf(single, "title")),
                ...(detail === undefined ? {} : { detail }),
                detailTone: waiting
                    ? ("warning" as const)
                    : state === "failed"
                      ? ("error" as const)
                      : ("muted" as const),
                ...(waiting ? { status: "waiting" as const } : {}),
            };
        }

        // The call is drawn while the model streams its arguments, so only the ID is known yet.
        const runId = textOf(context.args, "runId");

        return { stage: "read", summary: runId === undefined ? "all runs" : `#${runId}` };
    },

    presentExpanded(context) {
        const list = detailsOf(context, "subagent_status_list");
        const blocks: LuneToolBlock[] = [];

        if (list !== undefined) {
            const runs = recordsOf(list, "runs");
            const otherBranches = numberField(list, "otherBranches");
            const meta = metaItems([
                ["runs", String(runs.length)],
                ["archived", String(numberField(list, "archivedCount") ?? 0)],
                ...(otherBranches !== undefined && otherBranches > 0
                    ? ([["other branches", String(otherBranches)]] as const)
                    : []),
            ]);

            if (meta.length > 0) {
                blocks.push({ kind: "meta", items: meta });
            }

            if (runs.length > 0) {
                blocks.push({ kind: "fields", items: runs.map(runField) });
            }

            return { blocks };
        }

        const single = detailsOf(context, "subagent_status_one");

        if (single === undefined) {
            return undefined;
        }

        const meta = metaItems([
            ["id", textOf(single, "runId")],
            ["role", textOf(single, "agent") ?? "inline"],
            ["state", textOf(single, "state")],
            ["report", textOf(single, "reportStatus") ?? "none"],
            ["isolation", textOf(single, "isolation")],
            ["model", textOf(single, "model")],
        ]);

        if (meta.length > 0) {
            blocks.push({ kind: "meta", items: meta });
        }

        const reportText = rawTextOf(single, "reportText");

        if (reportText !== undefined) {
            const runId = textOf(single, "runId");

            blocks.push(
                { kind: "section", title: "report" },
                { kind: "markdown", text: reportText },
            );

            return {
                blocks,
                fullOutput: {
                    title: runId === undefined ? "report" : `#${runId} report`,
                    text: reportText,
                },
            };
        }

        return { blocks };
    },
};

const stopPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context) {
        const details = detailsOf(context, "subagent_stop");
        const runId = textOf(details, "runId") ?? textOf(context.args, "runId");
        const title = textOf(details, "title") ?? textOf(context.args, "title");
        const state = textOf(details, "state");
        const stopped = flagOf(details, "stopped");
        const summary =
            runId === undefined && title === undefined ? undefined : runHeading(runId, title);

        return {
            stage: "agent",
            ...(summary === undefined ? {} : { summary }),
            subjects: runSubject(
                runId,
                title,
                stopped ? { status: "cancelled", detail: "interrupted" } : {},
            ),
            ...(details === undefined
                ? {}
                : {
                      detail: stopped ? "interrupted" : `not running (${state ?? "unknown"})`,
                      detailTone: stopped ? ("warning" as const) : ("muted" as const),
                  }),
        };
    },

    presentExpanded(context) {
        const details = detailsOf(context, "subagent_stop");

        if (details === undefined) {
            return undefined;
        }

        const meta = metaItems([
            ["id", textOf(details, "runId")],
            ["title", textOf(details, "title")],
            ["state", textOf(details, "state")],
        ]);

        return meta.length === 0 ? undefined : { blocks: [{ kind: "meta", items: meta }] };
    },
};

const archivePresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context) {
        const details = detailsOf(context, "subagent_archive");
        const archived = recordsOf(details, "archived");
        const requested =
            details === undefined ? textsOf(context.args, "runIds") : textsOf(details, "requested");
        const ids =
            archived.length > 0
                ? archived.map((run) => textOf(run, "runId")).filter(isText)
                : requested;
        const refused = numberField(details, "refused") ?? 0;

        return {
            stage: "agent",
            summary: summarizeIds(ids),
            subjects: archived.flatMap((run) =>
                runSubject(textOf(run, "runId"), textOf(run, "title"), { detail: "archived" }),
            ),
            ...(details === undefined
                ? {}
                : {
                      detail: `${archived.length} archived${refused > 0 ? ` · ${refused} refused` : ""}`,
                      detailTone: refused > 0 ? "warning" : "muted",
                  }),
        };
    },

    presentExpanded(context) {
        const details = detailsOf(context, "subagent_archive");

        if (details === undefined) {
            return undefined;
        }

        const blocks: LuneToolBlock[] = [];
        const archived = recordsOf(details, "archived");

        if (archived.length > 0) {
            blocks.push({
                kind: "fields",
                items: archived.map((run) => ({
                    label: cleanSingleLine(`#${textOf(run, "runId") ?? "?"}`),
                    value: cleanSingleLine(textOf(run, "title")),
                })),
            });
        }

        const refused =
            (numberField(details, "refused") ?? 0) > 0 ? resultText(context) : undefined;

        if (refused !== undefined) {
            blocks.push({ kind: "text", text: refused, tone: "warning" });
        }

        return blocks.length === 0 ? undefined : { blocks };
    },
};

function detailsOf(context: LuneToolPresenterContext, kind: string): DetailsRecord | undefined {
    const details = context.result?.details;

    return isRecord(details) && details["kind"] === kind ? details : undefined;
}

function isRecord(value: unknown): value is DetailsRecord {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One printable field of a persisted details object; malformed values read as absent. */
function textOf(record: DetailsRecord | undefined, key: string): string | undefined {
    const text = cleanSingleLine(record?.[key]);

    return text === "" ? undefined : text;
}

function rawTextOf(record: DetailsRecord | undefined, key: string): string | undefined {
    const value = record?.[key];

    return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function numberField(record: DetailsRecord | undefined, key: string): number | undefined {
    const value = record?.[key];

    return typeof value === "number" && Number.isFinite(value)
        ? Math.max(0, Math.floor(value))
        : undefined;
}

function recordsOf(record: DetailsRecord | undefined, key: string): DetailsRecord[] {
    const value = record?.[key];

    return Array.isArray(value) ? value.filter(isRecord) : [];
}

function textsOf(record: DetailsRecord | undefined, key: string): string[] {
    const value = record?.[key];

    return Array.isArray(value) ? value.map(cleanSingleLine).filter((text) => text !== "") : [];
}

function flagOf(record: DetailsRecord | undefined, key: string): boolean {
    return record?.[key] === true;
}

/** The call is drawn while the model still streams its arguments, so a value can be missing. */
function previewText(text: string | undefined): string | undefined {
    if (text === undefined) {
        return undefined;
    }

    return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1)}…` : text;
}

function bodyBlock(text: string): LuneToolBlock {
    return MARKDOWN_LINE.test(text) || MARKDOWN_INLINE.test(text)
        ? { kind: "markdown", text }
        : { kind: "text", text, tone: "text" };
}

function metaItems(pairs: readonly (readonly [string, string | undefined])[]): LuneToolMetaItem[] {
    return pairs
        .map(([label, value]) => ({
            label: cleanSingleLine(label),
            value: cleanSingleLine(value),
        }))
        .filter((item) => item.label !== "" && item.value !== "");
}

function isText(value: string | undefined): value is string {
    return value !== undefined && value !== "";
}

/** `#aaaa0001 · Reviewer`, or the ID alone when the title would only repeat it. */
function runHeading(runId: string | undefined, title: string | undefined): string {
    if (runId === undefined) {
        return title ?? "one run";
    }

    return title === undefined || title === runId ? `#${runId}` : `#${runId} · ${title}`;
}

/** The run a call is about, by the id its other calls and its notice use too. */
function runSubject(
    id: string | undefined,
    label: string | undefined,
    state: Pick<LuneToolSubject, "status" | "detail"> = {},
): readonly LuneToolSubject[] {
    return id === undefined ? [] : [{ id, ...(label === undefined ? {} : { label }), ...state }];
}

/** A persisted run state in the theme's vocabulary; an unknown one reads as no state at all. */
function runStatus(state: string | undefined): LuneActivityStatus | undefined {
    return state === "running" || state === "idle" || state === "failed" || state === "interrupted"
        ? activityStatus(state)
        : undefined;
}

function isWaiting(run: DetailsRecord): boolean {
    return textOf(run, "state") === "idle" && textOf(run, "reportStatus") === "needs_input";
}

function runCounts(runs: readonly DetailsRecord[]): string {
    if (runs.length === 0) {
        return "no runs";
    }

    const count = (number: number, label: string): string | undefined =>
        number === 0 ? undefined : `${number} ${label}`;
    const state = (run: DetailsRecord): string | undefined => textOf(run, "state");
    const parts = [
        count(runs.filter((run) => state(run) === "running").length, "running"),
        count(runs.filter(isWaiting).length, "needs input"),
        count(runs.filter((run) => state(run) === "failed").length, "failed"),
        count(runs.filter((run) => state(run) === "interrupted").length, "interrupted"),
        // A run that waits for the user is counted once: its state would read as idle as well.
        count(runs.filter((run) => state(run) === "idle" && !isWaiting(run)).length, "idle"),
    ].filter(isText);

    return parts.join(" · ");
}

function runField(run: DetailsRecord): LuneToolFieldItem {
    const runId = textOf(run, "runId");
    const title = textOf(run, "title");
    const state = textOf(run, "state");
    const reportStatus = textOf(run, "reportStatus");
    const tone: LuneTone | undefined = isWaiting(run)
        ? "warning"
        : state === "failed"
          ? "error"
          : state === "running"
            ? "accent"
            : undefined;
    const label =
        runId === undefined
            ? (title ?? "run")
            : `#${runId}${title === undefined ? "" : ` ${title}`}`;

    return {
        label: cleanSingleLine(label),
        value: cleanSingleLine([state, reportStatus].filter(isText).join(" · ")),
        ...(tone === undefined ? {} : { tone }),
    };
}

function summarizeIds(ids: readonly string[]): string {
    const shown = ids.slice(0, HEADING_IDS).join(", ");

    return ids.length > HEADING_IDS ? `${shown} +${ids.length - HEADING_IDS}` : shown;
}

function resultText(context: LuneToolPresenterContext): string | undefined {
    const content: unknown = context.result?.content;

    if (!Array.isArray(content)) {
        return undefined;
    }

    const text = content
        .map((part) =>
            isRecord(part) && part["type"] === "text" ? rawTextOf(part, "text") : undefined,
        )
        .filter(isText)
        .join("\n")
        .trim();

    return text === "" ? undefined : text;
}
