import {
    copyToClipboard,
    type ContextUsage,
    type ExtensionContext,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { formatTokens } from "../utils/format-tokens.ts";
import { indexLabel, inkColor, inkText, stageColor, type Stage } from "./style.ts";
import { TextPanel, type TextPanelItem, type TextPanelOptions } from "./text-panel.ts";

type Color = Parameters<Theme["fg"]>[0];

export interface ContextCategory {
    label: string;
    content: string;
    tokens: number;
}

export interface ContextToolBreakdown {
    name: string;
    definitionTokens: number;
    callTokens: number;
    callCount: number;
    resultTokens: number;
    resultCount: number;
    totalTokens: number;
}

export interface ContextCustomMessageBreakdown {
    customType: string;
    tokens: number;
    count: number;
}

export interface ContextOverviewDetails {
    tools: readonly ContextToolBreakdown[];
    customMessages: readonly ContextCustomMessageBreakdown[];
}

type PanelHost = Pick<TextPanelOptions, "theme" | "rows" | "repaint" | "close" | "copy" | "notify">;

// Six distinct stage hues keep categories legible without flooding the chart in blue.
const CATEGORY_STAGES: readonly Stage[] = ["read", "edit", "search", "run", "agent", "thinking"];
const categoryColor = (theme: Theme, index: number) =>
    stageColor(theme, CATEGORY_STAGES[index % CATEGORY_STAGES.length]!);

function align(left: string, right: string, width: number): string {
    const end = truncateToWidth(right, Math.max(0, width - visibleWidth(left) - 1), "…");
    return left + " ".repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(end))) + end;
}

function metricRows(label: string, value: string, width: number): string[] {
    return visibleWidth(label) + visibleWidth(value) + 1 <= width
        ? [align(label, value, width)]
        : [label, value];
}

function composition(
    usage: ContextUsage,
    categories: readonly ContextCategory[],
    width: number,
    theme: Theme,
): string {
    if (usage.contextWindow <= 0) return theme.fg("dim", "Window size unavailable");
    let previous = 0;
    let cumulative = 0;
    const used = categories
        .map((category, index) => {
            cumulative += category.tokens;
            // This chart shows category estimates; Pi's reported usage remains in the header.
            const end = Math.min(width, Math.round((cumulative / usage.contextWindow) * width));
            const segment = theme.style("█".repeat(end - previous), {
                fg: categoryColor(theme, index),
            });
            previous = end;
            return segment;
        })
        .join("");
    return used + theme.fg("dim", "░".repeat(width - previous));
}

function formatToolParts(tool: ContextToolBreakdown, compact: boolean): string {
    const parts: string[] = [];
    if (tool.definitionTokens > 0)
        parts.push(`def ${tool.definitionTokens.toLocaleString("en-US")}`);
    if (tool.callCount > 0) {
        const unit = tool.callCount === 1 ? "call" : "calls";
        parts.push(`${tool.callCount} ${unit} ${tool.callTokens.toLocaleString("en-US")}`);
    }
    if (tool.resultCount > 0) {
        const unit = compact ? "res" : tool.resultCount === 1 ? "result" : "results";
        parts.push(`${tool.resultCount} ${unit} ${tool.resultTokens.toLocaleString("en-US")}`);
    }
    return parts.join(compact ? " · " : ", ");
}

export function formatContextOverview(
    usage: ContextUsage,
    categories: readonly ContextCategory[],
    details?: ContextOverviewDetails,
): string {
    const remaining =
        usage.tokens !== null && usage.contextWindow > 0
            ? Math.max(0, usage.contextWindow - usage.tokens)
            : null;
    const lines = [
        "Context window",
        `Pi context usage: ${usage.tokens === null ? "unknown" : usage.tokens.toLocaleString("en-US")} / ${usage.contextWindow > 0 ? usage.contextWindow.toLocaleString("en-US") : "unknown"} tokens`,
        `Pi context share: ${usage.percent === null ? "unknown" : `${usage.percent.toFixed(1)}%`}`,
        `Remaining: ${remaining === null ? "unknown" : remaining.toLocaleString("en-US")} tokens`,
        "",
        ...categories.map(
            (category) =>
                `${category.label}: ${category.tokens.toLocaleString("en-US")} estimated tokens`,
        ),
    ];
    if (details) {
        if (details.tools.length > 0) {
            lines.push(
                "",
                "Per-tool breakdown (subset of Tool definitions, tool calls in Messages, and Tool results; not added to totals):",
                ...details.tools.map((tool) => {
                    const breakdown = formatToolParts(tool, false);
                    return `- ${tool.name}: ${tool.totalTokens.toLocaleString("en-US")} estimated tokens${breakdown ? ` (${breakdown})` : ""}`;
                }),
            );
        }
        if (details.customMessages.length > 0) {
            lines.push(
                "",
                "Custom message types (subset of Messages; not added to totals):",
                ...details.customMessages.map(
                    (entry) =>
                        `- ${entry.customType}: ${entry.tokens.toLocaleString("en-US")} estimated tokens (${entry.count} ${entry.count === 1 ? "message" : "messages"})`,
                ),
            );
        }
        lines.push(
            "",
            "Notes:",
            "- Header usage comes from Pi; category and breakdown rows use Pi's local token heuristic (~4 chars/token, 1,200/image) over projected context.",
            "- Per-tool and custom-message rows are subsets of the categories above and are not counted twice.",
            "- Standalone per-tool definition and call counts can differ slightly from combined category totals due to serialization framing and rounding.",
        );
    }
    return lines.join("\n");
}

function renderOverview(
    usage: ContextUsage,
    categories: readonly ContextCategory[],
    width: number,
    theme: Theme,
    details?: ContextOverviewDetails,
): string[] {
    const share = (tokens: number) =>
        usage.contextWindow > 0 ? `  ${((tokens / usage.contextWindow) * 100).toFixed(1)}%` : "";
    const lines = [
        "",
        theme.bold(inkText(theme, "Context window")),
        theme.fg(
            "dim",
            `${usage.tokens === null ? "?" : formatTokens(usage.tokens)} / ${usage.contextWindow > 0 ? formatTokens(usage.contextWindow) : "?"} tokens · Pi context usage`,
        ),
        "",
        composition(usage, categories, width, theme),
        "",
        ...categories.flatMap((category, index) => {
            const color = categoryColor(theme, index);
            return metricRows(
                theme.style("● ", { fg: color }) + theme.fg("text", category.label),
                theme.style(category.tokens.toLocaleString("en-US") + share(category.tokens), {
                    fg: color,
                }),
                width,
            );
        }),
    ];
    if (details) {
        if (details.tools.length > 0) {
            lines.push(
                "",
                theme.bold(inkText(theme, "Per-tool breakdown")),
                theme.fg(
                    "dim",
                    "Subset of Tool definitions, tool calls in Messages, and Tool results",
                ),
                ...details.tools.flatMap((tool) => {
                    const parts = formatToolParts(tool, true);
                    const value =
                        tool.totalTokens.toLocaleString("en-US") + (parts ? `  (${parts})` : "");
                    return metricRows(theme.fg("text", tool.name), theme.fg("muted", value), width);
                }),
            );
        }
        if (details.customMessages.length > 0) {
            lines.push(
                "",
                theme.bold(inkText(theme, "Custom message types")),
                theme.fg("dim", "Subset of Messages"),
                ...details.customMessages.flatMap((entry) =>
                    metricRows(
                        theme.fg("text", `${entry.customType} (${entry.count})`),
                        theme.fg(
                            "muted",
                            entry.tokens.toLocaleString("en-US") + share(entry.tokens),
                        ),
                        width,
                    ),
                ),
            );
        }
        lines.push(
            "",
            theme.bold(inkText(theme, "About estimates")),
            theme.fg(
                "dim",
                "Header totals come from Pi; category and breakdown rows use Pi's local token heuristic (~4 chars/token, 1,200/image) over projected context.",
            ),
            theme.fg(
                "dim",
                "Per-tool and custom-message rows are subsets of the categories above and are not counted again. Standalone per-tool definition and call counts can differ slightly from combined totals due to framing and rounding.",
            ),
        );
    }
    return lines.flatMap((line) => wrapTextWithAnsi(line, width));
}

/** Style structural headings without parsing an entire session into a Markdown syntax tree. */
function renderDocument(content: string, width: number, theme: Theme): string[] {
    let code = false;
    const rows: string[] = [""];
    for (const line of content.split("\n")) {
        const fence = line.match(/^```(.*)$/);
        if (fence) {
            if (!code && fence[1])
                rows.push(...wrapTextWithAnsi(theme.fg("dim", fence[1].toUpperCase()), width));
            else rows.push("");
            code = !code;
            continue;
        }
        const heading = !code && line.match(/^#{1,6}\s+(.+)$/);
        const text = heading ? theme.bold(inkText(theme, heading[1]!)) : theme.fg("text", line);
        rows.push(...wrapTextWithAnsi(text, width));
    }
    return rows;
}

function renderHeader(usage: ContextUsage, width: number, theme: Theme): string[] {
    const { tokens, contextWindow, percent } = usage;
    const color: Color =
        percent !== null && percent > 90
            ? "error"
            : percent !== null && percent > 70
              ? "warning"
              : "muted";
    // Blue belongs to the crescent; the surface name is an index label in heading ink.
    const title =
        theme.fg("accent", "◐ ") +
        theme.bold(indexLabel(theme, ["Lune", "Context"], inkColor(theme)));
    const amount = `${tokens === null ? "?" : formatTokens(tokens)} / ${contextWindow > 0 ? formatTokens(contextWindow) : "?"} tokens`;
    const remaining =
        tokens !== null && contextWindow > 0 ? Math.max(0, contextWindow - tokens) : null;
    const detail = `${percent === null ? "?" : percent.toFixed(1)}% used · ${remaining === null ? "?" : formatTokens(remaining)} available`;
    const showDetail = width >= 54;
    const meterWidth = Math.max(1, width - (showDetail ? visibleWidth(detail) + 3 : 0));
    const cells =
        percent === null
            ? 0
            : Math.max(0, Math.min(meterWidth, Math.round((percent / 100) * meterWidth)));
    const meter =
        theme.fg(color, "━".repeat(cells)) +
        theme.fg("borderMuted", "━".repeat(meterWidth - cells));
    return [
        align(title, theme.fg("muted", amount), width),
        meter + (showDetail ? "   " + theme.fg("muted", detail) : ""),
        theme.fg(
            "dim",
            `${tokens === null ? "Pi context usage unknown" : "Pi context usage"} · category sizes estimated`,
        ),
    ];
}

export function createContextPanel(
    usage: ContextUsage,
    categories: readonly ContextCategory[],
    host: PanelHost,
    details?: ContextOverviewDetails,
): TextPanel {
    const items: TextPanelItem[] = [
        {
            label: "Overview",
            content: formatContextOverview(usage, categories, details),
            render: (_content, width, theme) =>
                renderOverview(usage, categories, width, theme, details),
        },
        ...categories.map((category, index) => ({
            label: category.label,
            content: category.content,
            badge: formatTokens(category.tokens),
            color: (theme: Theme) => categoryColor(theme, index),
            render: renderDocument,
        })),
    ];
    return new TextPanel({
        ...host,
        title: "LUNE · Context",
        maxHeight: 24,
        items,
        navigationTitle: "Categories / est. tokens",
        header: (width, theme) =>
            renderHeader(usage, width, theme).slice(0, host.rows() < 18 ? 1 : 3),
    });
}

export async function showContextBrowser(
    ctx: Pick<ExtensionContext, "ui">,
    usage: ContextUsage,
    categories: readonly ContextCategory[],
    details?: ContextOverviewDetails,
) {
    await ctx.ui.custom<void>(
        (tui, _theme, _keys, done) =>
            createContextPanel(
                usage,
                categories,
                {
                    theme: () => ctx.ui.theme,
                    rows: () => tui.terminal.rows,
                    repaint: () => tui.requestRender(),
                    close: () => done(),
                    copy: copyToClipboard,
                    notify: (message, level) => ctx.ui.notify(message, level),
                },
                details,
            ),
        {
            overlay: true,
            overlayOptions: { width: 100, maxHeight: 24, anchor: "center", margin: 2 },
        },
    );
}
