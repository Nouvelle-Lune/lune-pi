import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import type { ToolDisplayConfig } from "../../../config/config.ts";
import { dropBackgroundResets } from "./ansi-utils.ts";
import { createCodeHighlighter } from "./diff-highlight.ts";
import { buildInlineHighlightMap, buildSplitRows } from "./diff-inline.ts";
import {
    MIN_SPLIT_WIDTH,
    renderCompact,
    renderSplit,
    renderUnified,
    type DiffRenderContext,
} from "./diff-layout.ts";
import { resolveDiffPalette } from "./diff-palette.ts";
import {
    countChanges,
    getLineNumberWidth,
    type DiffEntry,
    type DiffLineEntry,
} from "./diff-parse.ts";

/** Below this, only the counts fit. */
const MIN_COMPACT_WIDTH = 8;
/** Below this, line numbers would leave no room for the code. */
const MIN_UNIFIED_WIDTH = 18;

export interface DiffRenderOptions {
    expanded: boolean;
    filePath?: string;
    /** Called when the syntax colors have arrived after a drawing. */
    invalidate?: () => void;
}

/** One change to a file, however it was recorded. */
export interface DiffSource {
    /** Asked for on the first drawing that needs them: a collapsed card may show nothing. */
    entries(): readonly DiffEntry[];
    /** A created file has nothing to show beside its lines. */
    hasOldSide: boolean;
    /** How many rows a collapsed card shows. */
    collapsedLines: number;
    /** Stands above the lines. */
    title?: string;
}

/** The row that counts what a preview leaves out, such as `31 more diff lines`. */
export interface HiddenLinesHint {
    row: number;
    text: string;
}

function longestThatFits(candidates: readonly string[], width: number): string {
    return candidates.find((text) => visibleWidth(text) <= width) ?? "";
}

function isLine(entry: DiffEntry): entry is DiffLineEntry {
    return entry.kind === "line";
}

export function createDiffComponent(
    source: DiffSource,
    options: DiffRenderOptions,
    config: ToolDisplayConfig,
    theme: Theme,
): Component & { readonly hint: HiddenLinesHint | undefined } {
    const limit = options.expanded ? config.expandedPreviewMaxLines : source.collapsedLines;
    const palette = resolveDiffPalette(theme);
    let loaded: readonly DiffEntry[] | undefined;
    const entries = () => (loaded ??= source.entries());
    let drawing: { width: number; lines: string[]; hint?: HiddenLinesHint } | undefined;

    /** What one of the two layouts draws. Kept across widths, because it holds the syntax colors. */
    function prepare(split: boolean) {
        // Reads somewhat more than the limit, so that the rest is counted in rows where possible.
        const budget = config.diffWordWrap ? limit * 2 + 8 : limit + 4;
        const allRows = buildSplitRows(entries());
        const rows = allRows.slice(0, budget);
        const allLines = entries().filter(isLine);
        const inRows = new Set(rows.flatMap(({ left, right }) => [left, right]));
        const lines = split
            ? allLines.filter((line) => inRows.has(line))
            : allLines.slice(0, budget);
        const firstUnread = split ? undefined : allLines[budget];
        return {
            split,
            rows,
            entries: firstUnread ? entries().slice(0, entries().indexOf(firstUnread)) : entries(),
            unread: split ? allRows.length - rows.length : allLines.length - lines.length,
            lineNumberWidth: getLineNumberWidth(entries()),
            inlineHighlights: buildInlineHighlightMap(rows),
            syntaxColors: createCodeHighlighter(options.filePath, theme, lines, () => {
                drawing = undefined;
                options.invalidate?.();
            }),
        };
    }
    let view: ReturnType<typeof prepare> | undefined;

    function bodyRows(width: number): { rows: string[]; unread: number } {
        const wide =
            config.diffViewMode === "split" ||
            (config.diffViewMode === "auto" && width >= config.diffSplitMinWidth);
        const split = source.hasOldSide && wide && width >= MIN_SPLIT_WIDTH;
        if (view?.split !== split) view = prepare(split);
        const ctx: DiffRenderContext = {
            width,
            theme,
            palette,
            indicatorMode: config.diffIndicatorMode,
            wordWrap: config.diffWordWrap,
            lineNumberWidth: view.lineNumberWidth,
            inlineHighlights: view.inlineHighlights,
            highlightLine: view.syntaxColors(),
        };
        const rows = split
            ? renderSplit(view.rows, ctx)
            : width < MIN_UNIFIED_WIDTH
              ? renderCompact(view.entries, ctx)
              : renderUnified(view.entries, ctx);
        return { rows, unread: view.unread };
    }

    function draw(width: number): { lines: string[]; hint?: HiddenLinesHint } {
        // The heading of the card already tells the counts.
        if (limit === 0) return { lines: [] };
        const title = source.title
            ? [dropBackgroundResets(truncateToWidth(theme.fg("dim", source.title), width))]
            : [];
        if (entries().length === 0)
            return { lines: [...title, theme.fg("muted", "(empty file)".slice(0, width))] };
        if (width < MIN_COMPACT_WIDTH) {
            const { added, removed } = countChanges(entries());
            const counts = longestThatFits([`+${added} -${removed}`, "diff", "…"], width);
            return { lines: [...title, theme.fg("toolOutput", counts)] };
        }
        const { rows, unread } = bodyRows(width);
        const lines = [...title, ...rows.slice(0, limit)];
        const hidden = Math.max(0, rows.length - limit) + unread;
        if (hidden === 0) return { lines };
        const unit = hidden === 1 ? "line" : "lines";
        const text = longestThatFits(
            [`${hidden} more diff ${unit}`, `${hidden} more ${unit}`, `+${hidden}`],
            width - 2,
        );
        return {
            lines: [...lines, " ".repeat(width), theme.fg("muted", `… ${text}`.trimEnd())],
            hint: { row: lines.length + 1, text },
        };
    }

    return {
        /** Of the last drawing; undefined when it showed everything. */
        get hint() {
            return drawing?.hint;
        },
        render(width) {
            if (drawing?.width !== width) drawing = { width, ...draw(width) };
            return drawing.lines;
        },
        invalidate() {
            drawing = undefined;
        },
    };
}
