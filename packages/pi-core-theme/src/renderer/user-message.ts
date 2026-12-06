import {
    UserMessageComponent,
    type ExtensionContext,
    type MarkdownTransformContext,
    type MarkdownTransformer,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    Markdown,
    truncateToWidth,
    visibleWidth,
    type Component,
    type MarkdownTheme,
} from "@earendil-works/pi-tui";

import { inkText, paintRow, surface } from "../ui/style.ts";
import { walkTranscript, type TranscriptTui } from "./transcript.ts";

/** Below this width the `YOU ❯` gutter would crowd out the message, so it shrinks to `❯`. */
const WIDE_MIN_WIDTH = 24;
const WIDE_MARK = "YOU ❯";
const COMPACT_MARK = "❯";
const WIDE_PAD = "  ";
const COMPACT_PAD = " ";
const WIDE_GUTTER_WIDTH = visibleWidth(WIDE_PAD) * 2 + visibleWidth(WIDE_MARK);
const COMPACT_GUTTER_WIDTH = visibleWidth(COMPACT_PAD) * 2 + visibleWidth(COMPACT_MARK);
/** Columns kept clear on the right, so a line never touches the transcript edge. */
const WIDE_RIGHT_MARGIN = 2;
const COMPACT_RIGHT_MARGIN = 1;

/** Pi keeps the message fields private; the band reads them to draw the message it replaced. */
interface UserMessageInternals extends Component {
    text: string;
    markdownTheme: MarkdownTheme;
    markdownTransformers: readonly MarkdownTransformer[];
    messageId?: string;
    timestamp?: string;
    rebuild(): void;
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

/**
 * One user message: the `YOU ❯` gutter, its Markdown beside it, and a blank surface row above and
 * below. The theme is read on every render, so a palette switch repaints the band in place.
 */
class LuneUserBand implements Component {
    private readonly context: ExtensionContext;
    private readonly markdown: Markdown;
    private cached: { width: number; colors: unknown; lines: string[] } | undefined;

    constructor(context: ExtensionContext, message: UserMessageInternals) {
        this.context = context;
        // No Markdown padding: the band owns the gutter, the right margin and the blank rows.
        this.markdown = new Markdown(
            message.text,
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
        this.markdown.invalidate();
    }

    render(width: number): readonly string[] {
        if (width <= 0) return [];

        const theme = this.context.ui.theme;
        const cached = this.cached;

        if (cached && cached.width === width && cached.colors === theme.colors) {
            return cached.lines;
        }

        const lines = this.build(theme, width);

        this.cached = { width, colors: theme.colors, lines };

        return lines;
    }

    private build(theme: Theme, width: number): string[] {
        const wide = width >= WIDE_MIN_WIDTH;
        const gutter = wide ? WIDE_GUTTER_WIDTH : COMPACT_GUTTER_WIDTH;
        const margin = wide ? WIDE_RIGHT_MARGIN : COMPACT_RIGHT_MARGIN;
        const inner = Math.max(1, width - gutter - margin);
        const rendered = this.markdown.render(inner);
        const lines = rendered.length > 0 ? rendered : [""];
        const prefix = wide
            ? `${WIDE_PAD}${theme.bold(theme.fg("accent", WIDE_MARK))}${WIDE_PAD}`
            : `${COMPACT_PAD}${theme.bold(theme.fg("accent", COMPACT_MARK))}${COMPACT_PAD}`;
        const continuation = " ".repeat(gutter);
        const background = surface(theme, "surfaceRaised");
        const rows = [paintRow(theme, " ".repeat(width), background)];

        for (const [index, line] of lines.entries()) {
            const row = `${index === 0 ? prefix : continuation}${line}`;

            rows.push(paintRow(theme, fitRow(row, width), background));
        }

        rows.push(paintRow(theme, " ".repeat(width), background));

        return rows;
    }
}

/**
 * Draws every user message as the raised `YOU ❯` band.
 *
 * Only `rebuild()` is replaced, never `render()`: Pi wraps the first and last rendered line with
 * its `OSC 133` prompt zones there, and the band is a plain child of that container, so the zones
 * keep following the message.
 */
export function installUserMessages(
    context: ExtensionContext,
    getTui: () => TranscriptTui | undefined,
): { refresh(): void; dispose(): void } {
    const prototype = UserMessageComponent.prototype as unknown as UserMessageInternals;
    const original = prototype.rebuild;
    let installed = true;

    const rebuild = function (this: UserMessageComponent): void {
        if (!installed) {
            original.call(this);
            return;
        }

        this.clear();
        // The zone-marked copy of the previous lines must not survive the new content.
        (this as unknown as { zoneLines?: unknown }).zoneLines = undefined;
        this.addChild(new LuneUserBand(context, this as unknown as UserMessageInternals));
    };

    const refresh = (): void => {
        walkTranscript(getTui(), (component) => {
            if (component instanceof UserMessageComponent) {
                (component as unknown as UserMessageInternals).rebuild();
            }
        });
        getTui()?.requestRender();
    };

    prototype.rebuild = rebuild;
    // Instances already in the transcript are built, so they switch over on the first refresh.
    refresh();

    return {
        refresh,
        dispose() {
            installed = false;
            if (prototype.rebuild === rebuild) prototype.rebuild = original;
            refresh();
        },
    };
}
