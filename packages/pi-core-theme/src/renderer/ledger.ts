import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { LuneToolSubject } from "../protocol.ts";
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

/** What a call or notice is about, with what a notice says of it and the time it took. */
export interface LedgerSubject extends LuneToolSubject {
    readonly durationMs?: number;
    /** Its own words, such as a subagent's reply, told where the row has only it to tell. */
    readonly said?: string;
    /** A call set it to work and nothing has reported on it since. */
    readonly begun?: boolean;
}

/** One call, or one entry of a notice, as a ledger row tells it. */
export interface LedgerCall {
    name: string;
    status: CallStatus;
    /** What the call acted on: its owner's summary or the theme's own. */
    summary: string;
    /** A shorter name for a row that tells several different calls. */
    brief?: string;
    /** The call's id, which is also the subject of any notice about what it started. */
    id?: string;
    /** The phrase a notice's owner tells it by; the tool's own otherwise. */
    phrase?: Phrase;
    /** What the call is about, when that outlives the call; the row tells each one once. */
    subjects?: readonly LedgerSubject[];
    /** The stage its owner names; the tool's own stage otherwise. */
    stage?: Stage;
    /** Outcome metadata the call's owner reports, already styled; it trails the row. */
    detail?: string;
    /** A shell call that keeps its command running in the background. */
    background?: boolean;
    /** How long a running call has run. */
    elapsedMs?: number;
}

/** Calls of one kind and tense, told as one row such as `Read 3 files (a, b, c)`. */
export interface LedgerRow {
    phrase: Phrase;
    live: boolean;
    calls: LedgerCall[];
}

/** Marks how many times a repeated name came in a summary, such as `a.ts ×2`. */
export const REPEAT_MARK = "×";

const ELLIPSIS = "…";
/** The narrowest room worth a parenthesized summary; anything less only shows `(…)`. */
const MIN_SUMMARY = 6;
const GAP = "  ";
/** One of several names keeps to this width, so a long one leaves room for the next. */
const NAME_WIDTH = 36;

/** A call that has not settled: it runs or waits on someone. */
export const isLive = (status: CallStatus) => status === "running" || status === "waiting";
const callPhrase = (call: LedgerCall) => call.phrase ?? phrase(call.name, call.background);
const threadOf = (kind: Phrase) => kind.thread ?? kind;

/** One call on a row of its own. */
export const callRow = (call: LedgerCall): LedgerRow => ({
    phrase: callPhrase(call),
    live: isLive(call.status),
    calls: [call],
});

/**
 * A call whose owner reports an outcome keeps its own row, so the outcome stays beside the call it
 * belongs to; one about subjects reports theirs instead.
 */
const standsAlone = (call: LedgerCall) => !!call.detail && !call.subjects;

/**
 * A stretch told by kind: calls of one kind and tense share a row however they took turns, and so
 * do all the calls and notices about shells, or about agents. Rows keep the order kinds came in.
 */
export function ledgerRows(calls: readonly LedgerCall[]): LedgerRow[] {
    const rows: LedgerRow[] = [];
    for (const call of calls) {
        const next = callRow(call);
        const row = standsAlone(call)
            ? undefined
            : rows.find(
                  (entry) =>
                      entry.live === next.live &&
                      threadOf(entry.phrase) === threadOf(next.phrase) &&
                      !entry.calls.some(standsAlone),
              );
        if (!row) {
            rows.push(next);
            continue;
        }
        row.calls.push(call);
    }
    for (const row of rows) row.phrase = rowPhrase(row);
    return rows;
}

/**
 * Calls of several kinds about one thing read as its thread once any of it settled, so a shell
 * started and finished ran; until then what came first still tells it, as `Started`.
 */
function rowPhrase({ phrase: first, calls }: LedgerRow): Phrase {
    const mixed = calls.some((call) => callPhrase(call).done !== first.done);
    const settled = calls.some(({ subjects }) =>
        subjects?.some(({ status }) => status && !isLive(status)),
    );
    return mixed && settled ? threadOf(first) : first;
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

/**
 * What a row's calls are about, each once in the order it first came; what a later call or notice
 * says of it replaces what came before.
 */
function rowSubjects(calls: readonly LedgerCall[]): LedgerSubject[] {
    const subjects = new Map<string, LedgerSubject>();
    for (const call of calls)
        for (const subject of call.subjects ?? []) {
            const status = subject.status ?? (call.status === "failed" ? "failed" : undefined);
            const known = subjects.get(subject.id);
            const label = subject.label ?? known?.label;
            // Work that starts, or starts again, leaves behind what was reported before it.
            if (status || callPhrase(call).begins)
                subjects.set(subject.id, { ...subject, label, status, begun: !status });
            else {
                const detail = subject.detail ?? known?.detail;
                subjects.set(subject.id, { ...subject, ...known, label, detail });
            }
        }
    return [...subjects.values()];
}

/** A name and how many of the row's calls or subjects go by it. */
interface Named {
    readonly name: string;
    readonly count: number;
}
/** Names in the order they came, a repeated one told once with its count. */
function tally(names: readonly string[]): Named[] {
    const counts = new Map<string, number>();
    for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    return [...counts].map(([name, count]) => ({ name, count }));
}

/** Each call's summary keeps to the Label clip setting, as it does on a card. */
const clipped = (summary: string) => fitSummary(summary, Number.POSITIVE_INFINITY, labelClip());

/** Different calls go by their brief names, unless two of them would then read the same. */
function callNames(calls: readonly LedgerCall[]): string[] {
    const told = new Map(calls.map((call) => [call.summary, call.brief || call.summary]));
    if (told.size === 1) return calls.map((call) => clipped(call.summary));
    const briefs = [...told.values()];
    // Two commands that go by one name are still that command run twice; two files are not.
    const ambiguous = (brief: string) =>
        !!calls[0] &&
        !!callPhrase(calls[0]).distinct &&
        briefs.filter((other) => other === brief).length > 1;
    return calls.map((call) => {
        const brief = told.get(call.summary)!;
        return clipped(ambiguous(brief) ? call.summary : brief);
    });
}

function rowNames(row: LedgerRow, subjects: readonly LedgerSubject[]): Named[] {
    const { calls } = row;
    const [subject, ...others] = subjects;
    if (subject && !others.length) {
        const name = subject.label ?? subject.id;
        return tally([clipped(subject.said ? `${name}: ${subject.said}` : name)]);
    }
    if (subject) return tally(subjects.map(({ id, label }) => clipped(label ?? id)));
    if (row.phrase !== CALLS) return tally(callNames(calls));
    const only = calls.length === 1 ? calls[0]! : undefined;
    return tally(
        only?.summary ? [`${only.name}: ${clipped(only.summary)}`] : calls.map((call) => call.name),
    );
}

/** Names joined within `width`, such as `a.ts ×2, b.ts, +3`; `+3` counts what did not fit. */
function fitNames(names: readonly Named[], width: number): string {
    const told = (shown: readonly Named[], limit: number) =>
        shown
            .map(({ name, count }) => {
                const text = fitSummary(name, limit, 0);
                return count > 1 ? `${text} ${REPEAT_MARK}${count}` : text;
            })
            .join(", ");
    const all = told(names, Number.POSITIVE_INFINITY);
    if (visibleWidth(all) <= width) return all;
    const rest = (shown: number) => {
        const hidden = names.slice(shown).reduce((total, { count }) => total + count, 0);
        return hidden ? `, +${hidden}` : "";
    };
    for (let shown = names.length; shown > 1; shown--) {
        const text = `${told(names.slice(0, shown), NAME_WIDTH)}${rest(shown)}`;
        if (visibleWidth(text) <= width) return text;
    }
    const more = rest(1);
    const room = width - visibleWidth(more);
    return room > 0 ? `${fitSummary(told(names.slice(0, 1), room), room, 0)}${more}` : "";
}

function outcome(theme: Theme, status: CallStatus | undefined, detail?: string): string {
    if (status === "failed") return theme.fg("error", detail || "failed");
    if (status === "waiting") return theme.fg("warning", detail || "waiting");
    return detail || (status === "cancelled" ? "cancelled" : "");
}

/** Outcome metadata on the right: the owner's report, the live call's time, or what failed. */
function rowMeta(theme: Theme, row: LedgerRow, subjects: readonly LedgerSubject[]): string {
    const { calls } = row;
    const running = calls.findLast((call) => call.status === "running");
    const elapsed =
        running?.elapsedMs === undefined
            ? ""
            : theme.fg("muted", formatDuration(running.elapsedMs));
    if (subjects.length === 1) {
        const { status, detail, durationMs } = subjects[0]!;
        return meta(theme, [outcome(theme, status, detail), formatDuration(durationMs), elapsed]);
    }
    if (subjects.length) {
        // Once the row reports on any of them, the ones only set to work are still under way.
        const reported = subjects.some(({ status }) => status);
        const statuses = subjects.map(
            ({ status, begun }) => status ?? (reported && begun ? "running" : "done"),
        );
        return meta(theme, [...attentionCounts(theme, statuses), elapsed]);
    }
    if (calls.length === 1) {
        const [{ detail, status }] = calls as [LedgerCall];
        return meta(theme, [detail ?? (isLive(status) ? "" : outcome(theme, status)), elapsed]);
    }
    const settled = calls.map(({ status }) => status).filter((status) => !isLive(status));
    return meta(theme, [...attentionCounts(theme, settled), elapsed]);
}

/**
 * A settled row reads as failed only when all of it failed: among calls that worked, the count on
 * the right tells the ones that did not.
 */
function rowStatus(row: LedgerRow, subjects: readonly LedgerSubject[]): CallStatus {
    const statuses = subjects.length
        ? subjects.map(({ status }) => (status === "running" ? "done" : (status ?? "done")))
        : row.calls.map(({ status }) => status);
    if (row.live) return overallStatus(row.calls.map(({ status }) => status));
    if (statuses.includes("waiting")) return "waiting";
    const [first] = statuses;
    return first && statuses.every((status) => status === first) ? first : "done";
}

/**
 * One ledger row: `● Verb N noun (summary)` with its outcome flush right. The summary gives way
 * before the verb or the outcome; `width` is the whole row, without any hint it trails.
 */
export function ledgerLine(theme: Theme, row: LedgerRow, width: number): string {
    const { calls, live } = row;
    const kind = row.phrase;
    const subjects = rowSubjects(calls);
    // The verb takes the stage its calls share; calls of different stages stay ink.
    const stage = uniformStage(
        calls.map((call) => call.stage ?? (call.background ? "run" : toolStage(call.name))),
    );
    const verbText = live ? kind.live : kind.done;
    const verb = theme.bold(stage ? stageText(theme, stage, verbText) : inkText(theme, verbText));
    const total =
        subjects.length ||
        (kind.distinct ? new Set(calls.map((call) => call.summary)).size : calls.length);
    // A phrase without a noun never counts, so a title read as the verb stands alone.
    const count =
        kind.bare && (total === 1 || !kind.many)
            ? ""
            : ` ${theme.bold(inkText(theme, String(total)))} ${theme.fg(
                  "text",
                  total === 1 ? kind.one : kind.many,
              )}`;
    const head = `${statusMark(rowStatus(row, subjects), theme)} ${verb}${count}`;
    const right = rowMeta(theme, row, subjects);
    const rightWidth = right ? visibleWidth(GAP) + visibleWidth(right) : 0;
    const names = rowNames(row, subjects);
    const room = width - visibleWidth(head) - rightWidth - visibleWidth(" ()");
    const summary = names.length && room > 0 ? fitNames(names, room) : "";
    const whole = names.length === 1 && visibleWidth(names[0]!.name) <= room;
    const told =
        summary && (whole || room >= MIN_SUMMARY) ? ` ${theme.fg("muted", `(${summary})`)}` : "";
    const left = `${head}${told}`;
    if (!right) return truncateToWidth(left, width, ELLIPSIS);
    const gap = width - visibleWidth(left) - visibleWidth(right);
    if (gap < visibleWidth(GAP)) return truncateToWidth(`${left}${GAP}${right}`, width, ELLIPSIS);
    return `${left}${" ".repeat(gap)}${right}`;
}
