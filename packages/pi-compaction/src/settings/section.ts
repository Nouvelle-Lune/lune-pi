import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { defineSettings } from "@lune_99/pi-lune-extensions-core/settings";
import {
    defineSettingsPanel,
    modelChoices,
    type ModelReference,
    type SettingsChoiceSource,
} from "@lune_99/pi-lune-extensions-core/panel";
import { createDefinedSettingsSection } from "@lune_99/pi-lune-extensions-core/panel/host";
import { MAX_CLASSIFIER_CONCURRENCY } from "../options.ts";
import { compactionSchema, SETTINGS_ID, type CompactionSettingsView } from "./schema.ts";

export const summaryModelChoices: SettingsChoiceSource<ModelReference | null> = modelChoices({
    emptyMessage:
        "No summary models are available. Configure a provider in Pi, then press Ctrl+R to refresh.",
    specialChoices: [
        {
            value: null,
            label: "Follow session model",
            description: "Use the current session model and effort for each compaction operation.",
        },
    ],
});

export const classifierChoices: SettingsChoiceSource<ModelReference | null> = modelChoices({
    type: "classifier",
    specialChoices: (_context, entries) => [
        {
            value: null,
            label: "Automatic · first available classifier",
            description: entries.length
                ? `Use the first available Pi classifier at runtime (${entries[0]!.provider}/${entries[0]!.id} currently).`
                : "No classifier is available. Configure a classifier provider in Pi with /login or its environment credentials, then press Ctrl+R to refresh.",
        },
    ],
});

export const compactionSettings = defineSettings({ id: SETTINGS_ID, schema: compactionSchema });

export function createCompactionPanel(getTools: ExtensionAPI["getAllTools"]) {
    return defineSettingsPanel(compactionSettings, {
        id: "compaction",
        label: "Compaction",
        fields: (field) => [
            field("enabled", {
                label: "Lune compaction",
                description:
                    "Enabled by default. Follow the session model and effort, or select a separate summary model. Changes apply on the next operation.",
            }),
            field("summaryModel", {
                label: "Compaction model",
                formatValue: (value) =>
                    value ? `${value.provider}/${value.id}` : "Follow session model",
                choiceSource: summaryModelChoices,
            }),
            field("summaryThinkingLevel", {
                label: "Compaction thinking level",
                description:
                    "Inherited from the session when following its model; otherwise configured independently.",
                formatValue: (value, { context, values }) => {
                    if (!values.summaryModel)
                        return `Follow session effort${context.thinkingLevel ? ` · ${context.thinkingLevel}` : ""}`;
                    const model = context.modelRegistry.find(
                        values.summaryModel.provider,
                        values.summaryModel.id,
                    );
                    if (!model) return `${value} (select an available model first)`;
                    const effective = clampThinkingLevel(model, value);
                    return effective === value ? value : `${value} → ${effective} (model limit)`;
                },
                choiceSource: {
                    load: ({ context, values }) => {
                        if (!values.summaryModel)
                            throw new Error(
                                "Effort follows the session. Select a separate summary model to configure it independently.",
                            );
                        const model = context.modelRegistry.find(
                            values.summaryModel.provider,
                            values.summaryModel.id,
                        );
                        if (!model)
                            throw new Error("Selected summary model is no longer registered");
                        return getSupportedThinkingLevels(model).map((value) => ({
                            value,
                            label: value,
                        }));
                    },
                },
            }),
            field("jevEnabled", {
                label: "Jev preprocessing",
                description:
                    "Classify permitted tool outputs before compaction. Configure provider authentication in Pi.",
            }),
            field("classifier", {
                label: "Classifier model",
                description:
                    "The Pi classifier that rates each permitted tool output fragment. Automatic " +
                    "uses the first available one.",
                formatValue: (value) =>
                    value
                        ? `${value.provider}/${value.id}`
                        : "Automatic · first available classifier",
                choiceSource: classifierChoices,
            }),
            field("classifierConcurrency", {
                label: "Parallel classifier requests",
                description: `How many fragments the classifier reviews at once (1–${MAX_CLASSIFIER_CONCURRENCY}). Higher values finish the review sooner but reach provider rate limits faster; a rejected request cancels the compaction.`,
            }),
            field(["policy", "deleteThreshold"], {
                label: "Drop confidence",
                description:
                    "How confident the classifier must be before dropping an output fragment (0–1). 0.7 means at least 70% confidence. Inherited with the whole policy object.",
            }),
            field(["policy", "deletableTools"], {
                label: "Deletable tools →",
                description:
                    "Select tools whose whole call may be removed after their results are judged disposable. New tools remain unchecked; unavailable selections are retained until you uncheck them. Inherited with the whole policy object.",
                formatValue: (value) => `${value.length} selected`,
                choiceSource: {
                    multiple: true,
                    rowLayout: "inline",
                    load: ({ values }) => {
                        const registered = getTools();
                        const available = new Set(registered.map((tool) => tool.name));
                        return [
                            ...registered.map((tool) => ({
                                value: tool.name,
                                label: tool.name,
                                badge:
                                    tool.namespace?.name.startsWith("mcp__") ||
                                    tool.sourceInfo.path.startsWith("builtin:mcp")
                                        ? `MCP${tool.namespace ? ` · ${tool.namespace.name.replace(/^mcp__/u, "")}` : ""}`
                                        : tool.sourceInfo.path.startsWith("builtin:")
                                          ? "Pi"
                                          : (tool.namespace?.name ?? tool.sourceInfo.source),
                                description: `${tool.annotations?.readOnlyHint ? "Read-only · " : ""}${tool.description}`,
                            })),
                            ...values.policy.deletableTools
                                .filter((name) => !available.has(name))
                                .map((name) => ({
                                    value: name,
                                    label: name,
                                    badge: "Unavailable",
                                    description:
                                        "Not currently registered. Keep selected to restore this permission when the tool returns, or uncheck to remove it.",
                                })),
                        ];
                    },
                },
            }),
            field("preserveFailureSignals", {
                label: "Preserve failure signals",
                description:
                    "Append anti-elongation guidance to summary instructions so unresolved errors, failing tests, and ruled-out dead ends survive compaction.",
            }),
            field("summaryMaxRetries", {
                label: "Summary retry attempts",
                description:
                    "Automatic retry attempts for transient summary stream errors (0–6, default 3). Set to 0 to fail immediately without retrying.",
            }),
            field("jevMinResultChars", {
                label: "Jev minimum result size",
                description:
                    "Skip Jev preprocessing on tool results shorter than this character count (default 500).",
            }),
            field("softCompactionMode", {
                label: "Soft compaction (Tier 1)",
                description:
                    "Threshold-gated observation masking via context_edit before full summarization. off disables it; heuristic masks stale large tool outputs at zero cost; jev keeps classifier-valued outputs verbatim.",
                choices: [
                    { value: "off", label: "off" },
                    { value: "heuristic", label: "heuristic" },
                    { value: "jev", label: "jev" },
                ],
            }),
            field("softCompactionDropThreshold", {
                label: "Soft compaction confidence",
                description:
                    "Classifier confidence threshold for Jev soft compaction (0–1, default 0.6).",
            }),
            field("softCompactionMinChars", {
                label: "Soft compaction min chars",
                description:
                    "Minimum character length for a stale tool output to be eligible for Tier-1 observation masking (default 1500).",
            }),
            field("softCompactionTriggerRatio", {
                label: "Soft compaction trigger",
                description:
                    "Context window fraction at which Tier-1 soft compaction evaluates stale tool outputs (0–1, default 0.85).",
            }),
            field("softCompactionMaxPostRatio", {
                label: "Soft compaction target ceiling",
                description:
                    "Maximum post-mask fraction of trigger tokens required to commit a Tier-1 pass (0–1, default 0.5). Passes that cannot reach this ceiling leave the KV cache untouched for Tier-2.",
            }),
            field("softCompactionMaxConsecutivePasses", {
                label: "Soft compaction pass cap",
                description:
                    "Maximum consecutive Tier-1 passes before requiring a Tier-2 summary checkpoint (default 2).",
            }),
        ],
    });
}

export function createCompactionSection(
    settings: CompactionSettingsView,
    getTools: ExtensionAPI["getAllTools"],
) {
    return createDefinedSettingsSection(settings, createCompactionPanel(getTools));
}
