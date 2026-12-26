import {
    CompactionSummaryMessageComponent,
    type MarkdownTransformer,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    Markdown,
    type Component,
    type MarkdownTheme,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";

import { config, configRevision } from "../config/config.ts";
import { Disclosure, leadRoom, openHint } from "../ui/disclosure.ts";
import { patchMethod } from "../ui/hover.ts";
import { inkText, SHOW_LESS, SHOW_MORE } from "../ui/style.ts";
import { formatTokens } from "../utils/format-tokens.ts";
import { messageTransform, type MessageHost } from "./message-head.ts";
import { narrative } from "./narrative.ts";
import { spineBox, spineRow } from "./spine-row.ts";
import { SPINE_INDENT, spineRail } from "./spine.ts";

/** Sets the row apart from the calls around it, which it is none of. */
const COMPACTION_MARK = "◇";

/** Pi keeps the message fields private; the row reads them to draw the box it replaces. */
interface CompactionInternals extends Component {
    message: { readonly summary: string; readonly tokensBefore: number };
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

/** A compaction as a row of its turn, ` ◇ Compacted 241k tokens`, with the summary behind it. */
class LuneCompactionRow {
    private readonly host: MessageHost;
    private readonly message: CompactionInternals;
    private readonly summary: Markdown;
    private readonly more = new Disclosure();
    private cached: { key: readonly unknown[]; lines: string[] } | undefined;

    constructor(host: MessageHost, message: CompactionInternals) {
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
        const key = [
            width,
            theme.colors,
            configRevision(),
            expanded,
            hover.has(this.message),
            inside,
        ];

        if (!this.cached?.key.every((value, index) => value === key[index]))
            this.cached = { key, lines: this.build(theme, width, inside) };

        return this.cached.lines;
    }

    private build(theme: Theme, width: number, inside: boolean): string[] {
        const { expanded, message } = this.message;
        const hovered = this.host.hover.has(this.message);
        const safeWidth = Math.max(1, width - 1);
        const violet = (text: string) => theme.fg("customMessageLabel", text);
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
export function installCompactionMessages(host: MessageHost): { dispose(): void } {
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
