import {
    getCurrentSystemMessage,
    getCurrentTools,
    getSystemMessageText,
} from "@earendil-works/pi-ai";
import {
    estimateTokens,
    type ContextUsage,
    type ExtensionAPI,
    type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import {
    formatContextOverview,
    showContextBrowser,
    type ContextCategory,
    type ContextCustomMessageBreakdown,
    type ContextOverviewDetails,
    type ContextToolBreakdown,
} from "../ui/context-browser.ts";
export { formatTokens } from "../utils/format-tokens.ts";
export type { ContextCustomMessageBreakdown, ContextOverviewDetails, ContextToolBreakdown };

type PreviewKey =
    | "systemPrompt"
    | "memoryFiles"
    | "skills"
    | "tools"
    | "toolResults"
    | "contextFiles";
export type ContextPart = { label: string; tokens: number };
type ContextBreakdown = {
    parts: ContextPart[];
    previews: Record<PreviewKey, string>;
    details: ContextOverviewDetails;
};

interface MutableToolBreakdown {
    name: string;
    definitionTokens: number;
    callTokens: number;
    callCount: number;
    resultTokens: number;
    resultCount: number;
}

function previewValue(value: unknown): string {
    if (typeof value === "string") return value;
    const text = JSON.stringify(
        value,
        (_key, entry) =>
            entry?.type === "image" && typeof entry.data === "string"
                ? { ...entry, data: "[image payload omitted]" }
                : entry,
        2,
    );
    return `\`\`\`json\n${text}\n\`\`\``;
}

function getOrCreateTool(map: Map<string, MutableToolBreakdown>, name: string) {
    let entry = map.get(name);
    if (!entry) {
        entry = {
            name,
            definitionTokens: 0,
            callTokens: 0,
            callCount: 0,
            resultTokens: 0,
            resultCount: 0,
        };
        map.set(name, entry);
    }
    return entry;
}

function formatToolDefinitionPreview(
    tools: ReturnType<typeof getCurrentTools>,
    definitionTokensByName: ReadonlyMap<string, number>,
): string {
    if (tools.length === 0) return "No active tool definitions.";
    const ranked = [...tools].sort((a, b) => {
        const diff =
            (definitionTokensByName.get(b.name) ?? 0) - (definitionTokensByName.get(a.name) ?? 0);
        return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
    const summary = [
        "## Per-tool definition estimates",
        "",
        "Standalone estimates via Pi's token heuristic; their sum can differ slightly from Tool definitions due to array framing and rounding.",
        "",
        ...ranked.map(
            (tool) =>
                `- ${tool.name}: ${(definitionTokensByName.get(tool.name) ?? 0).toLocaleString("en-US")} est. tokens`,
        ),
    ].join("\n");
    const definitions = tools
        .map((tool) => `## Definition: ${tool.name}\n\n${previewValue(tool)}`)
        .join("\n\n");
    return `${summary}\n\n${definitions}`;
}

function formatToolResultsPreview(
    toolBreakdown: readonly ContextToolBreakdown[],
    toolResultPreview: readonly string[],
): string {
    if (toolResultPreview.length === 0) return "No tool results in the current context.";
    const withResults = toolBreakdown
        .filter((tool) => tool.resultCount > 0)
        .sort((a, b) => b.resultTokens - a.resultTokens || a.name.localeCompare(b.name));
    const summary = [
        "## Per-tool result estimates",
        "",
        ...withResults.map(
            (tool) =>
                `- ${tool.name}: ${tool.resultTokens.toLocaleString("en-US")} est. tokens (${tool.resultCount} ${tool.resultCount === 1 ? "result" : "results"})`,
        ),
    ].join("\n");
    return `${summary}\n\n${toolResultPreview.join("\n\n")}`;
}

function formatMessagesPreview(
    customMessages: readonly ContextCustomMessageBreakdown[],
    contextPreview: readonly string[],
): string {
    if (contextPreview.length === 0) return "No conversation context.";
    if (customMessages.length === 0) return contextPreview.join("\n\n");
    const summary = [
        "## Custom message types (subset of Messages)",
        "",
        ...customMessages.map(
            (entry) =>
                `- ${entry.customType}: ${entry.tokens.toLocaleString("en-US")} est. tokens (${entry.count} ${entry.count === 1 ? "message" : "messages"})`,
        ),
    ].join("\n");
    return `${summary}\n\n${contextPreview.join("\n\n")}`;
}

export function collectContextBreakdown(
    ctx: Pick<ExtensionCommandContext, "sessionManager">,
): ContextBreakdown {
    const projection = ctx.sessionManager.buildSessionProjection();
    const system = getCurrentSystemMessage(projection.messages);
    const tools = getCurrentTools(projection.messages);
    const toolMap = new Map<string, MutableToolBreakdown>();
    const definitionTokensByName = new Map<string, number>();
    const customMap = new Map<string, { tokens: number; count: number }>();
    let systemTokens = 0;
    let memoryTokens = 0;
    let skillsTokens = 0;
    let toolDefinitionTokens = 0;
    let systemPrompt = "";
    let memory = "";
    let skills = "";
    if (system) {
        // The second key is the section that the lune-memory extension adds to Pi's prompt.
        const {
            project_context,
            "lune-memory-context": luneMemory,
            ...withoutMemory
        } = system.sections ?? {};
        const { skills: skillsSection, ...withoutSkills } = withoutMemory;
        memory = [project_context, luneMemory].filter(Boolean).join("\n\n");
        skills = skillsSection ?? "";
        const prompt = { ...system, toolsAdded: undefined };
        const promptWithoutMemory = { ...prompt, sections: withoutMemory };
        const promptWithoutSkills = { ...prompt, sections: withoutSkills };
        // Differences preserve Pi's rounding across the complete prompt, including full tool declarations.
        toolDefinitionTokens = estimateTokens(system) - estimateTokens(prompt);
        memoryTokens = estimateTokens(prompt) - estimateTokens(promptWithoutMemory);
        skillsTokens = estimateTokens(promptWithoutMemory) - estimateTokens(promptWithoutSkills);
        systemTokens = estimateTokens(promptWithoutSkills);
        systemPrompt = getSystemMessageText(promptWithoutSkills);
        for (const tool of tools) {
            const tokens = estimateTokens({
                ...system,
                content: "",
                sections: undefined,
                toolsAdded: [tool],
            });
            definitionTokensByName.set(
                tool.name,
                (definitionTokensByName.get(tool.name) ?? 0) + tokens,
            );
            getOrCreateTool(toolMap, tool.name).definitionTokens += tokens;
        }
    }
    const toolResultPreview: string[] = [];
    const contextPreview: string[] = [];
    let toolResultTokens = 0;
    let contextTokens = 0;
    for (const message of projection.messages) {
        if (message.role === "system") continue;
        if (message.role === "toolResult") {
            const tokens = estimateTokens(message);
            toolResultTokens += tokens;
            const entry = getOrCreateTool(toolMap, message.toolName);
            entry.resultTokens += tokens;
            entry.resultCount += 1;
            toolResultPreview.push(
                `## Result: ${message.toolName}\n\n${previewValue(message.content)}`,
            );
            continue;
        }
        const messageTokens = estimateTokens(message);
        contextTokens += messageTokens;
        if (message.role === "assistant") {
            for (const block of message.content) {
                if (block.type === "toolCall") {
                    const entry = getOrCreateTool(toolMap, block.name);
                    entry.callTokens += estimateTokens({ ...message, content: [block] });
                    entry.callCount += 1;
                    contextPreview.push(
                        `## Assistant tool call: ${block.name}\n\n${previewValue(block.arguments)}`,
                    );
                } else if (block.type === "text") {
                    contextPreview.push(`## Assistant\n\n${block.text}`);
                } else if (block.type === "thinking") {
                    contextPreview.push(`## Assistant thinking\n\n${block.thinking}`);
                }
            }
        } else if (message.role === "bashExecution") {
            contextPreview.push(
                `## Bash\n\nCommand:\n\n${previewValue(message.command)}\n\nOutput:\n\n${previewValue(message.output)}`,
            );
        } else if (message.role === "branchSummary" || message.role === "compactionSummary") {
            contextPreview.push(`## ${message.role}\n\n${message.summary}`);
        } else if (message.role === "custom") {
            const customType = message.customType || "(unnamed)";
            const current = customMap.get(customType) ?? { tokens: 0, count: 0 };
            current.tokens += messageTokens;
            current.count += 1;
            customMap.set(customType, current);
            contextPreview.push(`## custom (${customType})\n\n${previewValue(message.content)}`);
        } else {
            contextPreview.push(`## ${message.role}\n\n${previewValue(message.content)}`);
        }
    }
    const toolBreakdown: ContextToolBreakdown[] = [...toolMap.values()]
        .map((entry) => ({
            ...entry,
            totalTokens: entry.definitionTokens + entry.callTokens + entry.resultTokens,
        }))
        .sort(
            (a, b) =>
                b.totalTokens - a.totalTokens ||
                b.resultTokens - a.resultTokens ||
                b.callTokens - a.callTokens ||
                b.definitionTokens - a.definitionTokens ||
                a.name.localeCompare(b.name),
        );
    const customMessages: ContextCustomMessageBreakdown[] = [...customMap.entries()]
        .map(([customType, stats]) => ({ customType, tokens: stats.tokens, count: stats.count }))
        .sort(
            (a, b) =>
                b.tokens - a.tokens ||
                b.count - a.count ||
                a.customType.localeCompare(b.customType),
        );
    return {
        parts: [
            { label: "System prompt", tokens: systemTokens },
            { label: "Memory", tokens: memoryTokens },
            { label: "Skills", tokens: skillsTokens },
            { label: "Tool definitions", tokens: toolDefinitionTokens },
            { label: "Tool results", tokens: toolResultTokens },
            { label: "Messages", tokens: contextTokens },
        ],
        previews: {
            systemPrompt: systemPrompt || "No system prompt in the current context.",
            memoryFiles: memory || "No memory files in context.",
            skills: skills || "No skills in context.",
            tools: formatToolDefinitionPreview(tools, definitionTokensByName),
            toolResults: formatToolResultsPreview(toolBreakdown, toolResultPreview),
            contextFiles: formatMessagesPreview(customMessages, contextPreview),
        },
        details: {
            tools: toolBreakdown,
            customMessages,
        },
    };
}

export default function contextUsageExtension(
    pi: ExtensionAPI,
    isEnabled: (ctx: ExtensionCommandContext) => Promise<boolean>,
) {
    pi.registerCommand("context", {
        description: "Inspect context usage, prompts, memory, skills, tools and messages",
        handler: async (_args, ctx) => {
            if (!(await isEnabled(ctx))) {
                ctx.ui.notify("Enable Core theme in /lune-core-settings core-theme", "warning");
                return;
            }
            const breakdown = collectContextBreakdown(ctx);
            const usage = ctx.getContextUsage();
            // Match Dock: unknown usage stays unknown, including the interval after compaction.
            const summary: ContextUsage = {
                tokens: usage?.tokens ?? null,
                contextWindow: usage?.contextWindow ?? ctx.model?.contextWindow ?? 0,
                percent: usage?.percent ?? null,
            };
            const keys: PreviewKey[] = [
                "systemPrompt",
                "memoryFiles",
                "skills",
                "tools",
                "toolResults",
                "contextFiles",
            ];
            const categories: ContextCategory[] = breakdown.parts.map((part, index) => ({
                ...part,
                content: breakdown.previews[keys[index]!],
            }));
            if (ctx.mode !== "tui") {
                ctx.ui.notify(
                    formatContextOverview(summary, categories, breakdown.details),
                    "info",
                );
                return;
            }
            await showContextBrowser(ctx, summary, categories, breakdown.details);
        },
    });
}
