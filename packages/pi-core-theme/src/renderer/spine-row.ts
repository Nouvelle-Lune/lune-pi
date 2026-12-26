import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { config } from "../config/config.ts";
import { paintRow, stageText, THINKING_MARK } from "../ui/style.ts";
import { formatSeconds } from "./narrative.ts";
import { SPINE_GUTTER } from "./spine.ts";
import type { ThinkingAnimation } from "./thinking-animation.ts";
import { fitSummary } from "./tool/summary.ts";

/** Labels pad to this width, so what each row names starts in one column down the transcript. */
const LABEL_WIDTH = 20;
/** A narrower row gives its padding to the names instead. */
const COLUMNS_FROM = 64;
const GAP = "  ";
const ELLIPSIS = "…";
const BOX_PAD = " ";

/** One step of a narrative turn, as its row on the spine tells it. */
export interface SpineRow {
    /** The mark that takes the rail's place on this row. */
    readonly node: string;
    /** What was done, such as `Read 3 files`. */
    readonly label: string;
    /** What it was done to, within `room`; empty when nothing worth reading fits. */
    readonly names?: (room: number) => string;
    /** Outcome metadata, flush right. */
    readonly right?: string;
    /** The names follow the label as a voice's words do, out of the column other rows share. */
    readonly spoken?: boolean;
}

/**
 * A step on the spine: ` ● Read 3 files     a, b, c        1 failed`. The names give way before the
 * label or the outcome; `width` is the whole row with its gutter, without any hint it trails.
 */
export function spineRow(
    { node, label, names, right = "", spoken = false }: SpineRow,
    width: number,
): string {
    const head = ` ${node} ${label}`;
    const labelWidth = visibleWidth(head) - SPINE_GUTTER;
    const padding = width >= COLUMNS_FROM && !spoken ? Math.max(0, LABEL_WIDTH - labelWidth) : 0;
    const between = " ".repeat(padding) + (spoken ? " " : GAP);
    const rightWidth = right ? visibleWidth(GAP) + visibleWidth(right) : 0;
    const room = width - visibleWidth(head) - visibleWidth(between) - rightWidth;
    const told = room > 0 ? (names?.(room) ?? "") : "";
    const left = told ? `${head}${between}${told}` : head;
    if (!right) return truncateToWidth(left, width, ELLIPSIS);
    const gap = width - visibleWidth(left) - visibleWidth(right);
    if (gap < visibleWidth(GAP)) return truncateToWidth(`${left}${GAP}${right}`, width, ELLIPSIS);
    return `${left}${" ".repeat(gap)}${right}`;
}

/** What a row on the spine opens: a raised box beside `gutter`, whose lines `write` fits its room. */
export function spineBox(
    theme: Theme,
    width: number,
    write: (room: number) => readonly string[],
    gutter: string,
): string[] {
    const room = Math.max(1, width - SPINE_GUTTER - 2 * BOX_PAD.length);
    return write(room).map((line) => {
        const body = `${BOX_PAD}${truncateToWidth(line, room, ELLIPSIS, true)}${BOX_PAD}`;
        const box = paintRow(theme, body, config.expandedCardBackground);
        return truncateToWidth(`${gutter}${box}`, width, "");
    });
}

/** A thought's row, such as ` ✻ Thought for 12.4s  Find the timing`; `node` replaces its own mark. */
export function thoughtRow(
    theme: Theme,
    thought: { node?: string; running?: boolean; elapsedMs?: number; about?: string },
    width: number,
): string {
    const { node, running, elapsedMs, about } = thought;
    const verb = stageText(theme, "thinking", running ? "Thinking" : "Thought");
    return spineRow(
        {
            node: node ?? stageText(theme, "thinking", THINKING_MARK),
            label: elapsedMs
                ? `${verb} ${theme.fg("muted", `for ${formatSeconds(elapsedMs)}`)}`
                : verb,
            names: (room) => theme.fg("muted", fitSummary(about ?? "", room, 0)),
        },
        width,
    );
}

/** A thought under way, such as ` ✶ Thinking  Find the timing        3.2s`. */
export function liveThoughtRow(
    theme: Theme,
    animation: ThinkingAnimation,
    thought: { title?: string; elapsedMs?: number },
    width: number,
): string {
    const { mark, word } = animation.frame(theme, Date.now());
    const { title, elapsedMs } = thought;
    return spineRow(
        {
            node: mark,
            label: word,
            names: (room) => theme.fg("thinkingText", fitSummary(title ?? "", room, 0)),
            right: elapsedMs ? theme.fg("muted", formatSeconds(elapsedMs)) : "",
        },
        width,
    );
}
