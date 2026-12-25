export type DiffLineKind = "add" | "remove" | "context";

export interface DiffLineEntry {
    kind: "line";
    lineKind: DiffLineKind;
    /** Its number in the old file; an added line has none. */
    oldLineNumber: number | undefined;
    /** Its number in the new file; a removed line has none. */
    newLineNumber: number | undefined;
    content: string;
}

/** The place of unchanged lines that the diff leaves out. */
export interface DiffOmissionEntry {
    kind: "omission";
}

/** A line in no known format, such as one from another extension's edit tool. */
export interface DiffTextEntry {
    kind: "text";
    text: string;
}

export type DiffEntry = DiffLineEntry | DiffOmissionEntry | DiffTextEntry;

export interface DiffCounts {
    added: number;
    removed: number;
}

// Pi's edit tool writes `+12 text`, `-12 text` and ` 12 text`, and `...` for what it leaves out.
const LINE_PATTERN = /^([+\- ])\s*(\d+)\s(.*)$/s;
const OMISSION_PATTERN = /^ {3,}\.\.\.$/;
const MIN_LINE_NUMBER_WIDTH = 2;

export function diffLine(
    lineKind: DiffLineKind,
    oldLineNumber: number | undefined,
    newLineNumber: number | undefined,
    content: string,
): DiffLineEntry {
    return { kind: "line", lineKind, oldLineNumber, newLineNumber, content };
}

/** Reads the diff of Pi's edit tool. Added lines carry their new number, all others the old one. */
export function parseDiff(diff: string): DiffEntry[] {
    let shift = 0;
    return diff.split("\n").map((text): DiffEntry => {
        const [, sign, digits, content] = LINE_PATTERN.exec(text) ?? [];
        if (content === undefined)
            return OMISSION_PATTERN.test(text) ? { kind: "omission" } : { kind: "text", text };
        const number = Number(digits);
        if (sign === "+") {
            shift++;
            return diffLine("add", undefined, number, content);
        }
        if (sign === "-") {
            shift--;
            return diffLine("remove", number, undefined, content);
        }
        return diffLine("context", number, number + shift, content);
    });
}

export function countChanges(entries: readonly DiffEntry[]): DiffCounts {
    const count = (kind: DiffLineKind) =>
        entries.filter((entry) => entry.kind === "line" && entry.lineKind === kind).length;
    return { added: count("add"), removed: count("remove") };
}

export function getLineNumberWidth(entries: readonly DiffEntry[]): number {
    let largest = 0;
    for (const entry of entries)
        if (entry.kind === "line")
            largest = Math.max(largest, entry.oldLineNumber ?? 0, entry.newLineNumber ?? 0);
    return Math.max(MIN_LINE_NUMBER_WIDTH, `${largest}`.length);
}
