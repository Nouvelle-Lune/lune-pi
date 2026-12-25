import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text, type Component } from "@earendil-works/pi-tui";
import type { ToolDisplayConfig } from "../../../config/config.ts";
import { sanitizeToolResultText } from "../../../utils/tool-result-sanitize.ts";
import { createDiffComponent, type DiffRenderOptions } from "./diff-component.ts";
import { countChanges, parseDiff, type DiffCounts, type DiffEntry } from "./diff-parse.ts";

/** The diff of an edit result; another extension's edit tool may have none. */
function readDiff(details: unknown): DiffEntry[] | undefined {
    const { diff } = (details ?? {}) as { diff?: unknown };
    if (typeof diff !== "string") return undefined;
    const text = sanitizeToolResultText(diff);
    return text.trim() ? parseDiff(text) : undefined;
}

/** Undefined also for a diff in an unknown format, where a count of zero would be wrong. */
export function countEditDiffStats(details: unknown): DiffCounts | undefined {
    const entries = readDiff(details);
    return entries?.some((entry) => entry.kind === "line") ? countChanges(entries) : undefined;
}

export function renderEditDiffResult(
    details: unknown,
    options: DiffRenderOptions,
    config: ToolDisplayConfig,
    theme: Theme,
    output: string,
): Component {
    const entries = readDiff(details);
    if (!entries) {
        const text = sanitizeToolResultText(output);
        return text.trim()
            ? new Text(theme.fg("toolOutput", text), 0, 0)
            : new Text(theme.fg("muted", "edit completed (no diff payload)"), 0, 0);
    }
    // Pi also marks unchanged lines after the last change, where the end of the diff says enough.
    const drawn = entries.at(-1)?.kind === "omission" ? entries.slice(0, -1) : entries;
    return createDiffComponent(
        {
            entries: () => drawn,
            hasOldSide: true,
            collapsedLines: config.editDiffCollapsedLines,
        },
        options,
        config,
        theme,
    );
}
