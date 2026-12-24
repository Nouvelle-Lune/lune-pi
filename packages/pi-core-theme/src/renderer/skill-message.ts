import {
    SkillInvocationMessageComponent,
    type MarkdownTransformer,
    type ParsedSkillBlock,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    Markdown,
    truncateToWidth,
    visibleWidth,
    type Component,
    type MarkdownTheme,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";

import { config } from "../config/config.ts";
import { Disclosure } from "../ui/disclosure.ts";
import { patchMethod } from "../ui/hover.ts";
import { hoverText, inkText, moonrise, SHOW_LESS } from "../ui/style.ts";
import {
    fitRow,
    messageHead,
    messageTransform,
    PINNED_LEAD,
    pinMessage,
    RIGHT_MARGIN,
    SentTime,
    type MessageHost,
} from "./message-head.ts";
import { narrative } from "./narrative.ts";
import { SKILL_MARK } from "./skill.ts";
import { railFade, railText, SPINE_JOINS, SPINE_OPENS, spineRail } from "./spine.ts";

/** Pi keeps the message fields private; the band reads them to draw the message it replaced. */
interface SkillMessageInternals extends Component {
    skillBlock: ParsedSkillBlock;
    expanded: boolean;
    markdownTheme: MarkdownTheme;
    markdownTransformers: readonly MarkdownTransformer[];
    messageId?: string;
    timestamp?: string;
    setExpanded(expanded: boolean): void;
}
type SkillRender = (this: SkillInvocationMessageComponent, width: number) => string[];
type SkillMouse = (
    this: SkillInvocationMessageComponent,
    event: TuiMouseEvent,
) => ReturnType<NonNullable<Component["handleMouse"]>>;

const internals = (message: SkillInvocationMessageComponent) =>
    message as unknown as SkillMessageInternals;

/**
 * A `/skill:name` message as the head of its turn, ` ╭─ YOU ❯ ✦ commit`. The words sent with it
 * go on below, as the user message Pi puts there. Opened, it shows the skill's text beside the rail.
 */
class LuneSkillBand {
    private readonly host: MessageHost;
    private readonly message: SkillMessageInternals;
    private readonly sent: SentTime;
    private readonly text: Markdown;
    private readonly less = new Disclosure();
    /** The columns of the name, which opens and closes the text. */
    private name = { from: 0, to: 0 };
    private cached: { key: readonly unknown[]; lines: string[] } | undefined;
    private pinned: { key: readonly unknown[]; lines: string[] } | undefined;

    constructor(host: MessageHost, message: SkillMessageInternals, sent: SentTime) {
        this.host = host;
        this.message = message;
        this.sent = sent;
        this.text = new Markdown(
            message.skillBlock.content,
            0,
            0,
            message.markdownTheme,
            { color: (content) => host.context.ui.theme.fg("muted", content) },
            {
                transform: messageTransform(
                    "custom",
                    message.markdownTransformers,
                    message.messageId,
                    message.timestamp,
                ),
            },
        );
    }

    render(width: number): string[] {
        if (width <= 0) return [];

        const { context, hover, spine } = this.host;
        const theme = context.ui.theme;
        const key = [
            width,
            theme.colors,
            this.message.expanded,
            hover.has(this.message),
            spine.joins(this.message),
            this.sent.label(),
        ];

        if (!this.cached?.key.every((value, index) => value === key[index]))
            this.cached = { key, lines: this.build(theme, width) };

        return this.cached.lines;
    }

    private title(theme: Theme, width: number, hovered = false): string {
        const [mark] = moonrise(theme, [SKILL_MARK]);
        const { name } = this.message.skillBlock;
        const told = hovered ? hoverText(theme, name) : inkText(theme, name);
        return truncateToWidth(`${mark} ${theme.bold(told)}`, width, "…");
    }

    private build(theme: Theme, width: number): string[] {
        const { hover, spine } = this.host;
        const { expanded, skillBlock } = this.message;
        const hovered = hover.has(this.message);
        const lead = railText(theme, spine.joins(this.message) ? SPINE_JOINS : SPINE_OPENS, 0);
        const head = messageHead(theme, width, lead, this.sent);
        const title = this.title(theme, head.inner, hovered);
        const body = expanded ? this.text.render(head.room) : [];
        // An open text ends in a row of its own, which holds the hint that closes it.
        const height = 1 + body.length + (expanded ? 1 : 0);
        // The rail starts to fade beside the user's own words, wherever they are.
        const rail = (row: number) =>
            fitRow(
                spineRail(theme, skillBlock.userMessage ? 0 : railFade(row, height)),
                head.gutter,
            );
        const rows = [head.open(title), ...body.map((line, index) => `${rail(index + 1)}${line}`)];

        this.name = { from: head.gutter, to: head.gutter + visibleWidth(title) };
        this.less.reset();
        if (expanded)
            rows.push(
                this.less.render(
                    theme,
                    width - RIGHT_MARGIN,
                    rows.length,
                    hovered,
                    rail(rows.length),
                    SHOW_LESS,
                    "right",
                ),
            );
        spine.drew(this.message, height);

        return rows.map((row) => fitRow(row, width));
    }

    /** The skill and the words sent with it, as one heading at the top of the screen. */
    renderPinned(width: number, words: (room: number) => readonly string[]): readonly string[] {
        if (width <= 0) return [];
        const theme = this.host.context.ui.theme;
        const key = [width, theme.colors, this.sent.label()];

        if (!this.pinned?.key.every((value, index) => value === key[index]))
            this.pinned = {
                key,
                lines: pinMessage(
                    theme,
                    width,
                    messageHead(theme, width, PINNED_LEAD, this.sent),
                    (head) => [this.title(theme, head.inner), ...words(head.room)],
                ),
            };

        return this.pinned.lines;
    }

    handleMouse(event: TuiMouseEvent) {
        const { hover, expansion } = this.host;
        const onName = event.y === 0 && event.x >= this.name.from && event.x < this.name.to;
        const toggles = onName || this.less.contains(event);

        if (event.type === "move") {
            if (!config.fullscreenMouse) return undefined;
            return {
                handled: true as const,
                render: toggles ? hover.focus(this.message) : hover.blur(this.message),
            };
        }

        if (event.type !== "click" || event.button !== "left" || !toggles) return undefined;

        hover.clear();
        expansion.set(this.message, !this.message.expanded, (expanded) =>
            this.message.setExpanded(expanded),
        );

        return { handled: true as const, render: true };
    }
}

/**
 * Draws a narrative transcript's `/skill:name` messages as heads of their turns; the other
 * displays keep Pi's box. `wordsOf` renders the user message that holds a skill's words.
 */
export function installSkillMessages(
    host: MessageHost,
    wordsOf: (skill: SkillInvocationMessageComponent, room: number) => readonly string[],
): {
    /** Takes in a message that was on screen before the theme. */
    adopt(message: SkillInvocationMessageComponent): void;
    renderPinned(message: SkillInvocationMessageComponent, width: number): readonly string[];
    dispose(): void;
} {
    const prototype = SkillInvocationMessageComponent.prototype;
    const times = new WeakMap<Component, SentTime>();
    const bands = new WeakMap<Component, LuneSkillBand>();

    const sentOf = (message: SkillInvocationMessageComponent, found = false): SentTime => {
        let sent = times.get(message);
        if (!sent) {
            sent = new SentTime(internals(message).timestamp, found);
            times.set(message, sent);
        }
        return sent;
    };
    const bandOf = (message: SkillInvocationMessageComponent): LuneSkillBand => {
        let band = bands.get(message);
        if (!band) {
            band = new LuneSkillBand(host, internals(message), sentOf(message));
            bands.set(message, band);
        }
        return band;
    };
    const undo = [
        // Pi builds a message as it is sent, whatever display it is first drawn in.
        patchMethod<(this: SkillInvocationMessageComponent) => void>(
            prototype,
            "updateDisplay",
            (original) =>
                function () {
                    sentOf(this);
                    original.call(this);
                },
        ),
        patchMethod<SkillRender>(
            prototype,
            "render",
            (original) =>
                function (width) {
                    return narrative() ? bandOf(this).render(width) : original.call(this, width);
                },
        ),
        patchMethod<SkillMouse>(
            prototype,
            "handleMouse",
            (original) =>
                function (event) {
                    return narrative()
                        ? bandOf(this).handleMouse(event)
                        : original.call(this, event);
                },
        ),
        patchMethod<(this: SkillInvocationMessageComponent) => void>(
            prototype,
            "invalidate",
            (original) =>
                function () {
                    bands.delete(this);
                    original.call(this);
                },
        ),
    ];

    return {
        adopt(message) {
            sentOf(message, true);
        },
        renderPinned: (message, width) =>
            bandOf(message).renderPinned(width, (room) => wordsOf(message, room)),
        dispose() {
            for (const restore of undo) restore();
        },
    };
}
