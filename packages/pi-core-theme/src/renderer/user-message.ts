import {
    UserMessageComponent,
    type ExtensionContext,
    type MarkdownTransformContext,
    type MarkdownTransformer,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    hyperlink,
    Markdown,
    stripTerminalSequences,
    truncateToWidth,
    visibleWidth,
    type Component,
    type MarkdownTheme,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";

import { config } from "../config/config.ts";
import { Disclosure } from "../ui/disclosure.ts";
import type { ExpansionState } from "../ui/expansion.ts";
import type { HoverState } from "../ui/hover.ts";
import { sessionImages } from "../ui/image-placeholders.ts";
import { inkText, SHOW_LESS, SHOW_MORE, stageText } from "../ui/style.ts";
import { fileHref, hyperlinksEnabled } from "../utils/links.ts";
import { railFade, railText, spineRail, type SpineTracker } from "./spine.ts";
import { walkTranscript, type TranscriptTui } from "./transcript.ts";

/** Below this width the `YOU ❯` mark would crowd out the message, so it shrinks to `❯`. */
const WIDE_MIN_WIDTH = 24;
const WIDE_MARK = "YOU ❯";
const COMPACT_MARK = "❯";
/** Where the spine starts, or where a message sent mid-turn joins it. */
const OPENS = "╭─";
const JOINS = "├─";
/** The rail beside a count of folded lines. */
const FOLDED_RAIL = "┊";
/** Kept clear on the right, where Pi draws its scrollbar. */
const RIGHT_MARGIN = 1;
/** Below this width the message needs the columns its time would take. */
const TIME_MIN_WIDTH = 64;
const TIME_GAP = "  ";
/** A message longer than this folds to its first lines, so a pasted log never buries the turn. */
const FOLD_OVER = 12;
const FOLDED_LINES = 8;
/** The most rows of a message at the top of the screen, which the transcript goes without. */
const PINNED_ROWS = 3;
/** Sets a pinned message off from the transcript below it. */
const PINNED_EDGE = "▔";

/** Pi keeps the message fields private; the band reads them to draw the message it replaced. */
interface UserMessageInternals extends Component {
    text: string;
    markdownTheme: MarkdownTheme;
    markdownTransformers: readonly MarkdownTransformer[];
    messageId?: string;
    timestamp?: string;
    rebuild(): void;
    /** Absent in Pi, whose own messages never fold. */
    setExpanded?(expanded: boolean): void;
}

/** Draws the images of a rendered line in the hue of the row that reads them, linked to the file. */
function paintImages(theme: Theme, line: string, cwd: string): string {
    return sessionImages.paintSent(line, (label, path) => {
        const text = stageText(theme, "read", label);
        const href = hyperlinksEnabled() ? fileHref(path, cwd) : undefined;
        return href ? hyperlink(text, href) : text;
    });
}

/** Pads a row to exactly `width` columns, so a long Markdown line never widens the band. */
function fitRow(text: string, width: number): string {
    return truncateToWidth(text, width, "", true);
}

/**
 * Pi's own transformer pipeline for a user message: the context is fixed to `"user"` and never
 * streaming, and a transformer that throws leaves the Markdown it received.
 */
function userTransform(
    transformers: readonly MarkdownTransformer[],
    messageId: string | undefined,
    timestamp: string | undefined,
): (markdown: string, availableWidth: number) => string {
    return (markdown, availableWidth) => {
        const context: MarkdownTransformContext = {
            messageType: "user",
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
function sentLabel(sent: Date): string {
    const time = sent.toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    });
    if (sent.toDateString() === new Date().toDateString()) return time;
    return `${sent.toLocaleDateString(undefined, { month: "short", day: "numeric" })} ${time}`;
}

/** What outlives a band, which is rebuilt with its message. */
interface MessageState {
    expanded: boolean;
    /** Unknown for a message that was on screen before the theme, if Pi did not tell it. */
    sent?: Date;
}

interface BandHost {
    readonly context: ExtensionContext;
    readonly hover: HoverState;
    readonly expansion: ExpansionState;
    readonly spine: SpineTracker;
}

/**
 * One user message as the head of its turn: ` ╭─ YOU ❯ ` opens the spine in the accent, and its
 * rail runs down beside the Markdown, fading into the rail of the reply. The theme is read on every
 * render, so a palette switch repaints the band in place.
 */
class LuneUserBand implements Component {
    private readonly host: BandHost;
    private readonly message: Component;
    private readonly state: MessageState;
    private readonly markdown: Markdown;
    private readonly disclosure = new Disclosure();
    private folds = false;
    private clock?: { text: string; until: number };
    private cached: { key: readonly unknown[]; lines: string[] } | undefined;
    private pinned: { key: readonly unknown[]; lines: string[] } | undefined;

    constructor(host: BandHost, message: UserMessageInternals, state: MessageState) {
        const { context } = host;
        this.host = host;
        this.message = message;
        this.state = state;
        // No Markdown padding: the band owns the gutter and the right margin.
        this.markdown = new Markdown(
            config.imagePlaceholders ? sessionImages.collapseSent(message.text) : message.text,
            0,
            0,
            message.markdownTheme,
            { color: (content) => inkText(context.ui.theme, content) },
            {
                preserveOrderedListMarkers: true,
                preserveBackslashEscapes: true,
                transform: userTransform(
                    message.markdownTransformers,
                    message.messageId,
                    message.timestamp,
                ),
            },
        );
    }

    invalidate(): void {
        this.cached = undefined;
        this.pinned = undefined;
        this.markdown.invalidate();
    }

    /** Locale formatting is expensive across a long transcript. Only midnight changes a label. */
    private timeLabel(): string {
        const { sent } = this.state;
        if (!sent) return "";
        if (!this.clock || Date.now() >= this.clock.until)
            this.clock = { text: sentLabel(sent), until: new Date().setHours(24, 0, 0, 0) };
        return this.clock.text;
    }

    render(width: number): readonly string[] {
        if (width <= 0) return [];

        const { context, hover, spine } = this.host;
        const theme = context.ui.theme;
        const key = [
            width,
            theme.colors,
            this.state.expanded,
            hover.has(this.state),
            spine.joins(this.message),
            this.timeLabel(),
        ];

        if (this.cached?.key.every((value, index) => value === key[index])) {
            return this.cached.lines;
        }

        const lines = this.build(theme, width);

        this.cached = { key, lines };

        return lines;
    }

    /**
     * The message as the heading of a screen that shows its turn further down. The edge below cuts
     * it off the spine, so it bears no rail, and it drops blank lines to stay short.
     */
    renderPinned(width: number): readonly string[] {
        if (width <= 0) return [];

        const theme = this.host.context.ui.theme;
        const key = [width, theme.colors, this.timeLabel()];

        if (!this.pinned?.key.every((value, index) => value === key[index])) {
            const { lines: all, gutter, compose } = this.layOut(theme, width, "  ");
            const text = all.filter((line) => stripTerminalSequences(line).trim());
            // A message of images alone still pins its mark and its time.
            const told = text.length > 0 ? text : [""];
            const shown = told.length > PINNED_ROWS ? told.slice(0, PINNED_ROWS - 1) : told;
            const hidden = told.length - shown.length;
            const more = hidden
                ? [theme.fg("dim", `+${hidden} ${hidden === 1 ? "line" : "lines"}`)]
                : [];
            const rows = compose([...shown, ...more], () => "").map((row) => fitRow(row, width));
            // The edge is lit below the mark, where the rail of the message would stand.
            const lit = Math.min(gutter, width);
            this.pinned = {
                key,
                lines: [
                    ...rows,
                    theme.fg("accent", PINNED_EDGE.repeat(lit)) +
                        theme.fg("border", PINNED_EDGE.repeat(width - lit)),
                ],
            };
        }

        return this.pinned.lines;
    }

    /** The lines of the message, and how they stand beside its mark and its time. */
    private layOut(theme: Theme, width: number, lead: string) {
        const mark = theme.bold(
            theme.fg("accent", width >= WIDE_MIN_WIDTH ? WIDE_MARK : COMPACT_MARK),
        );
        const head = ` ${lead} ${mark} `;
        const gutter = visibleWidth(head);
        const label = width >= TIME_MIN_WIDTH ? this.timeLabel() : "";
        const time = label ? theme.fg("dim", label) : "";
        const room = width - gutter - RIGHT_MARGIN;
        const inner = Math.max(1, room - (time ? visibleWidth(TIME_GAP + time) : 0));
        const { cwd } = this.host.context;
        const rendered = this.markdown.render(inner).map((line) => paintImages(theme, line, cwd));
        /** `beside` draws what stands left of each row after the first. */
        const compose = (lines: readonly string[], beside: (row: number) => string): string[] =>
            lines.map((line, index) =>
                index === 0
                    ? `${head}${time ? `${fitRow(line, inner)}${TIME_GAP}${time}` : line}`
                    : `${fitRow(beside(index), gutter)}${line}`,
            );

        return { lines: rendered.length > 0 ? rendered : [""], gutter, compose };
    }

    private build(theme: Theme, width: number): string[] {
        const { spine } = this.host;
        const lead = railText(theme, spine.joins(this.message) ? JOINS : OPENS, 0);
        const { lines, gutter, compose } = this.layOut(theme, width, lead);
        this.folds = lines.length > FOLD_OVER;
        const shown = this.folds && !this.state.expanded ? lines.slice(0, FOLDED_LINES) : lines;
        const height = shown.length + (this.folds ? 1 : 0);
        const rows = compose(shown, (row) => spineRail(theme, railFade(row, height)));
        spine.drew(this.message, height);

        this.disclosure.reset();
        if (this.folds) {
            const hidden = lines.length - shown.length;
            const fade = railFade(shown.length, height);
            const rail = fitRow(spineRail(theme, fade, hidden ? FOLDED_RAIL : undefined), gutter);

            rows.push(
                this.disclosure.render(
                    theme,
                    width - RIGHT_MARGIN,
                    rows.length,
                    this.host.hover.has(this.state),
                    hidden ? `${rail}${theme.fg("dim", `+${hidden} lines`)}` : rail,
                    hidden ? SHOW_MORE : SHOW_LESS,
                    "right",
                ),
            );
        }

        return rows.map((row) => fitRow(row, width));
    }

    /** Only the hint toggles the fold, so a click elsewhere in the message stays free for Pi. */
    handleMouse(event: TuiMouseEvent) {
        if (!config.fullscreenMouse || !this.folds) return undefined;

        const { hover, expansion } = this.host;
        const hint = this.disclosure.contains(event);

        if (event.type === "move") {
            return {
                handled: true,
                render: hint ? hover.focus(this.state) : hover.blur(this.state),
            };
        }

        if (event.type !== "click" || event.button !== "left" || !hint) return undefined;

        hover.clear();
        expansion.set(this.state, !this.state.expanded, (expanded) => {
            this.state.expanded = expanded;
        });

        return { handled: true, render: true };
    }
}

/**
 * Draws every user message as the `╭─ YOU ❯` head of its turn.
 *
 * Only `rebuild()` is replaced, never `render()`: Pi wraps the first and last rendered line with
 * its `OSC 133` prompt zones there, and the band is a plain child of that container, so the zones
 * keep following the message.
 */
export function installUserMessages(
    context: ExtensionContext,
    getTui: () => TranscriptTui | undefined,
    hover: HoverState,
    expansion: ExpansionState,
    spine: SpineTracker,
): {
    /** The short form of a message for the top of the screen. */
    renderPinned(message: UserMessageComponent, width: number): readonly string[];
    refresh(): void;
    dispose(): void;
} {
    const prototype = UserMessageComponent.prototype as unknown as UserMessageInternals;
    const original = prototype.rebuild;
    const host: BandHost = { context, hover, expansion, spine };
    const states = new WeakMap<UserMessageComponent, MessageState>();
    let installed = true;
    let refreshing = false;

    /** Pi tells when a message was sent only as it reopens a session; a new one was sent now. */
    const stateOf = (message: UserMessageComponent): MessageState => {
        let state = states.get(message);
        if (!state) {
            const { timestamp } = message as unknown as UserMessageInternals;
            const sent = timestamp ? new Date(timestamp) : refreshing ? undefined : new Date();
            state = { expanded: false, sent };
            states.set(message, state);
        }
        return state;
    };

    const rebuild = function (this: UserMessageComponent): void {
        if (!installed) {
            original.call(this);
            return;
        }

        this.clear();
        // The zone-marked copy of the previous lines must not survive the new content.
        (this as unknown as { zoneLines?: unknown }).zoneLines = undefined;
        this.addChild(
            new LuneUserBand(host, this as unknown as UserMessageInternals, stateOf(this)),
        );
    };

    /** Pi's own toggle opens every message too, the only way to unfold one without a mouse. */
    const setExpanded = function (this: UserMessageComponent, expanded: boolean): void {
        const state = stateOf(this);
        expansion.release(state);
        state.expanded = expanded;
    };

    const refresh = (): void => {
        refreshing = true;
        try {
            walkTranscript(getTui(), (component) => {
                if (component instanceof UserMessageComponent) {
                    (component as unknown as UserMessageInternals).rebuild();
                }
            });
        } finally {
            refreshing = false;
        }
        getTui()?.requestRender();
    };

    prototype.rebuild = rebuild;
    prototype.setExpanded = setExpanded;
    // Instances already in the transcript are built, so they switch over on the first refresh.
    refresh();

    return {
        renderPinned(message, width) {
            const band = message.children.find((child) => child instanceof LuneUserBand);
            return band?.renderPinned(width) ?? [];
        },
        refresh,
        dispose() {
            installed = false;
            if (prototype.rebuild === rebuild) prototype.rebuild = original;
            if (prototype.setExpanded === setExpanded) delete prototype.setExpanded;
            refresh();
        },
    };
}
