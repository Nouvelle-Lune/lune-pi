import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
    contentText,
    type ClassifierContext,
    type JsonObject,
    type Usage,
} from "@earendil-works/pi-ai";
import {
    estimateTokens,
    type ContextEditEntryDraft,
    type ExtensionContext,
    type ProjectedSessionEntry,
    type TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import type { CompactionPolicy, SoftCompactionMode, SoftCompactionOptions } from "./options.ts";
import { formatClassifierRetryMessage } from "./reporting.ts";
import { hasExecutionFailureSignal } from "./tool-review/candidates.ts";
import {
    isClassifierOverflow,
    resolveClassifier,
    runRequests,
} from "./tool-review/classification.ts";
import { SAFE_TO_DROP_QUESTION } from "./tool-review/review.ts";

export const SOFT_COMPACTION_ENTRY_TYPE = "lune-compaction-soft";
export const SOFT_MASK_HEADER = "[lune-soft-compact masked toolResult:";

export interface SoftCompactionRecord {
    readonly version: 1;
    readonly mode: Exclude<SoftCompactionMode, "off">;
    readonly model?: string;
    readonly maskedCalls: number;
    readonly keptCandidates: number;
    readonly protectedCalls: number;
    readonly tokensBefore: number;
    readonly tokensAfter: number;
    readonly reclaimedTokens: number;
    readonly triggerTokens: number;
    readonly passNumber: number;
    readonly usage?: readonly Usage[];
}

export type SoftCompactionSkipReason =
    | "disabled"
    | "circuit-breaker"
    | "below-threshold"
    | "no-candidates"
    | "insufficient-reclaim"
    | "above-post-watermark";

export interface SoftCompactionPlanResult {
    readonly applied: boolean;
    readonly reason?: SoftCompactionSkipReason;
    readonly drafts: readonly ContextEditEntryDraft[];
    readonly record?: SoftCompactionRecord;
}

interface SoftCandidate {
    readonly targetId: string;
    readonly entryIndex: number;
    readonly callEntryIndex: number;
    readonly toolName: string;
    readonly arguments: Record<string, unknown>;
    readonly rawText: string;
    readonly stub: string;
    readonly reclaimTokens: number;
}

function singleLine(text: string, maxChars: number, fromEnd = false): string {
    const collapsed = text.replace(/\s+/g, " ").trim();
    return fromEnd ? collapsed.slice(-maxChars) : collapsed.slice(0, maxChars);
}

export function formatMaskedToolStub(
    toolName: string,
    args: Record<string, unknown>,
    rawText: string,
): string {
    let target = "(no target)";
    for (const key of ["path", "command", "pattern", "query", "url"]) {
        const value = args[key];
        if (typeof value === "string") {
            target = singleLine(value, 100);
            break;
        }
    }
    const lineCount = rawText.length === 0 ? 0 : rawText.split("\n").length;
    const head = singleLine(rawText.slice(0, 400), 160, false);
    const tail = singleLine(rawText.slice(-400), 120, true);
    const lines = [
        `${SOFT_MASK_HEADER} ${toolName} (${target}) — ${rawText.length} chars, ${lineCount} lines omitted to preserve context budget. Re-run tool if full output is needed.]`,
    ];
    if (head) lines.push(`Head: ${head}`);
    if (tail && tail !== head) lines.push(`Tail: ${tail}`);
    return lines.join("\n");
}

function isNonNegativeInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function parseSoftCompactionRecord(data: unknown): SoftCompactionRecord {
    if (typeof data !== "object" || data === null)
        throw new Error("Malformed soft compaction record");
    const record = data as Record<string, unknown>;
    if (
        record.version !== 1 ||
        (record.mode !== "heuristic" && record.mode !== "jev") ||
        (record.model !== undefined && typeof record.model !== "string") ||
        !isNonNegativeInteger(record.maskedCalls) ||
        !isNonNegativeInteger(record.keptCandidates) ||
        !isNonNegativeInteger(record.protectedCalls) ||
        !isNonNegativeInteger(record.tokensBefore) ||
        !isNonNegativeInteger(record.tokensAfter) ||
        !isNonNegativeInteger(record.reclaimedTokens) ||
        !isNonNegativeInteger(record.triggerTokens) ||
        !isPositiveInteger(record.passNumber)
    ) {
        throw new Error("Malformed soft compaction record");
    }
    return record as unknown as SoftCompactionRecord;
}

function excerpt(text: string, maxChars: number, fromEnd = false): string {
    const characters = Array.from(text);
    return (fromEnd ? characters.slice(-maxChars) : characters.slice(0, maxChars)).join("");
}

function messageText(message: AgentMessage): string {
    if (message.role !== "user" && message.role !== "assistant") return "";
    return contentText(message.content, "\n");
}

function entryTokens(entry: ProjectedSessionEntry): number {
    return entry.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
}

export async function planSoftCompaction(
    event: TurnEndEvent,
    ctx: ExtensionContext,
    options: SoftCompactionOptions,
    policy: CompactionPolicy,
    consecutivePasses: number,
    signal: AbortSignal,
): Promise<SoftCompactionPlanResult> {
    signal.throwIfAborted();
    if (options.mode === "off") return { applied: false, reason: "disabled", drafts: [] };
    if (consecutivePasses >= options.maxConsecutivePasses)
        return { applied: false, reason: "circuit-breaker", drafts: [] };

    const usage = ctx.getContextUsage();
    // Prefer the positive window resolved by getContextUsage(): Pi virtual models report 0 on ctx.model.
    const positiveWindow = (value: number | undefined): number =>
        typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
    const contextWindow =
        positiveWindow(usage?.contextWindow) || positiveWindow(ctx.model?.contextWindow);
    if (contextWindow <= 0) return { applied: false, reason: "below-threshold", drafts: [] };

    const triggerTokens = Math.floor(contextWindow * options.triggerRatio);
    const projectedTokens = event.context.contextEntries.reduce(
        (sum, entry) => sum + entryTokens(entry),
        0,
    );
    const branchEntries = ctx.sessionManager.getBranch();
    const latestCompactionIndex = branchEntries.findLastIndex(
        (entry) => entry.type === "compaction",
    );
    const hasContextEdit =
        branchEntries
            .slice(latestCompactionIndex + 1)
            .some((entry) => entry.type === "context_edit") ||
        event.entries.some((entry) => entry.type === "context_edit");
    let currentTokens = projectedTokens;
    if (
        !hasContextEdit &&
        typeof usage?.tokens === "number" &&
        Number.isFinite(usage.tokens) &&
        usage.tokens > 0
    ) {
        currentTokens = Math.max(usage.tokens, projectedTokens);
    }
    if (currentTokens < triggerTokens)
        return { applied: false, reason: "below-threshold", drafts: [] };

    const entries = event.context.contextEntries;
    let tailCutIndex = 0;
    let accumulated = 0;
    for (let index = entries.length - 1; index >= 0; index--) {
        accumulated += entryTokens(entries[index]!);
        if (accumulated >= options.keepRecentTokens) {
            tailCutIndex = index;
            break;
        }
    }

    const currentTurnIds = new Set<string>([event.messageEntryId, ...event.toolResultEntryIds]);
    const alreadyEditedIds = new Set<string>();
    for (const entry of event.entries) {
        if (entry.type === "context_edit") alreadyEditedIds.add(entry.targetId);
    }
    for (const entry of branchEntries.slice(latestCompactionIndex + 1)) {
        if (entry.type === "context_edit") alreadyEditedIds.add(entry.targetId);
    }

    const calls = new Map<
        string,
        { name: string; arguments: Record<string, unknown>; entryIndex: number }
    >();
    entries.forEach((entry, entryIndex) => {
        for (const message of entry.messages) {
            if (message.role !== "assistant") continue;
            for (const block of message.content) {
                if (block.type !== "toolCall") continue;
                calls.set(block.id, {
                    name: block.name,
                    arguments:
                        block.arguments &&
                        typeof block.arguments === "object" &&
                        !Array.isArray(block.arguments)
                            ? block.arguments
                            : {},
                    entryIndex,
                });
            }
        }
    });

    const candidates: SoftCandidate[] = [];
    let protectedCalls = 0;
    for (let entryIndex = 0; entryIndex < tailCutIndex; entryIndex++) {
        const entry = entries[entryIndex]!;
        if (entry.sourceEntry.type !== "message" || entry.messages.length !== 1) continue;
        const msg = entry.messages[0]!;
        if (msg.role !== "toolResult") continue;
        const targetId = entry.sourceEntry.id;
        if (currentTurnIds.has(targetId) || alreadyEditedIds.has(targetId)) continue;
        if (msg.isError) {
            protectedCalls++;
            continue;
        }
        if (msg.content.some((block) => block.type !== "text")) {
            protectedCalls++;
            continue;
        }
        const rawText = contentText(msg.content, "");
        if (rawText.startsWith(SOFT_MASK_HEADER)) continue;
        if (!policy.deletableTools.includes(msg.toolName)) {
            protectedCalls++;
            continue;
        }
        if (msg.nestedCalls) {
            if (
                !msg.nestedCalls.complete ||
                msg.nestedCalls.calls.some(
                    (c) => c.status !== "ok" || !policy.deletableTools.includes(c.name),
                )
            ) {
                protectedCalls++;
                continue;
            }
        }
        if (hasExecutionFailureSignal(msg.toolName, rawText)) {
            protectedCalls++;
            continue;
        }
        if (rawText.length < options.minChars) continue;
        const args = calls.get(msg.toolCallId)?.arguments ?? {};
        const stub = formatMaskedToolStub(msg.toolName, args, rawText);
        const origTokens = estimateTokens(msg);
        const stubMessage: AgentMessage = {
            ...msg,
            content: [{ type: "text", text: stub }],
        };
        const stubTokens = estimateTokens(stubMessage);
        const reclaimTokens = Math.max(0, origTokens - stubTokens);
        if (reclaimTokens <= 0) continue;
        candidates.push({
            targetId,
            entryIndex,
            callEntryIndex: calls.get(msg.toolCallId)?.entryIndex ?? entryIndex,
            toolName: msg.toolName,
            arguments: args,
            rawText,
            stub,
            reclaimTokens,
        });
    }

    if (candidates.length === 0) return { applied: false, reason: "no-candidates", drafts: [] };

    let selected: readonly SoftCandidate[];
    let keptCandidates: number;
    let classifierModel: string | undefined;
    let usageList: readonly Usage[] | undefined;
    if (options.mode === "heuristic") {
        selected = candidates;
        keptCandidates = 0;
        classifierModel = undefined;
        usageList = undefined;
    } else {
        const classifier = await resolveClassifier(options.classifier, ctx, signal);
        signal.throwIfAborted();

        let currentRequest: string | undefined;
        for (let index = entries.length - 1; index >= 0 && currentRequest === undefined; index--) {
            const messages = entries[index]!.messages;
            for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
                const message = messages[messageIndex]!;
                if (message.role === "user") {
                    currentRequest = excerpt(messageText(message), 2_000);
                    break;
                }
            }
        }

        const requests: ClassifierContext[] = candidates.map((candidate) => {
            let originatingRequest: string | undefined;
            for (let index = candidate.callEntryIndex - 1; index >= 0; index--) {
                const messages = entries[index]!.messages;
                for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex--) {
                    const message = messages[messageIndex]!;
                    if (message.role === "user") {
                        originatingRequest = excerpt(messageText(message), 2_000);
                        break;
                    }
                }
                if (originatingRequest !== undefined) break;
            }

            const outcome: string[] = [];
            let hitUser = false;
            for (
                let index = candidate.entryIndex + 1;
                index < entries.length && !hitUser;
                index++
            ) {
                for (const message of entries[index]!.messages) {
                    if (message.role === "user") {
                        hitUser = true;
                        break;
                    }
                    if (message.role === "assistant") {
                        const text = messageText(message);
                        if (text) outcome.push(text);
                    }
                }
            }
            const sameTurnOutcome =
                outcome.length > 0 ? excerpt(outcome.join("\n"), 2_000, true) : undefined;

            const resultExcerpt =
                candidate.rawText.length <= 4_000
                    ? candidate.rawText
                    : `${candidate.rawText.slice(0, 1_950)}\n[... ${candidate.rawText.length - 3_900} chars omitted ...]\n${candidate.rawText.slice(-1_950)}`;

            const state = {
                ...(originatingRequest ? { originatingRequest } : {}),
                ...(currentRequest ? { currentRequest } : {}),
                toolCall: { name: candidate.toolName, arguments: candidate.arguments },
                ...(sameTurnOutcome ? { sameTurnOutcome } : {}),
                result: resultExcerpt,
            } as JsonObject;

            return {
                state,
                questions: { safeToDrop: SAFE_TO_DROP_QUESTION },
            };
        });

        const results = await runRequests(
            requests,
            (request, reqSignal) =>
                ctx.modelRegistry.classify(classifier, request, {
                    signal: reqSignal,
                    maxRetries: 0,
                }),
            options.concurrency,
            signal,
            () => undefined,
            ctx.hasUI
                ? undefined
                : {
                      onRetryScheduled: (attempt, maxAttempts, delayMs, message) => {
                          console.warn(
                              formatClassifierRetryMessage(attempt, maxAttempts, delayMs, message),
                          );
                      },
                  },
        );
        signal.throwIfAborted();

        selected = candidates.filter((_candidate, index) => {
            const result = results[index]!;
            const answer = result.answers.safeToDrop;
            return (
                !isClassifierOverflow(result) &&
                answer?.type === "bool" &&
                answer.probability >= options.dropThreshold
            );
        });
        keptCandidates = candidates.length - selected.length;
        classifierModel = `${classifier.provider}/${classifier.id}`;
        usageList = results.flatMap((result) => (result.usage ? [result.usage] : []));
    }

    const reclaimedTokens = selected.reduce((sum, item) => sum + item.reclaimTokens, 0);
    if (selected.length === 0 || reclaimedTokens < options.minReclaimTokens)
        return { applied: false, reason: "insufficient-reclaim", drafts: [] };
    const tokensAfter = Math.max(0, currentTokens - reclaimedTokens);
    if (tokensAfter > Math.floor(triggerTokens * options.maxPostMaskRatio))
        return { applied: false, reason: "above-post-watermark", drafts: [] };

    const drafts: ContextEditEntryDraft[] = selected.map((candidate) => ({
        type: "context_edit",
        targetId: candidate.targetId,
        replacement: { content: candidate.stub },
    }));
    return {
        applied: true,
        drafts,
        record: {
            version: 1,
            mode: options.mode,
            ...(classifierModel ? { model: classifierModel } : {}),
            maskedCalls: selected.length,
            keptCandidates,
            protectedCalls,
            tokensBefore: currentTokens,
            tokensAfter,
            reclaimedTokens,
            triggerTokens,
            passNumber: consecutivePasses + 1,
            ...(usageList ? { usage: usageList } : {}),
        },
    };
}
