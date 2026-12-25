import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { ToolDisplayConfig } from "../../../config/config.ts";
import { sanitizeToolResultText } from "../../../utils/tool-result-sanitize.ts";
import { createDiffComponent, type DiffRenderOptions } from "./diff-component.ts";
import {
    countChanges,
    diffLine,
    type DiffCounts,
    type DiffEntry,
    type DiffLineKind,
} from "./diff-parse.ts";
import { splitWriteContentLines } from "./diff-text.ts";
import type { WriteExecutionMeta } from "./write-execution.ts";

interface WriteDiffOperation {
    kind: DiffLineKind;
    content: string;
}

const MAX_WRITE_DIFF_MATRIX_CELLS = 200_000;
/** How many unchanged lines stand before and after a change. */
const CONTEXT_LINES = 3;

function contentLines(content: string): string[] {
    return splitWriteContentLines(sanitizeToolResultText(content));
}

function commonRange(oldLines: string[], newLines: string[]) {
    let start = 0;
    while (
        start < oldLines.length &&
        start < newLines.length &&
        oldLines[start] === newLines[start]
    )
        start++;
    let end = 0;
    while (
        end < oldLines.length - start &&
        end < newLines.length - start &&
        oldLines[oldLines.length - end - 1] === newLines[newLines.length - end - 1]
    )
        end++;
    return { start, end };
}

function operations(kind: DiffLineKind, lines: string[]): WriteDiffOperation[] {
    return lines.map((content) => ({ kind, content }));
}

function replaceLines(old: string[], next: string[]): WriteDiffOperation[] {
    // A block replacement is a valid diff when a minimal LCS would monopolize the terminal thread.
    if (old.length * next.length > MAX_WRITE_DIFF_MATRIX_CELLS)
        return [...operations("remove", old), ...operations("add", next)];
    const table = Array.from({ length: old.length + 1 }, () => new Uint32Array(next.length + 1));
    for (let i = 1; i <= old.length; i++)
        for (let j = 1; j <= next.length; j++)
            table[i]![j] =
                old[i - 1] === next[j - 1]
                    ? table[i - 1]![j - 1]! + 1
                    : Math.max(table[i - 1]![j]!, table[i]![j - 1]!);
    const changes: WriteDiffOperation[] = [];
    let i = old.length;
    let j = next.length;
    while (i > 0 || j > 0) {
        if (i > 0 && j > 0 && old[i - 1] === next[j - 1]) {
            changes.push({ kind: "context", content: old[--i]! });
            j--;
        } else if (j > 0 && (i === 0 || table[i]![j - 1]! >= table[i - 1]![j]!))
            changes.push({ kind: "add", content: next[--j]! });
        else changes.push({ kind: "remove", content: old[--i]! });
    }
    return changes.reverse();
}

/** What turns the previous content into the new one, line by line. A new file only has additions. */
function writeOperations(content: string, previousContent = ""): WriteDiffOperation[] {
    const old = contentLines(previousContent);
    const next = contentLines(content);
    const { start, end } = commonRange(old, next);
    return [
        ...operations("context", old.slice(0, start)),
        ...replaceLines(old.slice(start, old.length - end), next.slice(start, next.length - end)),
        ...operations("context", old.slice(old.length - end)),
    ];
}

/** The full-output browser reuses the same bounded diff algorithm without highlighting or preview limits. */
export function writeDiffText(content: string, previousContent: string | undefined): string {
    const signs = { add: "+", remove: "-", context: " " };
    return writeOperations(content, previousContent)
        .map((operation) => `${signs[operation.kind]}${operation.content}`)
        .join("\n");
}

/** Numbers the lines, and leaves out the unchanged ones that are not next to a change. */
function writeEntries(content: string, previousContent: string | undefined): DiffEntry[] {
    const changes = writeOperations(content, previousContent);
    const parts: DiffEntry[][] = [];
    let oldLine = 0;
    let newLine = 0;
    for (let index = 0; index < changes.length; ) {
        const { kind } = changes[index]!;
        let end = index + 1;
        while (changes[end]?.kind === kind) end++;
        const lines = changes
            .slice(index, end)
            .map((operation) =>
                diffLine(
                    kind,
                    kind === "add" ? undefined : ++oldLine,
                    kind === "remove" ? undefined : ++newLine,
                    operation.content,
                ),
            );
        const leading = index > 0 ? CONTEXT_LINES : 0;
        const trailing = end < changes.length ? CONTEXT_LINES : 0;
        if (kind === "context" && lines.length > leading + trailing)
            parts.push(
                lines.slice(0, leading),
                [{ kind: "omission" }],
                lines.slice(lines.length - trailing),
            );
        else parts.push(lines);
        index = end;
    }
    return parts.flat();
}

export function countWrittenLines(content: string): number {
    return contentLines(content).length;
}

/** What a write changed; undefined when the previous file could not be read for a comparison. */
export function countWriteDiffStats(
    content: string,
    metadata: WriteExecutionMeta,
): DiffCounts | undefined {
    return metadata.diffUnavailableReason
        ? undefined
        : countChanges(writeEntries(content, metadata.previousContent));
}

export function renderWriteDiffResult(
    content: string,
    { previousContent, fileExistedBeforeWrite }: WriteExecutionMeta,
    options: DiffRenderOptions,
    config: ToolDisplayConfig,
    theme: Theme,
    /** Whether the diff says itself if the file is new; a card may have said so already. */
    titled: boolean,
): Component {
    return createDiffComponent(
        {
            entries: () => writeEntries(content, previousContent),
            hasOldSide: fileExistedBeforeWrite,
            collapsedLines: config.writeDiffCollapsedLines,
            title: !titled ? undefined : fileExistedBeforeWrite ? "overwritten" : "created",
        },
        options,
        config,
        theme,
    );
}
