import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { ToolDisplayConfig } from "../../../config/config.ts";
import { fullResultText, resultText } from "../output.ts";
import type { HiddenLinesHint } from "./diff-component.ts";
import { countEditDiffStats, renderEditDiffResult } from "./diff-edit-render.ts";
import type { DiffCounts } from "./diff-parse.ts";
import { countWriteDiffStats, renderWriteDiffResult, writeDiffText } from "./diff-write-render.ts";
import type { WriteExecutionMetadataStore, WriteExecutionMeta } from "./write-execution.ts";

export { countWrittenLines } from "./diff-write-render.ts";
export { WriteExecutionMetadataStore } from "./write-execution.ts";

// Every collapsed row re-asks whenever its cache misses, and a write diff is a full line LCS.
// Streaming may mutate a reused details object, so entries are checked against the diff inputs.
const statsByDetails = new WeakMap<object, { inputs: unknown[]; stats: DiffCounts | undefined }>();
function cachedStats(
    details: object,
    inputs: unknown[],
    count: () => DiffCounts | undefined,
): DiffCounts | undefined {
    const cached = statsByDetails.get(details);
    if (
        cached?.inputs.length === inputs.length &&
        cached.inputs.every((value, index) => value === inputs[index])
    )
        return cached.stats;
    const stats = count();
    statsByDetails.set(details, { inputs, stats });
    return stats;
}

function writeMetadataOf(details: unknown): WriteExecutionMeta | undefined {
    return (details as { luneThemeWrite?: WriteExecutionMeta } | undefined)?.luneThemeWrite;
}

/** What an edit or write changed: line counts, and whether the write created its file. */
export function richDiffStats(
    name: string,
    args: Record<string, unknown>,
    details: unknown,
): (DiffCounts & { created: boolean }) | undefined {
    if (!details || typeof details !== "object") return undefined;
    const metadata = writeMetadataOf(details);
    const { content } = args;
    const stats =
        name === "edit"
            ? cachedStats(details, [name, (details as { diff?: unknown }).diff], () =>
                  countEditDiffStats(details),
              )
            : name === "write" && metadata && typeof content === "string"
              ? cachedStats(
                    details,
                    [name, content, metadata.previousContent, metadata.fileExistedBeforeWrite],
                    () => countWriteDiffStats(content, metadata),
                )
              : undefined;
    return stats && { ...stats, created: !!metadata && !metadata.fileExistedBeforeWrite };
}

export function richDiffSummary(
    theme: Theme,
    name: string,
    args: Record<string, unknown>,
    details: unknown,
): string {
    const stats = richDiffStats(name, args, details);
    if (!stats) return "";
    const counts = `${theme.fg("toolDiffAdded", `+${stats.added}`)} ${theme.fg("toolDiffRemoved", `-${stats.removed}`)}`;
    return stats.created ? `${theme.fg("dim", "new file ·")} ${counts}` : counts;
}

type ToolResult = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
type ResultContext = Pick<
    Parameters<NonNullable<ToolRenderers["renderCall"]>>[2],
    "toolCallId" | "expanded" | "isError" | "invalidate"
> & { args: Record<string, unknown> };
/** The body of an edit or write card. */
export type DiffBody = Component & {
    /** The row that counts what the last drawing left out, if it did. */
    readonly hint?: HiddenLinesHint | undefined;
};

interface ResultOptions {
    expanded: boolean;
    isPartial?: boolean;
    isError?: boolean;
    showHeader?: boolean;
}

export function fullToolOutput(
    name: string,
    args: Record<string, unknown>,
    result: ToolResult,
    store: WriteExecutionMetadataStore,
    id: string,
): string | Promise<string> {
    const text = resultText(result);
    if (name === "edit") {
        const details = result.details as { diff?: string } | undefined;
        return details?.diff ? `${text}\n\n${details.diff}` : text;
    }
    if (name !== "write" || typeof args.content !== "string") return fullResultText(result);
    const metadata = writeMetadataOf(result.details) ?? store.get(id);
    if (!metadata || metadata.diffUnavailableReason) return text;
    return `${text}\n\n${writeDiffText(args.content, metadata.previousContent)}`;
}

/** Undefined when there is no diff to show: the card then has its plain output. */
export function renderRichToolResult(
    toolName: string,
    result: ToolResult,
    options: ResultOptions,
    theme: Theme,
    context: ResultContext,
    writeMetadata: WriteExecutionMetadataStore,
    display: ToolDisplayConfig,
): DiffBody | undefined {
    if (options.isPartial || options.isError || context.isError) return undefined;
    const path = context.args.file_path ?? context.args.path;
    const shared = {
        expanded: options.expanded,
        filePath: typeof path === "string" ? path : undefined,
        invalidate: context.invalidate,
    };
    if (toolName === "edit")
        return renderEditDiffResult(result.details, shared, display, theme, resultText(result));
    if (toolName !== "write") return undefined;
    const metadata = writeMetadataOf(result.details) ?? writeMetadata.get(context.toolCallId);
    const { content } = context.args;
    // External writers and older transcripts have no trustworthy preimage.
    if (!metadata || typeof content !== "string") return undefined;
    if (metadata.diffUnavailableReason)
        return {
            render: (width) => [
                truncateToWidth(
                    theme.fg("warning", `diff unavailable: ${metadata.diffUnavailableReason}`),
                    Math.max(0, width),
                    "",
                ),
            ],
            invalidate() {},
        };
    return renderWriteDiffResult(
        content,
        metadata,
        shared,
        display,
        theme,
        options.showHeader !== false,
    );
}
