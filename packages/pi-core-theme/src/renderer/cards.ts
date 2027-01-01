import { highlightCode, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import {
    truncateToWidth,
    visibleWidth,
    wrapTextWithAnsi,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { config, configRevision, getToolDisplayConfig } from "../config/config.ts";
import type {
    LuneToolExpandedPresentation,
    LuneToolHeadingPresentation,
    LuneToolPresenterContext,
} from "@lune_99/pi-lune-extensions-core/theme";
import { Disclosure, leadRoom, openHint } from "../ui/disclosure.ts";
import { CallList } from "../ui/call-list.ts";
import type { HoverState } from "../ui/hover.ts";
import type { OutputContent } from "../ui/output-panel.ts";
import { fullOutputPath, fullResultText, resultText, outputPreview } from "./tool/output.ts";
import {
    countWrittenLines,
    fullToolOutput,
    renderRichToolResult,
    richDiffStats,
    richDiffSummary,
    type DiffBody,
    type WriteExecutionMetadataStore,
} from "./tool/diff/index.ts";
import { toolHref, toolSummary, singleLine } from "./tool/summary.ts";
import { presentToolHeading, renderToolLine, safePresenterCall } from "./tool/presentation.ts";
import { presenterOf } from "./tool/presenters.ts";
import { renderBlocks } from "./blocks.ts";
import {
    animationFrame,
    callStatus,
    nestedArgs,
    nestedCalls,
    nestedHref,
    nestedSummary,
    type CallStatus,
    type NestedCall,
    type ToolActivity,
} from "./tool/activity.ts";
import { sanitizeToolResultText } from "../utils/tool-result-sanitize.ts";
import {
    branch,
    hoverText,
    OPEN_MARK,
    paintRow,
    RESULT_MARK,
    SHOW_LESS,
    SHOW_MORE,
    sectionLabel,
    surface,
    toolStage,
    uniformStage,
} from "../ui/style.ts";
import {
    changeCounts,
    changeError,
    changeFiles,
    changeIn,
    changeTitle,
    changeUnderWay,
    fileEditVerb,
    isFileEdit,
    narrative,
    phrase,
    writeCount,
} from "./narrative.ts";
import { SPINE_GUTTER, spineRail, spineStart } from "./spine.ts";
import { wakeLine } from "./spine-line.ts";

export const NATIVE_RENDERERS = Symbol.for("pi.lune.core.theme.native-renderers");
export type LuneRenderers = ToolRenderers & { [NATIVE_RENDERERS]: ToolRenderers | undefined };
type ToolResult = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
type NativeContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];
type RenderContext = Omit<NativeContext, "state" | "args"> & {
    state: Record<string, unknown>;
    args: Record<string, unknown>;
    durationMs?: number;
};
export interface ToolCardControls {
    activity: ToolActivity;
    toggleTool(id: string, expanded: boolean): void;
    openOutput(title: string, content: OutputContent): void;
    isGrouped(id: string): boolean;
    isTurnStart?(id: string): boolean;
    /** Whether a narrative change goes on from the card before it, under that card's heading. */
    continuesEdit?(id: string): boolean;
    /** How many files the run of narrative changes this card belongs to names. */
    changeFiles?(id: string): number;
    /** Whether a click closed this change, which then stays closed though diffs open by themselves. */
    closedByHand?(id: string): boolean;
}
export type CardState = {
    startedAt?: number;
    finishedAt?: number;
    result?: ToolResult;
    source?: string;
    output?: string;
    outputLines?: number;
    revision: number;
    /** Whether the card shows something under way, which it draws anew as time passes. */
    moves?: boolean;
    /** The transcript row that shows the card, once it rests. */
    row?: Component;
};
function state(context: RenderContext): CardState {
    const current = (context.state.luneCard ??= { revision: 0 }) as CardState;
    if (context.executionStarted && current.startedAt === undefined) current.startedAt = Date.now();
    if (!context.isPartial && current.startedAt !== undefined && current.finishedAt === undefined)
        current.finishedAt = Date.now();
    return current;
}
function durationMs(context: RenderContext): number | undefined {
    const current = state(context);
    return (
        context.durationMs ??
        (current.startedAt === undefined
            ? undefined
            : (current.finishedAt ?? Date.now()) - current.startedAt)
    );
}
export function framedRow(theme: Theme, content: string, width: number, hovered = false): string {
    if (width < 4) return truncateToWidth(content, width, "");
    const inner = width - 3;
    const body = truncateToWidth(content, inner, "…");
    const line = `${theme.fg(hovered ? "text" : "border", "│")} ${body}${" ".repeat(Math.max(0, inner - visibleWidth(body)))} `;
    // Hover lifts the row one elevation step, to the active surface, instead of a blue wash.
    const background = hovered ? surface(theme, "surfaceActive") : config.expandedCardBackground;
    return paintRow(theme, line, background);
}
function spineFramedRow(
    theme: Theme,
    content: string,
    width: number,
    lead: string = spineRail(theme),
    hovered = false,
): string {
    const boxWidth = Math.max(1, width - SPINE_GUTTER);
    return truncateToWidth(`${lead}${framedRow(theme, content, boxWidth, hovered)}`, width, "");
}
// Nested previews start under the call name, past the tree branch and status mark.
const NESTED_INDENT = "    ";
export const HIDDEN_OUTPUT = "[+] more output · open full output";
const HIDDEN_DIFF = "[+] more diff · open full diff";
// A narrative change hangs its summary under the heading; its diff lines up with the summary.
export const RESULT_LEAD = `  ${RESULT_MARK}  `;
export const RESULT_INDENT = " ".repeat(visibleWidth(RESULT_LEAD));
/** Hangs a narrative change's result beside the rail, under the verb of its heading. */
export const CHANGE_LEAD = `${RESULT_MARK}  `;
const CHANGE_INDENT = " ".repeat(visibleWidth(CHANGE_LEAD));
const sameKeys = (left: readonly unknown[] | undefined, right: readonly unknown[]) =>
    left?.length === right.length && left.every((value, index) => value === right[index]);
const MAX_CARD_TEXT_CHARACTERS = 64_000;
// Wrapping hidden megabytes before applying a line limit blocks the interactive thread.
const previewCharacters = (width: number, lines: number) =>
    Math.min(MAX_CARD_TEXT_CHARACTERS, Math.max(1024, Math.max(1, width) * lines * 4));
function diffInputs(args: Record<string, unknown>, details: unknown): unknown[] {
    const payload =
        details && typeof details === "object"
            ? (details as {
                  diff?: string;
                  luneThemeWrite?: {
                      previousContent?: string;
                      fileExistedBeforeWrite?: boolean;
                      diffUnavailableReason?: string;
                  };
              })
            : undefined;
    return [
        args.path,
        args.file_path,
        args.content,
        payload?.diff,
        payload?.luneThemeWrite?.previousContent,
        payload?.luneThemeWrite?.fileExistedBeforeWrite,
        payload?.luneThemeWrite?.diffUnavailableReason,
    ];
}

/** Arguments read as an aligned key/value list; structured values stay compact JSON. */
function argumentRows(
    theme: Theme,
    args: Record<string, unknown>,
    width: number,
    budget: number,
): string[] {
    const entries = Object.entries(args).filter(([, value]) => value !== undefined);
    if (!entries.length) return [];
    const keyWidth = Math.min(12, Math.max(...entries.map(([name]) => visibleWidth(name))));
    const valueWidth = Math.max(1, width - keyWidth - 2);
    const rows: string[] = [];
    for (const [name, value] of entries) {
        const raw = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
        const wrapped = wrapTextWithAnsi(sanitizeToolResultText(raw, budget), valueWidth);
        const label = truncateToWidth(name, keyWidth, "…");
        wrapped.forEach((line, index) =>
            rows.push(
                `${index ? " ".repeat(keyWidth) : theme.fg("muted", label + " ".repeat(keyWidth - visibleWidth(label)))}  ${theme.fg("text", line)}`,
            ),
        );
    }
    return rows;
}

/** Native tool headings, argument previews and result bodies share state across Pi's separate call/result slots. */
class ToolCard implements Component {
    private readonly slot: "call" | "result";
    private readonly name: string;
    private readonly metadata: WriteExecutionMetadataStore;
    private readonly hover: HoverState;
    private readonly controls: () => ToolCardControls | undefined;
    private theme: Theme;
    private context: RenderContext;
    private result?: ToolResult;
    private readonly disclosure = new Disclosure();
    private readonly callList = new CallList();
    private readonly hiddenActions = new Map<string, { title: string; content: OutputContent }>();
    private readonly hiddenRows = new Map<number, { title: string; content: OutputContent }>();
    private get composite() {
        return (
            this.name === "codemode" ||
            Array.isArray(this.context.args.tool_uses) ||
            this.calls().length > 0
        );
    }
    private body: DiffBody | undefined;
    private bodyKey: unknown[] | undefined;
    private rendered: { key: unknown[]; lines: string[]; frame?: number } | undefined;
    private callsCache: { key: unknown[]; calls: NestedCall[] } | undefined;
    private readonly nestedDiffs = new Map<string, { key: unknown[]; body?: DiffBody }>();
    private inputCache: { key: unknown[]; lines: string[] } | undefined;
    private get hovered() {
        return this.hover.has(this);
    }
    private get grouped() {
        return this.controls()?.isGrouped(this.context.toolCallId) ?? false;
    }

    constructor(
        slot: "call" | "result",
        name: string,
        metadata: WriteExecutionMetadataStore,
        hover: HoverState,
        controls: () => ToolCardControls | undefined,
        theme: Theme,
        context: RenderContext,
    ) {
        this.slot = slot;
        this.name = name;
        this.metadata = metadata;
        this.hover = hover;
        this.controls = controls;
        this.theme = theme;
        this.context = context;
    }
    update(theme: Theme, context: RenderContext, result?: ToolResult) {
        this.theme = theme;
        this.context = context;
        this.result = result;
        this.rendered = undefined;
        this.callsCache = undefined;
        this.inputCache = undefined;
        const current = state(context);
        this.changed(current);
        if (!result) return;
        current.result = result;
        const text = resultText(result);
        if (current.source === text) return;
        current.source = text;
        const output =
            this.name === "codemode"
                ? text.replace(
                      /^Script (?:completed|failed)\r?\nWall time [\d.]+ seconds\r?\nOutput:\r?\n/,
                      "",
                  )
                : text;
        current.output = sanitizeToolResultText(output);
        current.outputLines = current.output.trim()
            ? current.output.trimEnd().split("\n").length
            : 0;
    }
    invalidate() {
        this.rendered = undefined;
        this.inputCache = undefined;
        this.body?.invalidate();
        for (const diff of this.nestedDiffs.values()) diff.body?.invalidate();
        this.changed(state(this.context));
    }
    private changed(current: CardState) {
        current.revision++;
        if (current.row) wakeLine(current.row);
    }
    private calls() {
        const context = this.context;
        const activity = this.controls()?.activity;
        const details = state(context).result?.details;
        const key = [
            context.args,
            details,
            activity?.version(context.toolCallId),
            context.isPartial,
            context.isError,
        ];
        if (sameKeys(this.callsCache?.key, key)) return this.callsCache!.calls;
        const calls = nestedCalls(
            context.args,
            details,
            activity?.children(context.toolCallId) ?? [],
            context.isPartial,
            context.isError,
        );
        this.callsCache = { key, calls };
        return calls;
    }
    /** The parent call tree owns nested status rows; codemode intentionally keeps file changes as summaries. */
    private callRows(width: number, open: boolean, offset = 0): string[] {
        const calls = this.calls();
        const live = this.controls()?.activity.children(this.context.toolCallId) ?? [];
        const current = live.findLast((call) => call.status === "running") ?? live.at(-1);
        const focus = Array.isArray(this.context.args.tool_uses)
            ? current
                ? calls.findIndex((call) => call.id === current.id)
                : -1
            : calls.length - 1;
        const start = this.callList.previewStart(calls.length, open, this.context.isPartial, focus);
        const shown = calls.slice(start, start + this.callList.previewCount(calls.length, open));
        const lines: string[] = [];
        for (const [index, call] of shown.entries()) {
            lines.push(
                truncateToWidth(
                    renderToolLine(
                        this.theme,
                        width,
                        {
                            name: call.name,
                            summary: nestedSummary(call, this.context.cwd),
                            href: nestedHref(call, this.context.cwd),
                            status: call.status,
                            durationMs: call.durationMs,
                            detail: this.callDetail(call, open),
                        },
                        `${branch(this.theme, index === shown.length - 1)} `,
                    ),
                    width,
                    "…",
                ),
            );
            const name = call.rendererName ?? call.name;
            if (open && call.result && name !== "edit" && name !== "write") {
                const preview = outputPreview(
                    resultText(call.result),
                    Math.max(1, width - NESTED_INDENT.length),
                    config.previewLines,
                    call.status === "running",
                );
                lines.push(
                    ...preview.lines.map(
                        (row) =>
                            `${NESTED_INDENT}${this.theme.fg(call.status === "failed" ? "error" : "text", row)}`,
                    ),
                );
                if (preview.hidden || fullOutputPath(call.result))
                    lines.push(
                        NESTED_INDENT +
                            this.hiddenLine(
                                `output:${call.id ?? start + index}`,
                                Math.max(1, width - NESTED_INDENT.length),
                                offset + lines.length,
                                HIDDEN_OUTPUT,
                                () => fullResultText(call.result!),
                            ),
                    );
            }
            // Codemode is a call ledger; file diffs belong to standalone file-tool cards.
            if (
                this.name === "codemode" ||
                !open ||
                !call.result ||
                !call.args ||
                typeof call.args !== "object"
            )
                continue;
            const id = call.id ?? `${start + index}:${call.name}`;
            const key = [
                call.args,
                call.result.content,
                call.result.details,
                ...diffInputs(call.args as Record<string, unknown>, call.result.details),
                call.status,
                open,
                this.theme.colors,
                configRevision(),
            ];
            let diff = this.nestedDiffs.get(id);
            if (!sameKeys(diff?.key, key)) {
                const body = renderRichToolResult(
                    call.rendererName ?? call.name,
                    call.result,
                    {
                        expanded: open,
                        isPartial: call.status === "running",
                        isError: call.status === "failed" || call.status === "cancelled",
                    },
                    this.theme,
                    {
                        ...this.context,
                        toolCallId: id,
                        args: call.args as Record<string, unknown>,
                        expanded: open,
                        isError: call.status === "failed",
                    },
                    this.metadata,
                    getToolDisplayConfig(),
                );
                diff = { key, body };
                this.nestedDiffs.set(id, diff);
            }
            if (diff?.body) {
                const body = [...diff.body.render(Math.max(1, width - NESTED_INDENT.length))];
                const { hint } = diff.body;
                if (hint)
                    body[hint.row] = this.hiddenLine(
                        `diff:${id}`,
                        Math.max(1, width - NESTED_INDENT.length),
                        offset + lines.length + hint.row,
                        HIDDEN_DIFF,
                        () =>
                            fullToolOutput(
                                call.rendererName ?? call.name,
                                call.args as Record<string, unknown>,
                                call.result!,
                                this.metadata,
                                id,
                            ),
                    );
                lines.push(
                    ...body.map((row) => truncateToWidth(`${NESTED_INDENT}${row}`, width, "")),
                );
            }
        }
        return lines;
    }
    private input(width: number, grouped = false): string[] {
        const key = [width, grouped, this.context.args, this.theme.colors, configRevision()];
        if (sameKeys(this.inputCache?.key, key)) return this.inputCache!.lines;
        const script =
            this.name === "codemode" && typeof this.context.args.code === "string"
                ? this.context.args.code
                : undefined;
        const inner = grouped ? Math.max(1, width) : Math.max(1, width - SPINE_GUTTER - 3);
        const budget = previewCharacters(width, config.expandedInputMaxLines);
        const lines =
            script === undefined
                ? argumentRows(this.theme, this.context.args, inner, budget)
                : wrapTextWithAnsi(
                      highlightCode(sanitizeToolResultText(script, budget), "javascript").join(
                          "\n",
                      ),
                      inner,
                  );
        if (!lines.length) {
            this.inputCache = { key, lines: [] };
            return [];
        }
        const rows = [
            sectionLabel(this.theme, script === undefined ? "input" : "script", inner),
            ...lines.slice(0, config.expandedInputMaxLines),
        ];
        if (
            lines.length > config.expandedInputMaxLines ||
            (script !== undefined && script.length > budget)
        )
            rows.push(this.theme.fg("dim", "… more input"));
        this.inputCache = {
            key,
            lines: grouped
                ? rows.map((line) => truncateToWidth(line, inner, "…"))
                : rows.map((line) => spineFramedRow(this.theme, line, width)),
        };
        return this.inputCache.lines;
    }
    render(width: number): string[] {
        const theme = this.theme;
        const context = this.context;
        const current = state(context);
        const open = this.open;
        const grouped = this.grouped;
        const turnStart = !grouped && (this.controls()?.isTurnStart?.(context.toolCallId) ?? false);
        const narrated = this.narratedChange(grouped);
        const follows = narrated && (this.controls()?.continuesEdit?.(context.toolCallId) ?? false);
        const files = narrated ? (this.controls()?.changeFiles?.(context.toolCallId) ?? 0) : 0;
        const presenter = presenterOf(this.name);
        // Nested presenters can change without a new tool result.
        const nestedPresenters =
            this.slot === "call"
                ? this.calls().map(({ rendererName, name }) => presenterOf(rendererName ?? name))
                : [];
        const key = [
            width,
            theme.colors,
            configRevision(),
            open,
            grouped,
            turnStart,
            follows,
            files,
            this.hovered,
            [...this.hiddenActions.values()].find((target) => this.hover.has(target)),
            current.revision,
            !!current.result,
            this.controls()?.activity.version(context.toolCallId),
            presenter,
            ...nestedPresenters,
        ];
        const cached = this.rendered;
        if (
            cached &&
            sameKeys(cached.key, key) &&
            (cached.frame === undefined || cached.frame === animationFrame())
        )
            return cached.lines;

        const presenterContext: LuneToolPresenterContext = {
            toolName: this.name,
            toolCallId: context.toolCallId,
            args: context.args,
            cwd: context.cwd,
            isPartial: context.isPartial,
            isError: context.isError,
            result: current.result ?? this.result,
        };
        const heading =
            this.slot === "call"
                ? presentToolHeading(theme, presenter, presenterContext)
                : undefined;
        const status = heading?.status ?? callStatus(context.isPartial, context.isError);
        const expanded =
            open && presenter
                ? safePresenterCall(() => {
                      const presentation = presenter.presentExpanded?.(presenterContext);
                      if (Array.isArray(presentation?.blocks) && presentation.blocks.length)
                          return presentation;
                      return undefined;
                  })
                : undefined;
        this.disclosure.reset();
        this.callList.reset();
        this.hiddenRows.clear();
        const frame = status === "running" || context.isPartial ? animationFrame() : undefined;
        if (this.slot === "call") current.moves = frame !== undefined;
        const lines = this.renderLines(width, open, grouped, turnStart, follows, files, {
            status,
            heading,
            expanded,
        });
        this.rendered = { key, lines, frame };
        return lines;
    }
    /** Groups own disclosure; standalone slots render their input, compact output or expanded rich diff. */
    private renderLines(
        width: number,
        open: boolean,
        grouped: boolean,
        turnStart: boolean,
        follows: boolean,
        files: number,
        presentation: {
            status: CallStatus;
            heading?: LuneToolHeadingPresentation;
            expanded?: LuneToolExpandedPresentation;
        },
    ): string[] {
        const theme = this.theme;
        const context = this.context;
        // Reserve column `width - 1` on collapsed rows so Pi's fullscreen scrollbar never clips text.
        const safeWidth = Math.max(1, width - 1);
        const inner = grouped
            ? Math.max(1, width)
            : open
              ? Math.max(1, width - SPINE_GUTTER - 3)
              : Math.max(1, safeWidth - SPINE_GUTTER - 2);
        const rail = spineRail(theme);
        const frameLines = (lines: string[]) =>
            grouped
                ? lines.map((line) => truncateToWidth(line, inner, "…"))
                : lines.map((line) => spineFramedRow(theme, line, width));
        const expanded = presentation.expanded;
        const current = state(context);
        if (this.slot === "call") {
            // A change that goes on from the card before it shows only while it runs.
            if (follows)
                return current.result && !context.isPartial
                    ? []
                    : [
                          this.followRow(
                              width,
                              open,
                              changeUnderWay(
                                  theme,
                                  this.name,
                                  files > 1 ? this.changePath() : undefined,
                              ),
                          ),
                      ];
            const lines = [
                this.heading(
                    width,
                    open,
                    grouped,
                    presentation.status,
                    turnStart,
                    presentation.heading,
                    files,
                ),
            ];
            // A heading that names several files leaves each change its own row, this one's too.
            if (files > 1 && (!current.result || context.isPartial))
                lines.push(
                    this.followRow(
                        width,
                        open,
                        changeUnderWay(theme, this.name, this.changePath()),
                        lines.length,
                    ),
                );
            // A narrative change shows its diff under the result; its input would repeat it.
            if (this.narratedChange(grouped)) return lines;
            if (open) {
                if (!expanded) lines.push(...this.input(width, grouped));
                // Pi mounts both slots as soon as any result arrives, including a partial result.
                else if (!current.result) {
                    const body = safePresenterCall(() =>
                        renderBlocks(theme, expanded.blocks, inner),
                    );
                    for (const line of body ? frameLines(body.lines) : this.input(width, grouped))
                        lines.push(line);
                }
            }
            if (!current.result) {
                lines.push(
                    ...this.callRows(inner, open, lines.length).map((row) =>
                        open
                            ? grouped
                                ? truncateToWidth(row, inner, "…")
                                : spineFramedRow(theme, row, width)
                            : truncateToWidth(`${rail}  ${row}`, safeWidth, ""),
                    ),
                );
                if (!grouped) this.addControls(lines, safeWidth, open);
            }
            return lines;
        }
        if (!this.result) return [];
        if (open && expanded) {
            const result = this.result;
            const body = safePresenterCall(() => {
                const rendered = renderBlocks(theme, expanded.blocks, inner);
                const fullOutput = expanded.fullOutput;
                const text = fullOutput?.text.trimEnd();
                const hidden =
                    rendered.truncated ||
                    (!!text && outputPreview(text, inner, rendered.lines.length, false).hidden);
                return { lines: rendered.lines, hidden, fullOutput };
            });
            if (body) {
                const { lines, hidden, fullOutput } = body;
                if (hidden)
                    lines.push(
                        this.hiddenLine(
                            "output",
                            inner,
                            lines.length,
                            HIDDEN_OUTPUT,
                            () => fullOutput?.text ?? fullResultText(result),
                            fullOutput?.title,
                        ),
                    );
                return frameLines(lines);
            }
        }
        const calls = this.callRows(inner, open);
        const bodyKey = [
            context.args,
            this.result.content,
            this.result.details,
            ...diffInputs(context.args, this.result.details),
            open,
            context.isPartial,
            context.isError,
            theme.colors,
            configRevision(),
        ];
        if (!sameKeys(this.bodyKey, bodyKey)) {
            this.body = renderRichToolResult(
                this.name,
                this.result,
                {
                    expanded: open,
                    isPartial: context.isPartial,
                    showHeader: !this.narratedChange(grouped),
                },
                theme,
                context,
                this.metadata,
                getToolDisplayConfig(),
            );
            this.bodyKey = bodyKey;
        }
        const rich = this.body;
        if (this.narratedChange(grouped))
            return this.changeRows(width, open, rich, follows, files > 1);
        const output = current.output ?? "";
        if (!open) {
            const rows = calls.map((row) => truncateToWidth(`${rail}  ${row}`, safeWidth, ""));
            // Live output stays in expanded cards: collapsed rows that grow while a tool runs and
            // go when it settles move the bottom-pinned transcript twice.
            if (rich)
                rows.push(
                    ...rich
                        .render(Math.max(1, safeWidth - SPINE_GUTTER))
                        .map((row) => truncateToWidth(`${rail}${row}`, safeWidth, "")),
                );
            if (!grouped) this.addControls(rows, safeWidth, false);
            return rows;
        }
        const lines = [...calls];
        if (rich || output.trim())
            lines.push("", sectionLabel(theme, rich ? "diff" : "output", inner));
        if (rich) {
            // The diff owns its cached array; attach the browsing action to a copy.
            const body = [...rich.render(inner)];
            const { hint } = rich;
            if (hint)
                body[hint.row] = this.hiddenLine(
                    "diff",
                    inner,
                    lines.length + hint.row,
                    HIDDEN_DIFF,
                    () =>
                        fullToolOutput(
                            this.name,
                            context.args,
                            this.result!,
                            this.metadata,
                            context.toolCallId,
                        ),
                );
            lines.push(...body);
        } else {
            const preview = outputPreview(
                output,
                inner,
                config.expandedOutputMaxLines,
                context.isPartial,
            );
            lines.push(
                ...preview.lines.map((row) => theme.fg(context.isError ? "error" : "text", row)),
            );
            if (preview.hidden || fullOutputPath(this.result!))
                lines.push(
                    this.hiddenLine("output", inner, lines.length, HIDDEN_OUTPUT, () =>
                        fullResultText(this.result!),
                    ),
                );
        }
        const rows = frameLines(lines);
        if (!grouped) this.addControls(rows, width, true);
        return rows;
    }
    private hiddenLine(
        key: string,
        width: number,
        row: number,
        text: string,
        content: OutputContent,
        title = `${this.name} · full output`,
    ): string {
        let target = this.hiddenActions.get(key);
        if (!target) {
            target = { title, content };
            this.hiddenActions.set(key, target);
        }
        target.title = title;
        target.content = content;
        this.hiddenRows.set(row, target);
        const label = truncateToWidth(text, width);
        return this.hover.has(target) ? hoverText(this.theme, label) : this.theme.fg("dim", label);
    }
    /** Standalone hints live on the heading; only call lists add a trailing overflow row. */
    private addControls(lines: string[], width: number, open: boolean) {
        if (open || !this.composite) return;
        lines.push(
            ...this.callList.renderOverflow(
                this.theme,
                width,
                lines.length,
                this.calls().length,
                open,
                this.hovered,
                `${spineRail(this.theme)}  `,
            ),
        );
    }
    private heading(
        width: number,
        open: boolean,
        grouped: boolean,
        status: CallStatus,
        turnStart: boolean,
        presentation?: LuneToolHeadingPresentation,
        files = 0,
    ): string {
        const theme = this.theme;
        const context = this.context;
        const lead = turnStart ? spineStart(theme) : spineRail(theme);
        const safeWidth = Math.max(1, width - 1);
        const inner = Math.max(1, width - SPINE_GUTTER - 3);
        if (this.composite && !presentation) {
            const calls = this.calls();
            // Only nested calls count; the parent's own status still sets the heading mark.
            const statuses = calls.map((call) => call.status);
            const stages = calls.map((call) => {
                const name = call.rendererName ?? call.name;
                const presenter = presenterOf(name);
                const override = safePresenterCall(
                    () =>
                        presenter?.presentHeading?.({
                            toolName: name,
                            toolCallId: call.id,
                            args: nestedArgs(call) ?? {},
                            cwd: context.cwd,
                            isPartial: call.status === "running",
                            isError: call.status === "failed" || call.status === "cancelled",
                            result: call.result,
                        })?.stage,
                );
                return override ?? toolStage(name);
            });
            const headerStage = uniformStage(stages) ?? null;
            return open
                ? spineFramedRow(
                      theme,
                      this.callList.renderHeader(
                          theme,
                          inner,
                          this.name,
                          statuses,
                          true,
                          false,
                          "",
                          status,
                          "right",
                          headerStage,
                      ),
                      width,
                      lead,
                  )
                : this.callList.renderHeader(
                      theme,
                      safeWidth,
                      this.name,
                      statuses,
                      false,
                      this.hovered,
                      lead,
                      status,
                      "right",
                      headerStage,
                  );
        }
        if (this.narratedChange(grouped))
            return this.changeHeading(width, open, status, presentation, files);
        const hint = grouped ? "" : open ? SHOW_LESS : SHOW_MORE;
        const reserve = hint ? 2 + visibleWidth(hint) : 0;
        const contentWidth = grouped ? Math.max(1, width) : open ? inner : safeWidth;
        const summary = presentation?.summary;
        const detail = presentation?.detail;
        const line = renderToolLine(
            theme,
            Math.max(1, contentWidth - reserve),
            {
                name: this.name,
                stage: presentation?.stage,
                bold: !grouped,
                summary: summary ?? toolSummary(this.name, context.args, context.cwd),
                href:
                    summary === undefined
                        ? toolHref(this.name, context.args, context.cwd)
                        : undefined,
                status,
                durationMs: durationMs(context),
                detail:
                    detail === undefined ? this.detail(status, open, width) : detail || undefined,
            },
            grouped || open ? "" : lead,
            grouped ? "inline" : "right",
        );
        if (open)
            return grouped
                ? truncateToWidth(line, contentWidth, "…")
                : spineFramedRow(
                      theme,
                      hint ? openHint(theme, inner, line, SHOW_LESS, "right") : line,
                      width,
                      lead,
                  );
        if (!hint) return truncateToWidth(line, safeWidth, "");
        return this.disclosure.render(theme, safeWidth, 0, this.hovered, line, SHOW_MORE, "right");
    }
    /** A narrative edit or write reads as ` ● Update(path)`, its change hanging under it. */
    private narratedChange(grouped: boolean): boolean {
        return !grouped && !this.composite && narrative() && isFileEdit(this.name);
    }
    /** Whether a settled narrative change shows its diff without being opened. */
    private opensItself(): boolean {
        const { args, isPartial, isError, toolCallId } = this.context;
        if (!config.autoExpandDiffs || isPartial || isError || !this.narratedChange(this.grouped))
            return false;
        if (this.controls()?.closedByHand?.(toolCallId)) return false;
        const { result } = state(this.context);
        const stats = richDiffStats(this.name, args, result?.details);
        // One without a line to show would only trade its `[+] more` for a `[-] less`.
        return !!stats && stats.added + stats.removed > 0;
    }
    private get open(): boolean {
        return this.context.expanded || this.opensItself();
    }
    private changeHeading(
        width: number,
        open: boolean,
        status: CallStatus,
        presentation?: LuneToolHeadingPresentation,
        files = 0,
    ): string {
        const theme = this.theme;
        const { args, cwd } = this.context;
        const safeWidth = Math.max(1, width - 1);
        // A run across several files names none in its heading, so each row opens its own change.
        const several = files > 1;
        const hint = several ? "" : open ? SHOW_LESS : SHOW_MORE;
        const summary = presentation?.summary;
        const line = changeTitle(
            theme,
            {
                status,
                verb: fileEditVerb(this.name),
                stage: presentation?.stage ?? "edit",
                path: several ? changeFiles(files) : (summary ?? toolSummary(this.name, args, cwd)),
                href: several || summary !== undefined ? undefined : toolHref(this.name, args, cwd),
            },
            hint ? leadRoom(safeWidth, hint) : safeWidth,
        );
        if (several) return truncateToWidth(line, safeWidth, "");
        return open
            ? openHint(theme, safeWidth, line, SHOW_LESS, "right")
            : this.disclosure.render(theme, safeWidth, 0, this.hovered, line, SHOW_MORE, "right");
    }
    /** The file this change names, as its heading would. */
    private changePath(): string {
        return toolSummary(this.name, this.context.args, this.context.cwd);
    }
    /**
     * What the change did, such as `Added 3 lines, removed 1 line` or `Wrote 9 lines to a.ts`; one in
     * a run across several files names its own, such as `Added 3 lines in a.ts`.
     */
    private changeSummary(several = false): string {
        const theme = this.theme;
        const { args, cwd } = this.context;
        const result = state(this.context).result ?? this.result;
        const stats = richDiffStats(this.name, args, result?.details);
        if (this.name === "write" && (stats?.created ?? !stats)) {
            const written =
                stats?.added ??
                (typeof args.content === "string" ? countWrittenLines(args.content) : 0);
            return writeCount(
                theme,
                written,
                toolSummary(this.name, args, cwd),
                toolHref(this.name, args, cwd),
            );
        }
        const counts = stats ? changeCounts(theme, stats.added, stats.removed) : "";
        return several
            ? changeIn(theme, this.name, counts, this.changePath(), toolHref(this.name, args, cwd))
            : counts;
    }
    /**
     * The change under its heading: its summary and, once open, its diff preview. One that goes on
     * from the card before it hangs its summary under that card's heading, with its own hint; so
     * does every change in a run whose heading names several files, each naming its own.
     */
    private changeRows(
        width: number,
        open: boolean,
        rich: DiffBody | undefined,
        follows = false,
        several = false,
    ): string[] {
        const theme = this.theme;
        const context = this.context;
        const rail = spineRail(theme);
        const safeWidth = Math.max(1, width - 1);
        const bodyWidth = Math.max(1, safeWidth - SPINE_GUTTER - visibleWidth(CHANGE_INDENT));
        // The row under the heading already says which file failed.
        const error = context.isError
            ? changeError(
                  singleLine((state(context).output ?? "").slice(0, 512)),
                  context.args,
                  context.cwd,
              )
            : "";
        const failure = error || "failed";
        const told = context.isError
            ? theme.fg("error", several ? `${this.changePath()}: ${failure}` : failure)
            : this.changeSummary(several);
        const hinted = follows || several;
        if (hinted && context.isPartial) return [];
        const lines = hinted
            ? [this.followRow(width, open, told || theme.fg("dim", phrase(this.name).done))]
            : told
              ? [truncateToWidth(`${rail}${theme.fg("dim", CHANGE_LEAD)}${told}`, safeWidth, "…")]
              : [];
        if (!open || context.isError || context.isPartial || !rich) return lines;
        const body = [...rich.render(bodyWidth)];
        const { hint } = rich;
        // The preview's own count, such as `… 31 more diff lines`, becomes `[+] 31 more diff lines`.
        if (hint)
            body[hint.row] = this.hiddenLine(
                "diff",
                bodyWidth,
                lines.length + hint.row,
                hint.text ? `${OPEN_MARK} ${hint.text}` : HIDDEN_DIFF,
                () =>
                    fullToolOutput(
                        this.name,
                        context.args,
                        this.result!,
                        this.metadata,
                        context.toolCallId,
                    ),
            );
        lines.push(
            ...body.map((row) => truncateToWidth(`${rail}${CHANGE_INDENT}${row}`, safeWidth, "")),
        );
        return lines;
    }
    /** A row hung under the heading of the change this one goes on from, with its own hint. */
    private followRow(width: number, open: boolean, told: string, row = 0): string {
        const theme = this.theme;
        const safeWidth = Math.max(1, width - 1);
        const hint = open ? SHOW_LESS : SHOW_MORE;
        const room = leadRoom(safeWidth, hint) - SPINE_GUTTER - visibleWidth(CHANGE_LEAD);
        const line = `${spineRail(theme)}${theme.fg("dim", CHANGE_LEAD)}${truncateToWidth(
            told,
            Math.max(1, room),
            "…",
        )}`;
        return open
            ? openHint(theme, safeWidth, line, SHOW_LESS, "right")
            : this.disclosure.render(theme, safeWidth, row, this.hovered, line, SHOW_MORE, "right");
    }
    private callDetail(call: NestedCall, open: boolean): string | undefined {
        if (open && call.error) return singleLine(call.error);
        if (call.status !== "done" || !call.result || !call.args || typeof call.args !== "object")
            return undefined;
        return (
            richDiffSummary(
                this.theme,
                call.rendererName ?? call.name,
                call.args as Record<string, unknown>,
                call.result.details,
            ) || undefined
        );
    }
    /** Settled results summarize on the heading so collapsed cards stay one row. */
    private detail(status: CallStatus, open: boolean, width: number): string | undefined {
        const current = state(this.context);
        if (status === "failed") {
            // Expanded cards show the whole output under the heading; a third of the row
            // leaves room for the command.
            const error = open ? "" : singleLine((current.output ?? "").slice(0, 512));
            return error
                ? this.theme.fg(
                      "error",
                      truncateToWidth(error, Math.max(8, Math.floor(width / 3)), "…"),
                  )
                : undefined;
        }
        if (status !== "done" || !current.result) return undefined;
        const diff = richDiffSummary(
            this.theme,
            this.name,
            this.context.args,
            current.result.details,
        );
        if (diff) return diff;
        const count = current.outputLines ?? 0;
        return count ? `${count} ${count === 1 ? "line" : "lines"}` : undefined;
    }
    handleMouse(event: TuiMouseEvent) {
        const hidden = this.hiddenRows.get(event.y);
        const hint = this.callList.contains(event) || this.disclosure.contains(event);
        if (event.type === "move") {
            if (!config.fullscreenMouse) return undefined;
            let changed: boolean;
            if (hidden) changed = this.hover.focus(hidden);
            else if (hint) changed = this.hover.focus(this);
            else {
                changed = this.hover.blur(this);
                for (const target of this.hiddenActions.values())
                    changed = this.hover.blur(target) || changed;
            }
            return { handled: true, render: changed };
        }
        if (event.type !== "click" || event.button !== "left") return undefined;
        if (!config.fullscreenMouse) return { handled: true, render: false };
        if (hidden) {
            this.hover.clear();
            this.controls()?.openOutput(hidden.title, hidden.content);
            return { handled: true, render: true };
        }
        // Consume inactive clicks so Pi's enclosing MouseRegion cannot expand a collapsed card.
        const { open } = this;
        if (open || hint) {
            this.hover.clear();
            this.controls()?.toggleTool(this.context.toolCallId, !open);
            return { handled: true, render: true };
        }
        return { handled: true, render: false };
    }
}

export function createToolRenderers(
    name: string,
    native: ToolRenderers | undefined,
    metadata: WriteExecutionMetadataStore,
    hover: HoverState,
    controls: () => ToolCardControls | undefined,
): LuneRenderers {
    const contextFor = (context: NativeContext): RenderContext =>
        ({
            ...context,
            args:
                context.args && typeof context.args === "object"
                    ? (context.args as Record<string, unknown>)
                    : {},
        }) as RenderContext;
    return {
        [NATIVE_RENDERERS]: native,
        renderShell: "self",
        renderCall(_args, theme, nativeContext) {
            const context = contextFor(nativeContext);
            const card =
                context.lastComponent instanceof ToolCard
                    ? context.lastComponent
                    : new ToolCard("call", name, metadata, hover, controls, theme, context);
            card.update(theme, context);
            return card;
        },
        renderResult(result, _options, theme, nativeContext) {
            const context = contextFor(nativeContext);
            const card =
                context.lastComponent instanceof ToolCard
                    ? context.lastComponent
                    : new ToolCard("result", name, metadata, hover, controls, theme, context);
            card.update(theme, context, result);
            return card;
        },
    };
}
