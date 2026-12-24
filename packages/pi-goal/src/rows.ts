import { stripVTControlCharacters } from "node:util";

import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

/** Wraps words of the user or the agent, which can hold tabs and control sequences. */
export function wrapText(text: string, width: number): string[] {
    const plain = stripVTControlCharacters(text).replaceAll("\r", "").replaceAll("\t", "    ");
    return wrapTextWithAnsi(plain, width);
}

/** Breaks between the parts, never inside one that fits a row. */
export function wrapParts(parts: readonly string[], separator: string, width: number): string[] {
    const rows: string[] = [];
    for (const part of parts) {
        const longer = rows.length > 0 ? rows.at(-1) + separator + part : part;
        if (rows.length > 0 && visibleWidth(longer) <= width) rows[rows.length - 1] = longer;
        else rows.push(...wrapTextWithAnsi(part, width));
    }
    return rows;
}

export function cut(lines: readonly string[], rows: number): string[] {
    if (lines.length <= rows) return [...lines];
    return [...lines.slice(0, rows - 1), `${lines[rows - 1]!.trimEnd()}…`];
}

export function padTo(line: string, width: number): string {
    return truncateToWidth(line, width, "…", true);
}

export function spread(left: string, right: string, width: number): string {
    const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right));
    return left + " ".repeat(gap) + right;
}
