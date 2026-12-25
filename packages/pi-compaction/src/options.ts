import type { ModelThinkingLevel, RetryPolicy } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ModelReference } from "@lune_99/pi-lune-extensions-core/panel";

export interface CompactionPolicy {
    readonly deleteThreshold: number;
    /** Tool names explicitly allowed to lose their whole call. */
    readonly deletableTools: readonly string[];
}

export type SoftCompactionMode = "off" | "heuristic" | "jev";

export interface SoftCompactionOptions {
    readonly mode: SoftCompactionMode;
    readonly triggerRatio: number;
    readonly maxPostMaskRatio: number;
    readonly minChars: number;
    readonly dropThreshold: number;
    readonly keepRecentTokens: number;
    readonly minReclaimTokens: number;
    readonly maxConsecutivePasses: number;
    readonly classifier: ModelReference | null;
    readonly concurrency: number;
}

/** A null model selects the first available Pi classifier at run time. */
export type JevOptions =
    | { readonly enabled: false }
    | {
          readonly enabled: true;
          readonly model: ModelReference | null;
          /** Classifier requests in flight at once during a review. */
          readonly concurrency: number;
          /** Tool results shorter than this UTF-16 length bypass classifier review. */
          readonly minResultChars?: number;
      };

export interface CompactionOptions {
    readonly summaryModel: ModelReference;
    readonly summaryThinkingLevel: ModelThinkingLevel;
    readonly jev: JevOptions;
    readonly policy: CompactionPolicy;
    readonly preserveFailureSignals?: boolean;
    readonly summaryRetry?: RetryPolicy;
    readonly softCompaction?: SoftCompactionOptions;
}

/** Explicit null disables Lune interception and leaves the native Pi operation untouched. */
export type ConfigurationProvider = (
    ctx: ExtensionContext,
) => CompactionOptions | null | Promise<CompactionOptions | null>;

export const DEFAULT_COMPACTION_POLICY: CompactionPolicy = Object.freeze({
    deleteThreshold: 0.7,
    deletableTools: Object.freeze([
        "read",
        "grep",
        "find",
        "ls",
        "codemode",
        "bash",
        "edit",
        "powershell",
        "tool_search",
    ]),
});

export const DEFAULT_CLASSIFIER_CONCURRENCY = 2;
// A terminal request failure cancels the review, so the cap bounds rate-limit failures.
export const MAX_CLASSIFIER_CONCURRENCY = 16;

export const DEFAULT_MIN_RESULT_CHARS = 500;
export const DEFAULT_SUMMARY_MAX_RETRIES = 3;
export const MAX_SUMMARY_RETRIES = 6;

export const DEFAULT_SUMMARY_RETRY: RetryPolicy = Object.freeze({
    enabled: true,
    maxRetries: DEFAULT_SUMMARY_MAX_RETRIES,
    baseDelayMs: 2_000,
    maxAgentDelayMs: 60_000,
});

export const DEFAULT_SOFT_COMPACTION_OPTIONS: SoftCompactionOptions = Object.freeze({
    mode: "off",
    triggerRatio: 0.85,
    maxPostMaskRatio: 0.5,
    minChars: 1_500,
    dropThreshold: 0.6,
    keepRecentTokens: 20_000,
    minReclaimTokens: 10_000,
    maxConsecutivePasses: 2,
    classifier: null,
    concurrency: DEFAULT_CLASSIFIER_CONCURRENCY,
});

export const ANTI_ELONGATION_INSTRUCTIONS =
    "Preserve failure signals verbatim: keep exact unresolved error messages, failing test names, exit codes, and dead-end approaches already ruled out so the next turn does not repeat failed attempts. Preserve exact file paths, symbol names, user constraints, and concise, actionable Next Steps.";

/** Embedded providers bypass settings schema validation, so every operation rechecks its options. */
export function validateOptions(options: CompactionOptions): void {
    const identity = options.summaryModel;
    if (!identity.provider.trim() || !identity.id.trim())
        throw new Error("A summary model must be explicitly selected");
    const policy = options.policy;
    if (
        !Number.isFinite(policy.deleteThreshold) ||
        policy.deleteThreshold < 0 ||
        policy.deleteThreshold > 1
    ) {
        throw new Error("deleteThreshold must be between 0 and 1, inclusive");
    }
    if (
        new Set(policy.deletableTools).size !== policy.deletableTools.length ||
        policy.deletableTools.some((name) => !name.trim())
    ) {
        throw new Error("deletableTools must contain unique, non-empty tool names");
    }
    if (
        options.jev.enabled &&
        options.jev.model &&
        (!options.jev.model.provider.trim() || !options.jev.model.id.trim())
    ) {
        throw new Error("Classifier reference must contain a provider and model id");
    }
    if (
        options.jev.enabled &&
        (!Number.isSafeInteger(options.jev.concurrency) ||
            options.jev.concurrency < 1 ||
            options.jev.concurrency > MAX_CLASSIFIER_CONCURRENCY)
    ) {
        throw new Error(
            `Classifier concurrency must be an integer from 1 to ${MAX_CLASSIFIER_CONCURRENCY}`,
        );
    }
    if (
        options.jev.enabled &&
        options.jev.minResultChars !== undefined &&
        (!Number.isSafeInteger(options.jev.minResultChars) || options.jev.minResultChars < 0)
    ) {
        throw new Error("minResultChars must be a non-negative integer");
    }
    if (options.summaryRetry !== undefined) {
        const retry = options.summaryRetry;
        if (
            !Number.isSafeInteger(retry.maxRetries) ||
            retry.maxRetries < 0 ||
            retry.maxRetries > MAX_SUMMARY_RETRIES
        ) {
            throw new Error(
                `Summary maxRetries must be an integer from 0 to ${MAX_SUMMARY_RETRIES}`,
            );
        }
        if (!Number.isFinite(retry.baseDelayMs) || retry.baseDelayMs < 0) {
            throw new Error("Summary retry baseDelayMs must be a non-negative finite number");
        }
        if (
            retry.maxAgentDelayMs !== undefined &&
            (!Number.isFinite(retry.maxAgentDelayMs) || retry.maxAgentDelayMs < 0)
        ) {
            throw new Error("Summary retry maxAgentDelayMs must be a non-negative finite number");
        }
    }
    if (options.softCompaction !== undefined) {
        const soft = options.softCompaction;
        if (soft.mode !== "off" && soft.mode !== "heuristic" && soft.mode !== "jev") {
            throw new Error("Soft compaction mode must be off, heuristic, or jev");
        }
        if (
            !Number.isFinite(soft.triggerRatio) ||
            soft.triggerRatio <= 0 ||
            soft.triggerRatio > 1
        ) {
            throw new Error(
                "Soft compaction triggerRatio must be between 0 (exclusive) and 1 (inclusive)",
            );
        }
        if (
            !Number.isFinite(soft.maxPostMaskRatio) ||
            soft.maxPostMaskRatio <= 0 ||
            soft.maxPostMaskRatio >= 1
        ) {
            throw new Error("Soft compaction maxPostMaskRatio must be between 0 and 1, exclusive");
        }
        if (!Number.isSafeInteger(soft.minChars) || soft.minChars < 0) {
            throw new Error("Soft compaction minChars must be a non-negative integer");
        }
        if (
            !Number.isFinite(soft.dropThreshold) ||
            soft.dropThreshold < 0 ||
            soft.dropThreshold > 1
        ) {
            throw new Error("Soft compaction dropThreshold must be between 0 and 1, inclusive");
        }
        if (!Number.isSafeInteger(soft.keepRecentTokens) || soft.keepRecentTokens < 0) {
            throw new Error("Soft compaction keepRecentTokens must be a non-negative integer");
        }
        if (!Number.isSafeInteger(soft.minReclaimTokens) || soft.minReclaimTokens < 0) {
            throw new Error("Soft compaction minReclaimTokens must be a non-negative integer");
        }
        if (!Number.isSafeInteger(soft.maxConsecutivePasses) || soft.maxConsecutivePasses < 1) {
            throw new Error("Soft compaction maxConsecutivePasses must be a positive integer");
        }
        if (soft.mode === "jev") {
            if (
                soft.classifier &&
                (!soft.classifier.provider.trim() || !soft.classifier.id.trim())
            ) {
                throw new Error("Classifier reference must contain a provider and model id");
            }
            if (
                !Number.isSafeInteger(soft.concurrency) ||
                soft.concurrency < 1 ||
                soft.concurrency > MAX_CLASSIFIER_CONCURRENCY
            ) {
                throw new Error(
                    `Classifier concurrency must be an integer from 1 to ${MAX_CLASSIFIER_CONCURRENCY}`,
                );
            }
        }
    }
}
