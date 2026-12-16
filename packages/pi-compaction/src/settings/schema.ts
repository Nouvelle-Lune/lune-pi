import { Type, type Static } from "typebox";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SettingsView, DeepReadonly } from "@lune_99/pi-lune-extensions-core/settings";
import {
    DEFAULT_CLASSIFIER_CONCURRENCY,
    DEFAULT_COMPACTION_POLICY,
    DEFAULT_MIN_RESULT_CHARS,
    DEFAULT_SOFT_COMPACTION_OPTIONS,
    DEFAULT_SUMMARY_MAX_RETRIES,
    DEFAULT_SUMMARY_RETRY,
    MAX_CLASSIFIER_CONCURRENCY,
    MAX_SUMMARY_RETRIES,
    validateOptions,
    type CompactionOptions,
} from "../options.ts";

export const SETTINGS_ID = "pi-compaction";

const modelReference = () =>
    Type.Union(
        [
            Type.Null(),
            Type.Object(
                { provider: Type.String({ minLength: 1 }), id: Type.String({ minLength: 1 }) },
                { additionalProperties: false },
            ),
        ],
        { default: null },
    );

export const compactionSchema = Type.Object(
    {
        enabled: Type.Boolean({ default: true }),
        summaryModel: modelReference(),
        summaryThinkingLevel: Type.Enum(
            ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const,
            { type: "string", default: "off" },
        ),
        jevEnabled: Type.Boolean({ default: false }),
        classifier: modelReference(),
        classifierConcurrency: Type.Integer({
            minimum: 1,
            maximum: MAX_CLASSIFIER_CONCURRENCY,
            default: DEFAULT_CLASSIFIER_CONCURRENCY,
        }),
        policy: Type.Object(
            {
                deleteThreshold: Type.Number({ minimum: 0, maximum: 1 }),
                deletableTools: Type.Array(Type.String({ minLength: 1 }), { uniqueItems: true }),
            },
            {
                default: {
                    ...DEFAULT_COMPACTION_POLICY,
                    deletableTools: [...DEFAULT_COMPACTION_POLICY.deletableTools],
                },
                additionalProperties: false,
            },
        ),
        preserveFailureSignals: Type.Boolean({ default: true }),
        summaryMaxRetries: Type.Integer({
            minimum: 0,
            maximum: MAX_SUMMARY_RETRIES,
            default: DEFAULT_SUMMARY_MAX_RETRIES,
        }),
        jevMinResultChars: Type.Integer({
            minimum: 0,
            default: DEFAULT_MIN_RESULT_CHARS,
        }),
        softCompactionMode: Type.Enum(["off", "heuristic", "jev"] as const, {
            type: "string",
            default: DEFAULT_SOFT_COMPACTION_OPTIONS.mode,
        }),
        softCompactionDropThreshold: Type.Number({
            minimum: 0,
            maximum: 1,
            default: DEFAULT_SOFT_COMPACTION_OPTIONS.dropThreshold,
        }),
        softCompactionMinChars: Type.Integer({
            minimum: 0,
            default: DEFAULT_SOFT_COMPACTION_OPTIONS.minChars,
        }),
        softCompactionTriggerRatio: Type.Number({
            exclusiveMinimum: 0,
            maximum: 1,
            default: DEFAULT_SOFT_COMPACTION_OPTIONS.triggerRatio,
        }),
        softCompactionMaxPostRatio: Type.Number({
            exclusiveMinimum: 0,
            exclusiveMaximum: 1,
            default: DEFAULT_SOFT_COMPACTION_OPTIONS.maxPostMaskRatio,
        }),
        softCompactionMaxConsecutivePasses: Type.Integer({
            minimum: 1,
            default: DEFAULT_SOFT_COMPACTION_OPTIONS.maxConsecutivePasses,
        }),
    },
    { additionalProperties: false },
);

export type CompactionSettings = Static<typeof compactionSchema>;
export type CompactionSettingsView = SettingsView<typeof compactionSchema>;

export function resolveCompactionSettings(
    settings: DeepReadonly<CompactionSettings>,
    session?: Pick<ExtensionContext, "model" | "thinkingLevel">,
): CompactionOptions | null {
    if (!settings.enabled) return null;
    const summaryModel = settings.summaryModel ?? session?.model;
    if (!summaryModel) throw new Error("No session model is available for the compaction summary");
    const options: CompactionOptions = {
        summaryModel: { provider: summaryModel.provider, id: summaryModel.id },
        summaryThinkingLevel: settings.summaryModel
            ? settings.summaryThinkingLevel
            : (session?.thinkingLevel ?? "off"),
        policy: { ...settings.policy, deletableTools: [...settings.policy.deletableTools] },
        preserveFailureSignals: settings.preserveFailureSignals,
        summaryRetry: {
            ...DEFAULT_SUMMARY_RETRY,
            enabled: settings.summaryMaxRetries > 0,
            maxRetries: settings.summaryMaxRetries,
        },
        jev: settings.jevEnabled
            ? {
                  enabled: true,
                  model: settings.classifier,
                  concurrency: settings.classifierConcurrency,
                  minResultChars: settings.jevMinResultChars,
              }
            : { enabled: false },
        softCompaction: {
            ...DEFAULT_SOFT_COMPACTION_OPTIONS,
            mode: settings.softCompactionMode,
            triggerRatio: settings.softCompactionTriggerRatio,
            maxPostMaskRatio: settings.softCompactionMaxPostRatio,
            minChars: settings.softCompactionMinChars,
            dropThreshold: settings.softCompactionDropThreshold,
            maxConsecutivePasses: settings.softCompactionMaxConsecutivePasses,
            classifier: settings.classifier,
            concurrency: settings.classifierConcurrency,
        },
    };
    validateOptions(options);
    return options;
}
