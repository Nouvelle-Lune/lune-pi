import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { DiffIndicatorMode } from "../../../config/config.ts";
import { dropBackgroundResets, onBackground } from "./ansi-utils.ts";
import type { CodeLineHighlighter } from "./diff-highlight.ts";
import type { DiffSpan, SplitDiffRow } from "./diff-inline.ts";
import { highlightWords, type DiffPalette } from "./diff-palette.ts";
import type { DiffEntry, DiffLineEntry, DiffLineKind } from "./diff-parse.ts";
import { fitToWidth, normalizeCodeWhitespace, wrapToWidth } from "./diff-text.ts";

export interface DiffRenderContext {
    width: number;
    theme: Theme;
    palette: DiffPalette;
    indicatorMode: DiffIndicatorMode;
    wordWrap: boolean;
    lineNumberWidth: number;
    inlineHighlights: ReadonlyMap<DiffLineEntry, readonly DiffSpan[]>;
    highlightLine: CodeLineHighlighter;
}

const COLUMN_RULE = " │ ";
const OMISSION_MARK = "⋮";
const MIN_COLUMN_WIDTH = 24;
export const MIN_SPLIT_WIDTH = MIN_COLUMN_WIDTH * 2 + visibleWidth(COLUMN_RULE);

const LINE_COLORS = {
    add: "toolDiffAdded",
    remove: "toolDiffRemoved",
    context: "dim",
} as const;

/** What marks a changed line: a bar along all of its rows, a sign on the first one, or nothing. */
function changeMark(kind: DiffLineKind, continued: boolean, ctx: DiffRenderContext): string {
    if (kind === "context" || ctx.indicatorMode === "none") return " ";
    if (ctx.indicatorMode === "bars") return ctx.theme.fg(LINE_COLORS[kind], "▌");
    return continued ? " " : ctx.theme.fg(LINE_COLORS[kind], kind === "add" ? "+" : "-");
}

/** What stands before the code of a row: its mark, `label` in the number column, and a rule. */
function gutter(
    kind: DiffLineKind,
    label: string,
    ctx: DiffRenderContext,
    continued = false,
    color: Parameters<Theme["fg"]>[0] = LINE_COLORS[kind],
): string {
    const { theme, indicatorMode } = ctx;
    const mark = `${changeMark(kind, continued, ctx)} `;
    const number = `${theme.fg(color, label.padStart(ctx.lineNumberWidth))} `;
    if (indicatorMode === "classic") return `${number}${theme.fg("borderMuted", "│")}${mark}`;
    return `${indicatorMode === "bars" ? mark : ""}${number}${theme.fg("borderMuted", "│ ")}`;
}

/** The code of a line in its syntax colors, with the words that changed set off. */
function styledCode(entry: DiffLineEntry, ctx: DiffRenderContext): string {
    const code = ctx.highlightLine(entry);
    const spans = ctx.inlineHighlights.get(entry) ?? [];
    return entry.lineKind === "context" || spans.length === 0
        ? code
        : highlightWords(code, spans, ctx.palette[entry.lineKind]);
}

function onLineBackground(row: string, kind: DiffLineKind, ctx: DiffRenderContext): string {
    return kind === "context"
        ? dropBackgroundResets(row)
        : onBackground(row, ctx.palette[kind].row);
}

/** A line with its number, `width` columns wide and as many rows high as its code needs. */
function lineRows(
    entry: DiffLineEntry,
    number: number | undefined,
    width: number,
    ctx: DiffRenderContext,
): string[] {
    const kind = entry.lineKind;
    const first = gutter(kind, `${number}`, ctx);
    const next = gutter(kind, "", ctx, true);
    return wrapToWidth(styledCode(entry, ctx), width - visibleWidth(first), ctx.wordWrap).map(
        (code, index) => onLineBackground(`${index === 0 ? first : next}${code}`, kind, ctx),
    );
}

/** A row without code, `width` columns wide. */
function emptyRow(label: string, width: number, ctx: DiffRenderContext): string {
    return fitToWidth(gutter("context", label, ctx), width);
}

function textRows(text: string, ctx: DiffRenderContext): string[] {
    return wrapToWidth(normalizeCodeWhitespace(text), ctx.width, ctx.wordWrap).map((row) =>
        ctx.theme.fg("toolDiffContext", row),
    );
}

export function renderUnified(entries: readonly DiffEntry[], ctx: DiffRenderContext): string[] {
    return entries.flatMap((entry) => {
        if (entry.kind === "omission") return [emptyRow(OMISSION_MARK, ctx.width, ctx)];
        if (entry.kind === "text") return textRows(entry.text, ctx);
        const number = entry.lineKind === "add" ? entry.newLineNumber : entry.oldLineNumber;
        return lineRows(entry, number, ctx.width, ctx);
    });
}

/** Without line numbers, for a narrow place. */
export function renderCompact(entries: readonly DiffEntry[], ctx: DiffRenderContext): string[] {
    return entries.flatMap((entry) => {
        if (entry.kind === "omission")
            return [fitToWidth(`  ${ctx.theme.fg("dim", OMISSION_MARK)}`, ctx.width)];
        if (entry.kind === "text") return textRows(entry.text, ctx);
        const kind = entry.lineKind;
        return wrapToWidth(styledCode(entry, ctx), ctx.width - 2, ctx.wordWrap).map((code, index) =>
            onLineBackground(`${changeMark(kind, index > 0, ctx)} ${code}`, kind, ctx),
        );
    });
}

/** The old file beside the new one. */
export function renderSplit(rows: readonly SplitDiffRow[], context: DiffRenderContext): string[] {
    const ctx = { ...context, lineNumberWidth: Math.max("OLD".length, context.lineNumberWidth) };
    const rule = ctx.theme.fg("borderMuted", COLUMN_RULE);
    const leftWidth = Math.floor((ctx.width - visibleWidth(COLUMN_RULE)) / 2);
    const rightWidth = ctx.width - visibleWidth(COLUMN_RULE) - leftWidth;
    const ruleColumn = stripVTControlCharacters(gutter("context", "", ctx)).indexOf("│");
    const border = (width: number) =>
        `${"─".repeat(ruleColumn)}┬${"─".repeat(width - ruleColumn - 1)}`;
    const title = (label: string, width: number) =>
        fitToWidth(
            gutter("context", label.padEnd(ctx.lineNumberWidth), ctx, false, "muted"),
            width,
        );
    const output = [
        ctx.theme.fg("borderMuted", `${border(leftWidth)}─┬─${border(rightWidth)}`),
        `${title("OLD", leftWidth)}${rule}${title("NEW", rightWidth)}`,
    ];
    for (const { left, right, across } of rows) {
        if (across?.kind === "text") {
            output.push(...textRows(across.text, ctx));
            continue;
        }
        const side = (
            entry: DiffLineEntry | undefined,
            number: number | undefined,
            width: number,
        ) =>
            entry
                ? lineRows(entry, number, width, ctx)
                : [emptyRow(across ? OMISSION_MARK : "", width, ctx)];
        const leftRows = side(left, left?.oldLineNumber, leftWidth);
        const rightRows = side(right, right?.newLineNumber, rightWidth);
        for (let index = 0; index < Math.max(leftRows.length, rightRows.length); index++)
            output.push(
                `${leftRows[index] ?? emptyRow("", leftWidth, ctx)}${rule}${rightRows[index] ?? emptyRow("", rightWidth, ctx)}`,
            );
    }
    return output;
}
