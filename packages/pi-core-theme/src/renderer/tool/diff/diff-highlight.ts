import { getLanguageFromPath, highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import { dropBackgrounds } from "./ansi-utils.ts";
import { resolveShikiTheme } from "./diff-palette.ts";
import type { DiffLineEntry } from "./diff-parse.ts";
import { normalizeCodeWhitespace } from "./diff-text.ts";
import { MAX_HL_CHARS, shikiHighlightCache } from "./shiki-highlight.ts";

/** The text of a line in its syntax colors. */
export type CodeLineHighlighter = (entry: DiffLineEntry) => string;

/**
 * Colors `entries` as one piece of code. Pi's highlighter serves until Shiki has its colors, which
 * `invalidate` announces; ask for the colors again on each drawing.
 */
export function createCodeHighlighter(
    path: string | undefined,
    theme: Theme,
    entries: readonly DiffLineEntry[],
    invalidate: () => void,
): () => CodeLineHighlighter {
    const plain = entries.map((entry) => normalizeCodeWhitespace(entry.content));
    const code = plain.join("\n");
    const lookup = (lines: readonly string[]): CodeLineHighlighter => {
        const byEntry = new Map(
            entries.map((entry, index) => [
                entry,
                lines[index] === undefined ? plain[index]! : dropBackgrounds(lines[index]),
            ]),
        );
        return (entry) => byEntry.get(entry)!;
    };
    const language = getLanguageFromPath(path ?? "");
    if (!language || code.length > MAX_HL_CHARS) {
        const colors = lookup(plain);
        return () => colors;
    }
    const fallback = highlightCode(code, language);
    const shikiTheme = resolveShikiTheme(theme);
    let colors = lookup(fallback);
    let settled = false;
    return () => {
        if (settled) return colors;
        const lines = shikiHighlightCache.get(code, language, shikiTheme, fallback, invalidate);
        if (lines) {
            colors = lookup(lines);
            settled = true;
        }
        return colors;
    };
}
