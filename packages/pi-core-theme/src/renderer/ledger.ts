import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
    inkText,
    meta,
    stageText,
    statusMark,
    toolStage,
    uniformStage,
    type Stage,
} from "../ui/style.ts";
import { CALLS, phrase, type Phrase } from "./narrative.ts";
import { overallStatus, type CallStatus } from "./tool/activity.ts";
import { attentionCounts, formatDuration, labelClip } from "./tool/presentation.ts";
import { fitSummary } from "./tool/summary.ts";

/** One call as a ledger row tells it. */
export interface LedgerCall {
    name: string;
    status: CallStatus;
    /** What the call acted on: its owner's summary or the theme's own. */
    summary: string;
    /** The stage its owner names; the tool's own stage otherwise. */
    stage?: Stage;
    /** Outcome metadata the call's owner reports, already styled; it trails the row. */
    detail?: string;
    /** A shell call that keeps its command running in the background. */
    background?: boolean;
    /** How long a running call has run. */
    elapsedMs?: number;
}

/** Adjacent calls of one kind and tense, told as one row such as `Read 3 files (a, b, c)`. */
export interface LedgerRow {
    phrase: Phrase;
    live: boolean;
    calls: LedgerCall[];
}

/** The rows a folded stretch keeps before its fold; the stretch's last row always stays. */
export const FOLD_HEAD = 2;
/** A stretch with more rows than this folds its middle into one row. */
export const FOLD_LIMIT = 4;
/** Marks how many times a repeated name came in a summary, such as `a.ts ×2`. */
export const REPEAT_MARK = "×";

const ELLIPSIS = "…";
/** The narrowest room worth a parenthesized summary; anything less only shows `(…)`. */
const MIN_SUMMARY = 6;
const GAP = "  ";

/** A call that has not settled: it runs or waits on someone. */
export const isLive = (status: CallStatus) => status === "running" || status === "waiting";
const callPhrase = (call: LedgerCall) => phrase(call.name, call.background);

/**
 * Adjacent calls of one kind and tense merge into one row. A call whose owner reports an outcome
 * keeps its own row, so the outcome stays beside the call it belongs to.
 */
export function ledgerRows(calls: readonly LedgerCall[]): LedgerRow[] {
    const rows: LedgerRow[] = [];
    for (const call of calls) {
        const kind = callPhrase(call);
        const live = isLive(call.status);
        const last = rows.at(-1);
        if (
            last &&
            last.phrase === kind &&
            last.live === live &&
            !call.detail &&
            !last.calls.some((entry) => entry.detail)
        )
            last.calls.push(call);
        else rows.push({ phrase: kind, live, calls: [call] });
    }
    return rows;
}

/**
 * What a stretch is doing now, as one row: its live calls under their shared phrase, or as calls
 * when their kinds differ. One row stays while calls come and go, so the transcript holds still.
 */
export function liveRow(calls: readonly LedgerCall[]): LedgerRow | undefined {
    if (!calls.length) return undefined;
    const [kind, ...others] = new Set(calls.map(callPhrase));
    return { phrase: others.length ? CALLS : kind!, live: true, calls: [...calls] };
}

/** A long stretch keeps its first rows and its last; the rows between fold into one. */
export function foldRows(rows: readonly LedgerRow[]): {
    head: readonly LedgerRow[];
    hidden: readonly LedgerRow[];
    tail: readonly LedgerRow[];
} {
    if (rows.length <= FOLD_LIMIT) return { head: rows, hidden: [], tail: [] };
    return {
        head: rows.slice(0, FOLD_HEAD),
        hidden: rows.slice(FOLD_HEAD, -1),
        tail: rows.slice(-1),
    };
}

const noun = (kind: Phrase, count: number) => (count === 1 ? kind.one : kind.many);

/** Names in the order they came, a repeated one told once with its count, such as `a.ts ×2, b.ts`. */
function tally(names: readonly string[]): string {
    const counts = new Map<string, number>();
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    return [...counts]
        .map(([name, count]) => (count > 1 ? `${name} ${REPEAT_MARK}${count}` : name))
        .join(", ");
}
/** Different tools told by the generic phrase name themselves, such as `fetch ×2, query`. */
const toolNames = (calls: readonly LedgerCall[]) => tally(calls.map((call) => call.name));

/** Each call's summary keeps to the Label clip setting, as it does on a card. */
const clipped = (summary: string) => fitSummary(summary, Number.POSITIVE_INFINITY, labelClip());

function rowSummary(row: LedgerRow): string {
    const { calls } = row;
    if (row.phrase === CALLS) {
        const only = calls.length === 1 ? calls[0]! : undefined;
        return only?.summary ? `${only.name}: ${clipped(only.summary)}` : toolNames(calls);
    }
    return tally(calls.map((call) => clipped(call.summary)).filter(Boolean));
}

/** Outcome metadata on the right: the owner's report, the live call's time, or what failed. */
function rowMeta(theme: Theme, row: LedgerRow): string {
    const { calls } = row;
    const statuses = calls.map((call) => call.status);
    const settled = statuses.filter((status) => !isLive(status));
    const running = calls.findLast((call) => call.status === "running");
    const elapsed =
        running?.elapsedMs === undefined
            ? ""
            : theme.fg("muted", formatDuration(running.elapsedMs));
    if (calls.length === 1) {
        const [call] = calls;
        const outcome =
            call!.detail ??
            (call!.status === "failed"
                ? theme.fg("error", "failed")
                : call!.status === "cancelled"
                  ? "cancelled"
                  : "");
        return meta(theme, [outcome, elapsed]);
    }
    return meta(theme, [...attentionCounts(theme, settled), elapsed]);
}

/**
 * One ledger row: `● Verb N noun (summary)` with its outcome flush right. The summary gives way
 * before the verb or the outcome; `width` is the whole row, without any hint it trails.
 */
export function ledgerLine(theme: Theme, row: LedgerRow, width: number): string {
    const { calls, live } = row;
    const kind = row.phrase;
    const status = overallStatus(calls.map((call) => call.status));
    // The verb takes the stage its calls share; calls of different stages stay ink.
    const stage = uniformStage(
        calls.map((call) => call.stage ?? (call.background ? "run" : toolStage(call.name))),
    );
    const verbText = live ? kind.live : kind.done;
    const verb = theme.bold(stage ? stageText(theme, stage, verbText) : inkText(theme, verbText));
    // A phrase without a noun never counts, so a title read as the verb stands alone.
    const count =
        kind.bare && (calls.length === 1 || !kind.many)
            ? ""
            : ` ${theme.bold(inkText(theme, String(calls.length)))} ${theme.fg(
                  "text",
                  noun(kind, calls.length),
              )}`;
    const head = `${statusMark(status, theme)} ${verb}${count}`;
    const right = rowMeta(theme, row);
    const rightWidth = right ? visibleWidth(GAP) + visibleWidth(right) : 0;
    const summary = rowSummary(row);
    const room = width - visibleWidth(head) - rightWidth - visibleWidth(" ()");
    const told = !summary
        ? ""
        : room >= Math.min(MIN_SUMMARY, visibleWidth(summary))
          ? ` ${theme.fg("muted", `(${fitSummary(summary, room, 0)})`)}`
          : "";
    const left = `${head}${told}`;
    if (!right) return truncateToWidth(left, width, ELLIPSIS);
    const gap = width - visibleWidth(left) - visibleWidth(right);
    if (gap < visibleWidth(GAP)) return truncateToWidth(`${left}${GAP}${right}`, width, ELLIPSIS);
    return `${left}${" ".repeat(gap)}${right}`;
}

/**
 * The row a folded stretch leaves, such as `… 7 more actions (4 commands, 2 files: 1 failed) …`.
 * Kinds are counted by their noun, so checked and stopped shells count together.
 */
export function foldLine(theme: Theme, hidden: readonly LedgerRow[], width: number): string {
    const calls = hidden.flatMap((row) => row.calls);
    const kinds = new Map<string, { kind: Phrase; count: number }>();
    for (const call of calls) {
        const kind = callPhrase(call);
        const entry = kinds.get(kind.one) ?? { kind, count: 0 };
        entry.count += 1;
        kinds.set(kind.one, entry);
    }
    const tally = [...kinds.values()]
        .map(({ kind, count }) => `${count} ${noun(kind, count)}`)
        .join(", ");
    const attention = meta(
        theme,
        attentionCounts(
            theme,
            calls.map((call) => call.status).filter((status) => !isLive(status)),
        ),
    );
    const body = attention
        ? `${theme.fg("muted", `(${tally}: `)}${attention}${theme.fg("muted", ")")}`
        : theme.fg("muted", `(${tally})`);
    const line = `${theme.fg("dim", ELLIPSIS)} ${theme.bold(
        inkText(theme, String(calls.length)),
    )} ${theme.fg("text", calls.length === 1 ? "more action" : "more actions")} ${body} ${theme.fg(
        "dim",
        ELLIPSIS,
    )}`;
    return truncateToWidth(line, width, ELLIPSIS);
}
