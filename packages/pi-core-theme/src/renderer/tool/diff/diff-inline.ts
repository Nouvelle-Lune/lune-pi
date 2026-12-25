import type {
    DiffEntry,
    DiffLineEntry,
    DiffLineKind,
    DiffOmissionEntry,
    DiffTextEntry,
} from "./diff-parse.ts";
import { normalizeCodeWhitespace } from "./diff-text.ts";

/** A part of a line, as positions in its text. */
export interface DiffSpan {
    start: number;
    end: number;
}

/** One row of the side-by-side view. A replaced line stands beside the line that replaces it. */
export interface SplitDiffRow {
    left?: DiffLineEntry;
    right?: DiffLineEntry;
    /** Stands for both sides, which are empty then. */
    across?: DiffOmissionEntry | DiffTextEntry;
}

const MAX_INLINE_DIFF_LINE_LENGTH = 700;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

interface InlineToken {
    value: string;
    start: number;
    end: number;
}

/**
 * Blanks and words as runs, and every other character on its own. Characters are graphemes: one
 * emoji can be several code points, and a color code between them would break it.
 */
function tokenizeInlineDiff(input: string): InlineToken[] {
    const tokens: InlineToken[] = [];
    let previousRun: "blank" | "word" | undefined;
    for (const { segment, index } of segmenter.segment(input)) {
        const run = /^\s/.test(segment) ? "blank" : /^\w+$/.test(segment) ? "word" : undefined;
        const last = tokens.at(-1);
        if (last && run && run === previousRun) {
            last.value += segment;
            last.end += segment.length;
        } else {
            tokens.push({ value: segment, start: index, end: index + segment.length });
        }
        previousRun = run;
    }
    return tokens;
}

/** The changed tokens as spans of the line, without the blanks around them. */
function changedSpans(line: string, tokens: InlineToken[], changed: Set<number>): DiffSpan[] {
    const spans: DiffSpan[] = [];
    for (let index = 0; index < tokens.length; index++) {
        if (!changed.has(index)) continue;
        let { start, end } = tokens[index]!;
        while (changed.has(index + 1)) end = tokens[++index]!.end;
        while (start < end && /\s/.test(line[start]!)) start++;
        while (end > start && /\s/.test(line[end - 1]!)) end--;
        if (end > start) spans.push({ start, end });
    }
    return spans;
}

function wholeLine(line: string): DiffSpan[] {
    return line.trim() ? [{ start: 0, end: line.length }] : [];
}

function computeInlineDiffSpans(
    left: string,
    right: string,
): {
    left: DiffSpan[];
    right: DiffSpan[];
} {
    if (left.length > MAX_INLINE_DIFF_LINE_LENGTH || right.length > MAX_INLINE_DIFF_LINE_LENGTH)
        return { left: [], right: [] };
    if (!left || !right) return { left: wholeLine(left), right: wholeLine(right) };
    const leftTokens = tokenizeInlineDiff(left);
    const rightTokens = tokenizeInlineDiff(right);
    // The longest common run of tokens stays unmarked.
    const table = Array.from(
        { length: leftTokens.length + 1 },
        () => new Uint16Array(rightTokens.length + 1),
    );
    for (let i = 1; i <= leftTokens.length; i++)
        for (let j = 1; j <= rightTokens.length; j++)
            table[i]![j] =
                leftTokens[i - 1]!.value === rightTokens[j - 1]!.value
                    ? table[i - 1]![j - 1]! + 1
                    : Math.max(table[i - 1]![j]!, table[i]![j - 1]!);
    const changedLeft = new Set<number>();
    const changedRight = new Set<number>();
    let i = leftTokens.length;
    let j = rightTokens.length;
    while (i > 0 || j > 0) {
        if (i > 0 && j > 0 && leftTokens[i - 1]!.value === rightTokens[j - 1]!.value) {
            i--;
            j--;
        } else if (j === 0 || (i > 0 && table[i - 1]![j]! >= table[i]![j - 1]!))
            changedLeft.add(--i);
        else changedRight.add(--j);
    }
    return {
        left: changedSpans(left, leftTokens, changedLeft),
        right: changedSpans(right, rightTokens, changedRight),
    };
}

/** The lines of one kind that follow each other from `start` on. */
function linesOfKind(
    entries: readonly DiffEntry[],
    start: number,
    kind: DiffLineKind,
): DiffLineEntry[] {
    const lines: DiffLineEntry[] = [];
    for (let index = start; index < entries.length; index++) {
        const entry = entries[index]!;
        if (entry.kind !== "line" || entry.lineKind !== kind) break;
        lines.push(entry);
    }
    return lines;
}

export function buildSplitRows(entries: readonly DiffEntry[]): SplitDiffRow[] {
    const rows: SplitDiffRow[] = [];
    for (let index = 0; index < entries.length; ) {
        const entry = entries[index]!;
        if (entry.kind === "line" && entry.lineKind === "remove") {
            const removed = linesOfKind(entries, index, "remove");
            const added = linesOfKind(entries, index + removed.length, "add");
            for (let pair = 0; pair < Math.max(removed.length, added.length); pair++)
                rows.push({ left: removed[pair], right: added[pair] });
            index += removed.length + added.length;
            continue;
        }
        if (entry.kind !== "line") rows.push({ across: entry });
        else rows.push(entry.lineKind === "add" ? { right: entry } : { left: entry, right: entry });
        index++;
    }
    return rows;
}

/** The parts that differ between each replaced line and the line beside it. */
export function buildInlineHighlightMap(
    rows: readonly SplitDiffRow[],
): Map<DiffLineEntry, DiffSpan[]> {
    const highlights = new Map<DiffLineEntry, DiffSpan[]>();
    for (const { left, right } of rows) {
        if (left?.lineKind !== "remove" || !right) continue;
        const spans = computeInlineDiffSpans(
            normalizeCodeWhitespace(left.content),
            normalizeCodeWhitespace(right.content),
        );
        highlights.set(left, spans.left);
        highlights.set(right, spans.right);
    }
    return highlights;
}
