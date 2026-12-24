import type {
    ExtensionContext,
    MarkdownMessageType,
    MarkdownTransformContext,
    MarkdownTransformer,
    Theme,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

import type { Disclosure } from "../ui/disclosure.ts";
import type { ExpansionState } from "../ui/expansion.ts";
import type { HoverState } from "../ui/hover.ts";
import { moonrise, SHOW_LESS, SHOW_MORE } from "../ui/style.ts";
import type { SpineTracker } from "./spine.ts";

/** Below this width a name would crowd out the message, so `YOU ❯` shrinks to `❯`. */
export const WIDE_MIN_WIDTH = 24;
const WIDE_WORDS = ["YOU", "❯"] as const;
const COMPACT_WORDS = ["❯"] as const;
/** Kept clear on the right, where Pi draws its scrollbar. */
export const RIGHT_MARGIN = 1;
/** Below this width the message needs the columns its time would take. */
const TIME_MIN_WIDTH = 64;
const TIME_GAP = "  ";
/** The most rows of a message at the top of the screen, which the transcript goes without. */
const PINNED_ROWS = 3;
/** Sets a pinned message off from the transcript below it. */
const PINNED_EDGE = "▔";
/** Stands where a pinned message has no spine to start. */
export const PINNED_LEAD = "  ";
/** A message longer than this folds to its first lines, so a pasted log never buries the turn. */
const FOLD_OVER = 12;
const FOLDED_LINES = 8;
/** The rail beside a count of folded lines. */
const FOLDED_RAIL = "┊";

/** What a message of the user's reads of the session it is drawn in. */
export interface MessageHost {
    readonly context: ExtensionContext;
    readonly hover: HoverState;
    readonly expansion: ExpansionState;
    readonly spine: SpineTracker;
}

/** Pads a row to exactly `width` columns, so a long Markdown line never widens the band. */
export function fitRow(text: string, width: number): string {
    return truncateToWidth(text, width, "", true);
}

/**
 * Pi's own transformer pipeline for a settled message: a transformer that throws leaves the
 * Markdown it received.
 */
export function messageTransform(
    messageType: MarkdownMessageType,
    transformers: readonly MarkdownTransformer[],
    messageId: string | undefined,
    timestamp: string | undefined,
): (markdown: string, availableWidth: number) => string {
    return (markdown, availableWidth) => {
        const context: MarkdownTransformContext = {
            messageType,
            isStreaming: false,
            availableWidth,
            messageId,
            timestamp,
        };
        let transformed = markdown;

        for (const transformer of transformers) {
            try {
                const next = transformer(transformed, context);

                if (typeof next === "string") transformed = next;
            } catch {
                // Pi skips a failing transformer instead of dropping the message.
            }
        }

        return transformed;
    };
}

/** When a message was sent, with its date once that day has passed: `14:32`, `Dec 21 14:32`. */
export class SentTime {
    private readonly sent: Date | undefined;
    private clock?: { text: string; until: number };

    /**
     * Pi tells when a message was sent only as it reopens a session. Without a `timestamp` a new
     * message was sent now, and one that was already on screen (`found`) at a time nobody knows.
     */
    constructor(timestamp: string | number | undefined, found: boolean) {
        this.sent = timestamp ? new Date(timestamp) : found ? undefined : new Date();
    }

    /** Locale formatting is expensive across a long transcript. Only midnight changes a label. */
    label(): string {
        const { sent } = this;
        if (!sent) return "";
        if (!this.clock || Date.now() >= this.clock.until) {
            const time = sent.toLocaleTimeString(undefined, {
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
            });
            const today = sent.toDateString() === new Date().toDateString();
            const day = sent.toLocaleDateString(undefined, { month: "short", day: "numeric" });
            this.clock = {
                text: today ? time : `${day} ${time}`,
                until: new Date().setHours(24, 0, 0, 0),
            };
        }
        return this.clock.text;
    }
}

/** The first row of a message of the user's, and the columns it leaves the rows below it. */
export interface MessageHead {
    /** The columns left of the message, under its mark. */
    readonly gutter: number;
    /** The columns of a row below the first, and of the first row beside the time. */
    readonly room: number;
    readonly inner: number;
    /** Puts the mark before a line and the time after it. */
    open(line: string): string;
}

/** Lays out ` ╭─ YOU ❯ message   14:32`, with `lead` in the place of its `╭─`. */
export function messageHead(theme: Theme, width: number, lead: string, sent: SentTime) {
    const mark = moonrise(theme, width >= WIDE_MIN_WIDTH ? WIDE_WORDS : COMPACT_WORDS).join(" ");
    return headAfter(theme, width, ` ${lead} ${mark} `, sent.label());
}

/** The first row of a message whose lead and name are `start`, with `right` flush right. */
export function headAfter(theme: Theme, width: number, start: string, right: string) {
    const gutter = visibleWidth(start);
    const label = width >= TIME_MIN_WIDTH ? right : "";
    const time = label ? `${TIME_GAP}${theme.fg("dim", label)}` : "";
    const room = Math.max(1, width - gutter - RIGHT_MARGIN);
    const inner = Math.max(1, room - visibleWidth(time));
    const head: MessageHead = {
        gutter,
        room,
        inner,
        open: (line) => `${start}${time ? `${fitRow(line, inner)}${time}` : line}`,
    };
    return head;
}

/** The lines a long message shows, and how many it folds away until it is `expanded`. */
export function foldLines(lines: readonly string[], expanded: boolean) {
    const folds = lines.length > FOLD_OVER;
    const shown = folds && !expanded ? lines.slice(0, FOLDED_LINES) : lines;
    return { folds, shown, hidden: lines.length - shown.length };
}

/** The row below a message that folds: ` ┊  +14 lines   [+] more`, or the hint that closes it. */
export function foldRow(
    theme: Theme,
    width: number,
    hint: Disclosure,
    place: { row: number; hidden: number; hovered: boolean; rail: (glyph?: string) => string },
): string {
    const { row, hidden, hovered, rail } = place;
    return hint.render(
        theme,
        width - RIGHT_MARGIN,
        row,
        hovered,
        hidden ? `${rail(FOLDED_RAIL)}${theme.fg("dim", `+${hidden} lines`)}` : rail(),
        hidden ? SHOW_MORE : SHOW_LESS,
        "right",
    );
}

/**
 * A message as the heading of a screen that shows its turn further down. The edge below cuts it
 * off the spine, so it bears no rail, and it drops blank lines to stay short.
 */
export function pinMessage(
    theme: Theme,
    width: number,
    head: MessageHead,
    write: (head: MessageHead) => readonly string[],
): string[] {
    const text = write(head).filter((line) => stripTerminalSequences(line).trim());
    // A message of images alone still pins its mark and its time.
    const told = text.length > 0 ? text : [""];
    const shown = told.length > PINNED_ROWS ? told.slice(0, PINNED_ROWS - 1) : told;
    const hidden = told.length - shown.length;
    const more = hidden ? [theme.fg("dim", `+${hidden} ${hidden === 1 ? "line" : "lines"}`)] : [];
    // The edge is lit below the mark, where the rail of the message would stand.
    const lit = Math.min(head.gutter, width);
    return [
        ...[...shown, ...more].map((line, index) =>
            fitRow(index === 0 ? head.open(line) : `${" ".repeat(head.gutter)}${line}`, width),
        ),
        theme.fg("accent", PINNED_EDGE.repeat(lit)) +
            theme.fg("border", PINNED_EDGE.repeat(width - lit)),
    ];
}
