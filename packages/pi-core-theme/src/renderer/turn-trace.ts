import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { meta, moonlightColor, stageText, type Stage } from "../ui/style.ts";
import { formatSeconds, type Sign } from "./narrative.ts";

/** What a call's cell takes its hue from: the stage of its work, or the moonlight of a sign. */
export type TraceStage = Stage | Sign;
/** One call of a turn, as its trace marks it. */
export interface TraceStep {
    readonly stage?: TraceStage;
    readonly failed: boolean;
}
/** What a finished turn did, told on the row that closes its spine. */
export interface TurnWork {
    /** Its calls in the order they came. */
    readonly steps: readonly TraceStep[];
    /** How many files its edits and writes changed. */
    readonly files: number;
    /** Lines changed, when every change of the turn reports them. */
    readonly lines?: { readonly added: number; readonly removed: number };
    readonly elapsedMs?: number;
}

/** The longest a trace runs; a turn with more calls scales down to it. */
const TRACE_WIDTH = 40;
const CELL = "━";
const RULE = "─";
const count = (total: number, one: string, many = `${one}s`) =>
    `${total} ${total === 1 ? one : many}`;

/** A turn's calls of one stage, or those that failed. */
interface Segment {
    readonly stage?: TraceStage;
    readonly failed: boolean;
    calls: number;
}
/** Calls by stage in the order stages came, those that failed last. */
function segments(steps: readonly TraceStep[]): Segment[] {
    const told: Segment[] = [];
    for (const { stage, failed } of steps) {
        const known = told.find((entry) =>
            failed ? entry.failed : !entry.failed && entry.stage === stage,
        );
        if (known) known.calls++;
        else told.push({ stage, failed, calls: 1 });
    }
    return [...told.filter(({ failed }) => !failed), ...told.filter(({ failed }) => failed)];
}

/** A cell for each call, scaled down to `width`; every segment keeps at least one. */
function trace(theme: Theme, steps: readonly TraceStep[], width: number): string {
    const scale = Math.min(1, width / steps.length);
    return segments(steps)
        .map(({ stage, failed, calls }) => {
            const cells = CELL.repeat(Math.max(1, Math.round(calls * scale)));
            if (failed) return theme.fg("error", cells);
            if (stage === "skill" || stage === "memory")
                return theme.style(cells, { fg: moonlightColor(theme) });
            return stage ? stageText(theme, stage, cells) : theme.fg("muted", cells);
        })
        .join("");
}

/**
 * The spine's foot turned sideways into a rule over the reply: a cell for each call in the hue of
 * its stage, then the turn's totals flush right, such as
 * `━━━━━━────────── 6 calls · 2 files changed +42 -7 · 1 failed · 1m 12s`.
 */
export function turnTrace(theme: Theme, work: TurnWork, width: number): string {
    const { steps, files, lines, elapsedMs } = work;
    const failed = steps.filter((step) => step.failed).length;
    const changed = files ? theme.fg("dim", `${count(files, "file")} changed`) : "";
    const totals = meta(theme, [
        count(steps.length, "call"),
        changed && lines
            ? `${changed} ${theme.fg("toolDiffAdded", `+${lines.added}`)} ${theme.fg(
                  "toolDiffRemoved",
                  `-${lines.removed}`,
              )}`
            : changed,
        failed ? theme.fg("error", `${failed} failed`) : "",
        elapsedMs ? formatSeconds(elapsedMs) : "",
    ]);
    const room = width - visibleWidth(totals) - 1;
    const told = trace(theme, steps, Math.min(TRACE_WIDTH, room));
    const rule = room - visibleWidth(told);
    // A terminal too narrow for both keeps the totals, which the trace only pictures.
    if (rule < 0) return visibleWidth(totals) < width ? ` ${totals}` : "";
    return `${told}${theme.fg("border", RULE.repeat(rule))} ${totals}`;
}
