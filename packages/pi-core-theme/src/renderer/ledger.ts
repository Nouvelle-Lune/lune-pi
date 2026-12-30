import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { LuneToolSubject, LuneVoice } from "@lune_99/pi-lune-extensions-core/theme";
import { config } from "../config/config.ts";
import {
    FAILED_NODE,
    inkText,
    meta,
    moonrise,
    stageNode,
    stageText,
    toolStage,
    uniformStage,
    type Stage,
} from "../ui/style.ts";
import { MEMORY_MARK } from "./memory.ts";
import { CALLS, phrase, type Phrase, type Sign } from "./narrative.ts";
import { SKILL_MARK } from "./skill.ts";
import { spineRow } from "./spine-row.ts";
import { BRANCH_FADE, SPINE_JOINS, SPINE_OPENS, spineRail } from "./spine.ts";
import { overallStatus, type CallStatus } from "./tool/activity.ts";
import { attentionCounts, formatDuration } from "./tool/presentation.ts";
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
    /** What its subject is for, told beside it only on a row of its own in an opened list. */
    about?: string;
    /** Outcome metadata the call's owner reports, already styled; it trails the row. */
    detail?: string;
    /** A shell call that keeps its command running in the background. */
    background?: boolean;
    /** A command that uses Lune Memory beside other work, so its row only notes it. */
    recalls?: boolean;
    /** How long a running call has run. */
    elapsedMs?: number;
    /** Tells the call once it is done, in place of a row. */
    voice?: LuneVoice;
}

/** Calls of one kind and tense, told as one row such as `Read 3 files  a, b, c`. */
export interface LedgerRow {
    phrase: Phrase;
    live: boolean;
    calls: LedgerCall[];
}

/** Where a row stands in its stretch, which changes how some rows read. */
export interface RowPlace {
    /** The row starts its turn's spine, with nothing above for it to branch off. */
    readonly opens?: boolean;
    /** The row heads a turn as a user message does, so the rail below it starts from a corner. */
    readonly heads?: boolean;
    /** The row belongs to an opened list, which tells each call by itself. */
    readonly listed?: boolean;
}

/** Marks how many times a repeated name came in a summary, such as `a.ts ×2`. */
export const REPEAT_MARK = "×";

/** The narrowest room worth names cut short; anything less only shows `…`. */
const MIN_NAMES = 6;
/** One of several names keeps to this width, so a long one leaves room for the next. */
const NAME_WIDTH = 36;
/** Sets what a name is about apart from the name. */
const ABOUT_GAP = "  ";
/** How each sign's rows are labelled; `verb` tells what was done where that is not always one thing. */
const SIGNS: Readonly<Record<Sign, { label: string; mark: string; verb?: boolean }>> = {
    skill: { label: "SKILL", mark: SKILL_MARK },
    memory: { label: "MEMORY", mark: MEMORY_MARK, verb: true },
};
/** Notes on a command's own row that it used Lune Memory too. */
const RECALLS = `${MEMORY_MARK} memory`;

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

/** A name and how many of the row's calls or subjects go by it, those that failed on their own. */
interface Named {
    readonly name: string;
    readonly failed: boolean;
    readonly count: number;
}
/** Names in the order they came, a repeated one told once with its count. */
function tally(names: readonly Omit<Named, "count">[]): Named[] {
    const told: { name: string; failed: boolean; count: number }[] = [];
    for (const { name, failed } of names) {
        if (!name) continue;
        const known = told.find((entry) => entry.name === name && entry.failed === failed);
        if (known) known.count++;
        else told.push({ name, failed, count: 1 });
    }
    return told;
}

/** Each call's summary keeps to the Summary width setting, as it does on a card. */
const clipped = (summary: string) =>
    fitSummary(summary, Number.POSITIVE_INFINITY, config.toolLabelClip);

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
        const told = clipped(subject.said ? `${name}: ${subject.said}` : name);
        return tally([{ name: told, failed: false }]);
    }
    if (subject)
        return tally(
            subjects.map(({ id, label, status }) => ({
                name: clipped(label ?? id),
                failed: status === "failed",
            })),
        );
    const only = calls.length === 1 ? calls[0]! : undefined;
    const names =
        row.phrase !== CALLS
            ? callNames(calls)
            : only?.summary
              ? [`${only.name}: ${clipped(only.summary)}`]
              : calls.map((call) => call.name);
    return tally(names.map((name, index) => ({ name, failed: calls[index]!.status === "failed" })));
}

/**
 * Names joined within `width`, such as `a.ts ×2, b.ts, +3`; `+3` counts what did not fit. Among
 * names that worked, the ones that failed stand out, or the count that hides one does.
 */
function fitNames(
    theme: Theme,
    names: readonly Named[],
    width: number,
    paint = (text: string) => theme.fg("muted", text),
): string {
    const mixed = names.some(({ failed }) => !failed);
    const tint = (failed: boolean, text: string) =>
        failed && mixed ? theme.fg("error", text) : paint(text);
    const told = (shown: readonly Named[], limit: number) =>
        shown
            .map(({ name, count, failed }) => {
                const times = count > 1 ? ` ${REPEAT_MARK}${count}` : "";
                return tint(failed, fitSummary(name, limit - visibleWidth(times), 0) + times);
            })
            .join(theme.fg("muted", ", "));
    const all = told(names, Number.POSITIVE_INFINITY);
    if (visibleWidth(all) <= width) return all;
    const rest = (shown: number) => {
        const hidden = names.slice(shown);
        const total = hidden.reduce((sum, { count }) => sum + count, 0);
        const failed = hidden.some((name) => name.failed);
        const color = failed && mixed ? "error" : "muted";
        return total ? `${theme.fg("muted", ", ")}${theme.fg(color, `+${total}`)}` : "";
    };
    for (let shown = names.length; shown > 1; shown--) {
        const text = `${told(names.slice(0, shown), NAME_WIDTH)}${rest(shown)}`;
        if (visibleWidth(text) <= width) return text;
    }
    const more = rest(1);
    const room = width - visibleWidth(more);
    return room >= MIN_NAMES ? `${told(names.slice(0, 1), room)}${more}` : "";
}

function outcome(theme: Theme, status: CallStatus | undefined, detail?: string): string {
    if (status === "failed") return theme.fg("error", detail || "failed");
    if (status === "waiting") return theme.fg("warning", detail || "waiting");
    return detail || (status === "cancelled" ? "cancelled" : "");
}

/** Outcome metadata on the right: the owner's report, the live call's time, or what failed. */
function rowMeta(theme: Theme, row: LedgerRow, subjects: readonly LedgerSubject[]): string {
    const recalls = row.calls.some((call) => call.recalls) && theme.fg("accent", RECALLS);
    return meta(theme, [recalls || "", rowOutcome(theme, row, subjects)]);
}
function rowOutcome(theme: Theme, row: LedgerRow, subjects: readonly LedgerSubject[]): string {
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

/** Whether a ledger row tells skills loaded or memory used, set off from the steps around it. */
export function isSignRow(row: LedgerRow): boolean {
    return !!row.phrase.sign;
}

/**
 * How far the rail beside a sign's row has faded: halfway between its accent lead and the grey
 * rail once its calls are done, and plain grey while they still run.
 */
function signRailFade(row: LedgerRow): number {
    const status = rowStatus(row, []);
    return status === "done" || status === "failed" ? BRANCH_FADE : 1;
}

/**
 * One padding row around a block of signs: blank where the block opens the spine, and otherwise the
 * fading rail that sets it off.
 */
export function signPad(theme: Theme, row: LedgerRow, width: number, opens: boolean): string {
    if (opens) return "";
    return truncateToWidth(spineRail(theme, signRailFade(row)), width, "");
}

/**
 * Skills and memory told as a voice that joins the turn, ` ├─ SKILL ✦ commit, test-writer` or
 * ` ├─ MEMORY ❖ searched release steps`. The words stay grey until the calls are done, then rise
 * into moonlight.
 */
function signLine(
    theme: Theme,
    row: LedgerRow,
    sign: Sign,
    width: number,
    place: RowPlace,
): string {
    const { label: name, mark, verb } = SIGNS[sign];
    const status = rowStatus(row, []);
    const loaded = status === "done";
    const lead = place.opens ? SPINE_OPENS : SPINE_JOINS;
    const [node, ...label] = loaded
        ? moonrise(theme, [lead, name, mark])
        : status === "failed"
          ? [theme.fg("accent", lead), theme.bold(theme.fg("error", `${name} ${FAILED_NODE}`))]
          : [theme.fg("border", lead), theme.bold(theme.fg("muted", `${name} ${mark}`))];
    const paint = loaded
        ? (text: string) => theme.bold(inkText(theme, text))
        : (text: string) => theme.fg("muted", text);
    if (verb) {
        const { live, done } = row.phrase;
        label.push(theme.fg("muted", (row.live ? live : done).toLowerCase()));
    }
    const about = (place.listed && row.calls[0]?.about) || "";
    return spineRow(
        {
            node: node!,
            label: label.join(" "),
            names: (room) => {
                const told = fitNames(theme, rowNames(row, []), room, paint);
                const spare = room - visibleWidth(told) - visibleWidth(ABOUT_GAP);
                if (!about || spare < MIN_NAMES) return told;
                return `${told}${ABOUT_GAP}${theme.fg("dim", fitSummary(about, spare, 0))}`;
            },
            right: rowMeta(theme, row, []),
            spoken: true,
        },
        width,
    );
}

/** One ledger row on the spine: ` ● Verb N noun  names`, with its outcome flush right. */
export function ledgerLine(
    theme: Theme,
    row: LedgerRow,
    width: number,
    place: RowPlace = {},
): string {
    const { calls, live } = row;
    const kind = row.phrase;
    if (kind.sign) return signLine(theme, row, kind.sign, width, place);
    const subjects = rowSubjects(calls);
    // The row takes the stage of its thread or the one its calls share; mixed calls stay ink.
    const stage =
        threadOf(kind).stage ??
        uniformStage(
            calls.map((call) => call.stage ?? (call.background ? "run" : toolStage(call.name))),
        );
    const verbText = live ? kind.live : kind.done;
    const verb = theme.bold(stage ? stageText(theme, stage, verbText) : inkText(theme, verbText));
    const total =
        subjects.length ||
        (kind.distinct ? new Set(calls.map((call) => call.summary)).size : calls.length);
    // A phrase without a noun never counts, so a title read as the verb stands alone.
    const count = kind.bare
        ? ""
        : ` ${theme.bold(inkText(theme, String(total)))} ${theme.fg(
              "text",
              total === 1 ? kind.one : kind.many,
          )}`;
    const names = rowNames(row, subjects);
    const corner = place.heads ? theme.fg("accent", SPINE_OPENS) : "";
    return spineRow(
        {
            node: `${corner}${stageNode(theme, rowStatus(row, subjects), stage)}`,
            label: `${verb}${count}`,
            names: (room) => fitNames(theme, names, room),
            right: rowMeta(theme, row, subjects),
        },
        width,
    );
}
