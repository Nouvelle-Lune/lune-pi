import {
    CompactionSummaryMessageComponent,
    type MarkdownTransformer,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    Markdown,
    mixColors,
    type Component,
    type MarkdownTheme,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";

import { config, configRevision } from "../config/config.ts";
import { Disclosure, leadRoom, openHint } from "../ui/disclosure.ts";
import { patchMethod } from "../ui/hover.ts";
import { COMPACTION_MARK, inkText, moonlightColor, SHOW_LESS, SHOW_MORE } from "../ui/style.ts";
import { formatTokens } from "../utils/format-tokens.ts";
import { messageTransform, type MessageHost } from "./message-head.ts";
import { narrative } from "./narrative.ts";
import { spineBox, spineRow } from "./spine-row.ts";
import { SPINE_INDENT, spineRail } from "./spine.ts";
import { THINKING_FRAME_MS } from "./thinking-animation.ts";

/** A new row takes the light over from the input box and calms down within this long. */
const SETTLE_MS = 1200;
const SETTLE_STEPS = 24;

/** Pi keeps the message fields private; the row reads them to draw the box it replaces. */
interface CompactionInternals extends Component {
    message: {
        readonly summary: string;
        readonly tokensBefore: number;
        /** When the compaction ended, in milliseconds. */
        readonly timestamp: number;
    };
    expanded: boolean;
    markdownTheme: MarkdownTheme;
    markdownTransformers: readonly MarkdownTransformer[];
    messageId?: string;
    timestamp?: string;
    setExpanded(expanded: boolean): void;
}
type CompactionRender = (
    this: CompactionSummaryMessageComponent,
    width: number,
) => readonly string[];
type CompactionMouse = (
    this: CompactionSummaryMessageComponent,
    event: TuiMouseEvent,
) => ReturnType<NonNullable<Component["handleMouse"]>>;

interface CompactionHost extends MessageHost {
    repaint(): void;
}

/** A compaction as a row of its turn, ` ◇ Compacted 241k tokens`, with the summary behind it. */
class LuneCompactionRow {
    private readonly host: CompactionHost;
    private readonly message: CompactionInternals;
    private readonly summary: Markdown;
    private readonly more = new Disclosure();
    private cached: { key: readonly unknown[]; lines: string[] } | undefined;
    private settling: NodeJS.Timeout | undefined;

    constructor(host: CompactionHost, message: CompactionInternals) {
        this.host = host;
        this.message = message;
        this.summary = new Markdown(
            message.message.summary,
            0,
            0,
            message.markdownTheme,
            { color: (content) => host.context.ui.theme.fg("customMessageText", content) },
            {
                transform: messageTransform(
                    "summary",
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
        const { expanded } = this.message;
        const inside = spine.role(this.message).continued || spine.runsOn(this.message);
        const glow = this.glow();
        const key = [
            width,
            theme.colors,
            configRevision(),
            expanded,
            hover.has(this.message),
            inside,
            glow,
        ];

        if (!this.cached?.key.every((value, index) => value === key[index]))
            this.cached = { key, lines: this.build(theme, width, inside, glow) };

        return this.cached.lines;
    }

    /** How brightly the row still shines: 1 as it appears, 0 once it is at rest. */
    private glow(): number {
        const age = Date.now() - this.message.message.timestamp;
        if (!(age >= 0 && age < SETTLE_MS)) return 0;
        // Pi draws nothing by itself once the compaction is over.
        this.settling ??= setTimeout(() => {
            this.settling = undefined;
            this.host.repaint();
        }, THINKING_FRAME_MS).unref();
        return Math.round((1 - age / SETTLE_MS) ** 2 * SETTLE_STEPS) / SETTLE_STEPS;
    }

    private build(theme: Theme, width: number, inside: boolean, glow: number): string[] {
        const { expanded, message } = this.message;
        const hovered = this.host.hover.has(this.message);
        const safeWidth = Math.max(1, width - 1);
        const { customMessageLabel } = theme.colors;
        const fg = glow
            ? mixColors(customMessageLabel, moonlightColor(theme), glow, "srgb")
            : customMessageLabel;
        const violet = (text: string) => theme.style(text, { fg });
        const count = theme.bold(inkText(theme, formatTokens(message.tokensBefore)));
        const row = spineRow(
            {
                node: violet(COMPACTION_MARK),
                label: `${theme.bold(violet("Compacted"))} ${count} ${theme.fg("text", "tokens")}`,
            },
            Math.max(1, leadRoom(safeWidth, expanded ? SHOW_LESS : SHOW_MORE)),
        );

        this.more.reset();
        if (!expanded)
            return [this.more.render(theme, safeWidth, 0, hovered, row, undefined, "right")];
        return [
            openHint(theme, safeWidth, row, undefined, "right"),
            ...spineBox(
                theme,
                width,
                (room) => ["", ...this.summary.render(room), ""],
                inside ? spineRail(theme) : SPINE_INDENT,
            ),
        ];
    }

    /** Like a card, it opens at its hint and closes at a click anywhere inside. */
    handleMouse(event: TuiMouseEvent) {
        if (!config.fullscreenMouse) return undefined;

        const { hover, expansion } = this.host;
        const { expanded } = this.message;
        const hint = this.more.contains(event);

        if (event.type === "move")
            return {
                handled: true as const,
                render: hint ? hover.focus(this.message) : hover.blur(this.message),
            };

        if (event.type !== "click" || event.button !== "left" || (!expanded && !hint))
            return undefined;

        hover.clear();
        expansion.set(this.message, !expanded, (next) => this.message.setExpanded(next));

        return { handled: true as const, render: true };
    }
}

/** Draws a narrative transcript's compactions as rows; the other displays keep Pi's box. */
export function installCompactionMessages(host: CompactionHost): { dispose(): void } {
    const prototype = CompactionSummaryMessageComponent.prototype;
    const rows = new WeakMap<Component, LuneCompactionRow>();
    const rowOf = (message: CompactionSummaryMessageComponent): LuneCompactionRow => {
        let row = rows.get(message);
        if (!row) {
            row = new LuneCompactionRow(host, message as unknown as CompactionInternals);
            rows.set(message, row);
        }
        return row;
    };
    const undo = [
        patchMethod<CompactionRender>(
            prototype,
            "render",
            (original) =>
                function (width) {
                    return narrative() ? rowOf(this).render(width) : original.call(this, width);
                },
        ),
        patchMethod<CompactionMouse>(
            prototype,
            "handleMouse",
            (original) =>
                function (event) {
                    return narrative()
                        ? rowOf(this).handleMouse(event)
                        : original.call(this, event);
                },
        ),
        patchMethod<(this: CompactionSummaryMessageComponent) => void>(
            prototype,
            "invalidate",
            (original) =>
                function () {
                    rows.delete(this);
                    original.call(this);
                },
        ),
    ];

    return {
        dispose() {
            for (const restore of undo) restore();
        },
    };
}
