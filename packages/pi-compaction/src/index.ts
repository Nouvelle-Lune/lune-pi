import type { ExtensionAPI, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { CompactionController } from "./compaction-controller.ts";
import type { ConfigurationProvider } from "./options.ts";
import { createReviewNotice } from "./ui/review-notice.ts";

export type {
    CompactionController,
    CompactionRun,
    CompactionRunListener,
    CompactionRunUpdate,
    CompactionStage,
} from "./compaction-controller.ts";
export { composeSummaryInstructions, mergePriorExtensionFileOps } from "./compaction-controller.ts";
export {
    ANTI_ELONGATION_INSTRUCTIONS,
    DEFAULT_CLASSIFIER_CONCURRENCY,
    DEFAULT_COMPACTION_POLICY,
    DEFAULT_MIN_RESULT_CHARS,
    DEFAULT_SOFT_COMPACTION_OPTIONS,
    DEFAULT_SUMMARY_MAX_RETRIES,
    DEFAULT_SUMMARY_RETRY,
    MAX_SUMMARY_RETRIES,
} from "./options.ts";
export type {
    CompactionOptions,
    CompactionPolicy,
    ConfigurationProvider,
    JevOptions,
    SoftCompactionMode,
    SoftCompactionOptions,
} from "./options.ts";
export {
    SOFT_COMPACTION_ENTRY_TYPE,
    SOFT_MASK_HEADER,
    formatMaskedToolStub,
    parseSoftCompactionRecord,
    planSoftCompaction,
} from "./soft-compaction.ts";
export type {
    SoftCompactionPlanResult,
    SoftCompactionRecord,
    SoftCompactionSkipReason,
} from "./soft-compaction.ts";
export type { ProtectedTool, ResultChunk } from "./tool-review/candidates.ts";
export type { BudgetFallback, ChunkDecision, ToolReviewReport } from "./tool-review/review.ts";

export function installCompaction(
    pi: ExtensionAPI,
    getConfiguration: ConfigurationProvider,
): CompactionController {
    return new CompactionController(pi, getConfiguration, { onRunChange: createReviewNotice(pi) });
}

/** Embedded consumers own configuration; the standalone Pi entry uses Core settings. */
export function createCompactionExtension(
    getConfiguration: ConfigurationProvider,
): ExtensionFactory {
    return (pi) => {
        installCompaction(pi, getConfiguration);
    };
}
