import {
    SkillInvocationMessageComponent,
    UserMessageComponent,
    type ExtensionContext,
    type MarkdownTransformer,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    hyperlink,
    Markdown,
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
import {
    fitRow,
    messageHead,
    messageTransform,
    pinMessage,
    RIGHT_MARGIN,
    SentTime,
    type MessageHost,
} from "./message-head.ts";
import { installSkillMessages } from "./skill-message.ts";
import {
    railFade,
    railText,
    SPINE_JOINS,
    SPINE_OPENS,
    spineRail,
    type SpineTracker,
} from "./spine.ts";
import { walkTranscript, type TranscriptTui } from "./transcript.ts";

/** The rail beside a count of folded lines. */
const FOLDED_RAIL = "┊";
/** A message longer than this folds to its first lines, so a pasted log never buries the turn. */
const FOLD_OVER = 12;
const FOLDED_LINES = 8;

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

/** What outlives a band, which is rebuilt with its message. */
interface MessageState {
    expanded: boolean;
    readonly sent: SentTime;
}

/**
 * One user message as the head of its turn: ` ╭─ YOU ❯ ` opens the spine in the accent, and its
 * rail runs down beside the Markdown, fading into the rail of the reply. The theme is read on every
 * render, so a palette switch repaints the band in place.
 */
class LuneUserBand implements Component {
    private readonly host: MessageHost;
    private readonly message: Component;
    private readonly state: MessageState;
    private readonly markdown: Markdown;
    private readonly disclosure = new Disclosure();
    private folds = false;
    private cached: { key: readonly unknown[]; lines: string[] } | undefined;
    private pinned: { key: readonly unknown[]; lines: string[] } | undefined;

    constructor(host: MessageHost, message: UserMessageInternals, state: MessageState) {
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
                transform: messageTransform(
                    "user",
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
            spine.skillOf(this.message),
            this.state.sent.label(),
        ];

        if (this.cached?.key.every((value, index) => value === key[index])) {
            return this.cached.lines;
        }

        const lines = this.build(theme, width);

        this.cached = { key, lines };

        return lines;
    }

    /** The message as the heading of a screen that shows its turn further down. */
    renderPinned(width: number): readonly string[] {
        if (width <= 0) return [];

        const theme = this.host.context.ui.theme;
        const { sent } = this.state;
        const key = [width, theme.colors, sent.label()];

        if (!this.pinned?.key.every((value, index) => value === key[index]))
            this.pinned = {
                key,
                lines: pinMessage(theme, width, sent, ({ inner }) => this.write(inner)),
            };

        return this.pinned.lines;
    }

    /** The text of the message in lines of `room` columns. */
    write(room: number): string[] {
        const { context } = this.host;
        return this.markdown
            .render(room)
            .map((line) => paintImages(context.ui.theme, line, context.cwd));
    }

    private build(theme: Theme, width: number): string[] {
        const { spine } = this.host;
        const lead = railText(theme, spine.joins(this.message) ? SPINE_JOINS : SPINE_OPENS, 0);
        const head = messageHead(theme, width, lead, this.state.sent);
        const { gutter } = head;
        // Words sent with a skill go on below its head, which already bears the mark and the time.
        const above = spine.skillOf(this.message) ? 1 : 0;
        const written = this.write(above ? head.room : head.inner);
        const lines = written.length > 0 ? written : [""];
        this.folds = lines.length > FOLD_OVER;
        const shown = this.folds && !this.state.expanded ? lines.slice(0, FOLDED_LINES) : lines;
        const height = above + shown.length + (this.folds ? 1 : 0);
        const fadeAt = (row: number) => railFade(above + row, height);
        const rows = shown.map((line, row) =>
            row === 0 && !above
                ? head.open(line)
                : `${fitRow(spineRail(theme, fadeAt(row)), gutter)}${line}`,
        );
        spine.drew(this.message, height);

        this.disclosure.reset();
        if (this.folds) {
            const hidden = lines.length - shown.length;
            const fade = fadeAt(shown.length);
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
    /** Whether a message of the user's starts at a component. */
    heads(component: Component): boolean;
    /** The short form of a message for the top of the screen. */
    renderPinned(message: Component, width: number): readonly string[];
    refresh(): void;
    dispose(): void;
} {
    const prototype = UserMessageComponent.prototype as unknown as UserMessageInternals;
    const original = prototype.rebuild;
    const host: MessageHost = { context, hover, expansion, spine };
    const states = new WeakMap<UserMessageComponent, MessageState>();
    let installed = true;
    let refreshing = false;

    const stateOf = (message: UserMessageComponent): MessageState => {
        let state = states.get(message);
        if (!state) {
            const { timestamp } = message as unknown as UserMessageInternals;
            state = { expanded: false, sent: new SentTime(timestamp, refreshing) };
            states.set(message, state);
        }
        return state;
    };
    const bandOf = (message: Component | undefined) =>
        message instanceof UserMessageComponent
            ? message.children.find((child) => child instanceof LuneUserBand)
            : undefined;
    const skills = installSkillMessages(
        host,
        (skill, room) => bandOf(spine.wordsOf(skill))?.write(room) ?? [],
    );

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
                } else if (component instanceof SkillInvocationMessageComponent) {
                    skills.adopt(component);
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
        heads: (component) => spine.heads(component),
        renderPinned(message, width) {
            return message instanceof SkillInvocationMessageComponent
                ? skills.renderPinned(message, width)
                : (bandOf(message)?.renderPinned(width) ?? []);
        },
        refresh,
        dispose() {
            installed = false;
            skills.dispose();
            if (prototype.rebuild === rebuild) prototype.rebuild = original;
            if (prototype.setExpanded === setExpanded) delete prototype.setExpanded;
            refresh();
        },
    };
}
