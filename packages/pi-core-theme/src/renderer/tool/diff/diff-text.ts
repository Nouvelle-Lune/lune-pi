import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export function splitWriteContentLines(content: string): string[] {
    if (!content) return [];
    const lines = content.split("\n");
    if (lines.at(-1) === "") lines.pop();
    return lines;
}

export function normalizeCodeWhitespace(text: string): string {
    return text.replace(/\t/g, "    ");
}

/** Exactly `width` columns: cut or filled with blanks. */
export function fitToWidth(text: string, width: number): string {
    const cut = truncateToWidth(text, width, "");
    return `${cut}${" ".repeat(width - visibleWidth(cut))}`;
}

/** The rows `text` takes in `width` columns; without word wrap, only the part that fits. */
export function wrapToWidth(text: string, width: number, wordWrap: boolean): string[] {
    const lines = wordWrap ? wrapTextWithAnsi(text, width) : [text];
    return lines.map((line) => fitToWidth(line, width));
}
