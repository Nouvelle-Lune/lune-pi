import { getMarkdownTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { Markdown, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { config } from "../config/config.ts";
import type {
    LuneToolBlock,
    LuneToolFieldItem,
    LuneToolQaItem,
} from "@lune_99/pi-lune-extensions-core/theme";
import { inkText, normalizeTone, SEPARATOR, sectionLabel } from "../ui/style.ts";
import { sanitizeToolResultText } from "../utils/tool-result-sanitize.ts";
import { singleLine } from "./tool/summary.ts";

export interface RenderedBlocks {
    readonly lines: string[];
    readonly truncated: boolean;
}

function fieldRows(theme: Theme, fields: readonly LuneToolFieldItem[], width: number): string[] {
    if (!Array.isArray(fields)) return [];
    const items: LuneToolFieldItem[] = [];
    for (const item of fields) {
        const label = singleLine(item?.label);
        const value = item?.value;
        if (label && typeof value === "string") items.push({ label, value, tone: item.tone });
    }
    if (!items.length) return [];
    const keyWidth = Math.min(
        14,
        items.reduce((max, item) => Math.max(max, visibleWidth(item.label)), 0),
    );
    const valueWidth = Math.max(1, width - keyWidth - 2);
    const indent = " ".repeat(keyWidth + 2);
    const lines: string[] = [];
    for (const { label, value, tone } of items) {
        const key = theme.fg("muted", truncateToWidth(label, keyWidth, "…", true)) + "  ";
        const rows = wrapTextWithAnsi(sanitizeToolResultText(value), valueWidth);
        const color = normalizeTone(tone);
        for (const [index, row] of rows.entries())
            lines.push((index === 0 ? key : indent) + theme.fg(color, row));
    }
    return lines;
}

function qaRows(theme: Theme, items: readonly LuneToolQaItem[], width: number): string[] {
    if (!Array.isArray(items)) return [];
    const answerWidth = Math.max(1, width - 4);
    const answerLead = `  ${theme.fg("accent", "›")} `;
    const lines: string[] = [];
    for (const item of items) {
        const question = item?.question;
        if (typeof question !== "string") continue;
        const header = singleLine(item.header);
        const lead = header ? theme.fg("accent", header) + theme.fg("dim", SEPARATOR) : "";
        const prompt = inkText(theme, sanitizeToolResultText(question).trim());
        for (const row of wrapTextWithAnsi(lead + prompt, width)) lines.push(row);
        const answer = item.answer;
        if (typeof answer !== "string") continue;
        const rows = wrapTextWithAnsi(sanitizeToolResultText(answer).trim(), answerWidth);
        const color = normalizeTone(item.answerTone);
        for (const [index, row] of rows.entries())
            lines.push((index === 0 ? answerLead : "    ") + theme.fg(color, row));
    }
    return lines;
}

function lineLimit(limit: unknown, fallback: number): number {
    return typeof limit === "number" && Number.isFinite(limit) && limit >= 0
        ? Math.floor(limit)
        : fallback;
}

export function renderBlocks(
    theme: Theme,
    blocks: readonly LuneToolBlock[],
    width: number,
    options?: { readonly defaultMaxLines?: number },
): RenderedBlocks {
    if (!Array.isArray(blocks)) return { lines: [], truncated: false };
    width = Math.max(1, width);
    const defaultMaxLines = lineLimit(options?.defaultMaxLines, config.expandedOutputMaxLines);
    const lines: string[] = [];
    let truncated = false;
    for (const block of blocks) {
        switch (block?.kind) {
            case "meta": {
                const items = block.items;
                if (!Array.isArray(items)) break;
                const parts: string[] = [];
                for (const item of items) {
                    const label = item?.label;
                    if (typeof label !== "string") continue;
                    const value = singleLine(item.value);
                    if (value)
                        parts.push(
                            `${theme.fg("muted", singleLine(label))} ${theme.fg(normalizeTone(item.tone), value)}`,
                        );
                }
                if (parts.length)
                    for (const row of wrapTextWithAnsi(
                        parts.join(theme.fg("dim", SEPARATOR)),
                        width,
                    ))
                        lines.push(row);
                break;
            }
            case "section": {
                const title = block.title;
                if (typeof title !== "string") break;
                if (lines.at(-1)) lines.push("");
                lines.push(sectionLabel(theme, singleLine(title), width));
                break;
            }
            case "fields":
                for (const row of fieldRows(theme, block.items, width)) lines.push(row);
                break;
            case "qa":
                for (const row of qaRows(theme, block.items, width)) lines.push(row);
                break;
            case "markdown":
            case "text": {
                const source = block.text;
                if (typeof source !== "string") break;
                const text = sanitizeToolResultText(source).trimEnd();
                if (!text) break;
                const rows =
                    block.kind === "markdown"
                        ? new Markdown(text, 0, 0, getMarkdownTheme()).render(width)
                        : wrapTextWithAnsi(text, width);
                const max = lineLimit(block.maxLines, defaultMaxLines);
                truncated ||= rows.length > max;
                const color = block.kind === "text" ? normalizeTone(block.tone) : undefined;
                for (const row of rows.slice(0, max))
                    lines.push(color ? theme.fg(color, row) : row);
                break;
            }
        }
    }
    // Fixed gutters and wide graphemes can exceed a narrow terminal even after wrapping.
    return { lines: lines.map((line) => truncateToWidth(line, width, "")), truncated };
}
