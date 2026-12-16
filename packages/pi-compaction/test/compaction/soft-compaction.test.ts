import test from "node:test";
import assert from "node:assert/strict";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
    ClassifierContext,
    ClassifierModel,
    ClassifierResult,
    Usage,
} from "@earendil-works/pi-ai";
import type {
    ExtensionContext,
    ProjectedSessionEntry,
    SessionEntry,
    TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import type { SoftCompactionOptions } from "../../src/options.ts";
import {
    SOFT_COMPACTION_ENTRY_TYPE,
    SOFT_MASK_HEADER,
    formatMaskedToolStub,
    parseSoftCompactionRecord,
    planSoftCompaction,
    type SoftCompactionRecord,
} from "../../src/soft-compaction.ts";
import {
    assistantText,
    assistantToolCall,
    image,
    policy,
    toolResult,
    toolResultBlocks,
    user,
} from "../harness/fixtures.ts";

function softOptions(overrides: Partial<SoftCompactionOptions> = {}): SoftCompactionOptions {
    return {
        mode: "heuristic",
        triggerRatio: 0.85,
        maxPostMaskRatio: 0.5,
        minChars: 1_500,
        dropThreshold: 0.6,
        keepRecentTokens: 10,
        minReclaimTokens: 100,
        maxConsecutivePasses: 2,
        classifier: null,
        concurrency: 2,
        ...overrides,
    };
}

function projected(id: string, message: AgentMessage): ProjectedSessionEntry {
    return {
        sourceEntry: { id, type: "message" } as SessionEntry,
        messages: [message],
    } as ProjectedSessionEntry;
}

function buildTurnContext(options: {
    entries: ProjectedSessionEntry[];
    contextWindow?: number;
    usageTokens?: number | null;
    branchEntries?: SessionEntry[];
    classify?: (
        model: ClassifierModel<string>,
        request: ClassifierContext,
    ) => Promise<ClassifierResult>;
}) {
    const captured: ClassifierContext[] = [];
    const classifier: ClassifierModel<string> = {
        id: "jev-soft",
        provider: "provider",
        contextWindow: 64_000,
    } as ClassifierModel<string>;
    const ctx = {
        model:
            options.contextWindow === 0
                ? undefined
                : { provider: "p", id: "m", contextWindow: options.contextWindow ?? 1_000 },
        getContextUsage: () =>
            options.contextWindow === 0
                ? undefined
                : {
                      tokens: options.usageTokens === undefined ? 900 : options.usageTokens,
                      contextWindow: options.contextWindow ?? 1_000,
                      percent: 90,
                  },
        sessionManager: {
            getBranch: () => options.branchEntries ?? [],
        },
        modelRegistry: {
            getAvailableOfType: async () => [classifier],
            find: () => classifier,
            classify: async (model: ClassifierModel<string>, request: ClassifierContext) => {
                captured.push(structuredClone(request));
                if (options.classify) return options.classify(model, request);
                return {
                    api: "generic-classifier",
                    provider: model.provider,
                    model: model.id,
                    timestamp: 0,
                    stopReason: "stop",
                    answers: { safeToDrop: { type: "bool", probability: 1 } },
                } as ClassifierResult;
            },
        },
    } as unknown as ExtensionContext;
    return { ctx, captured, classifier };
}

function turnEvent(
    entries: ProjectedSessionEntry[],
    overrides: Partial<TurnEndEvent> = {},
): TurnEndEvent {
    const last = entries.at(-1)!;
    return {
        type: "turn_end",
        turnIndex: 1,
        message: last.messages[0]!,
        toolResults: [],
        messageEntryId: last.sourceEntry.id,
        toolResultEntryIds: [],
        outcome: "completed",
        continue: false,
        entries: [],
        context: {
            contextEntries: entries,
            contextMessages: entries.flatMap((e) => e.messages),
            llmMessages: [],
            pendingMessages: [],
            canContinue: false,
        },
        ...overrides,
    } as unknown as TurnEndEvent;
}

test("formatMaskedToolStub prioritizes target keys, counts chars/lines, collapses whitespace, and deduplicates identical head/tail", () => {
    const prioritized = formatMaskedToolStub(
        "read",
        {
            url: "https://example.com",
            query: "q",
            pattern: "pat",
            command: "echo hi",
            path: "src/  app.ts\n",
        },
        "  alpha   beta\ngamma\ndelta  ",
    );
    assert.ok(prioritized.startsWith(`${SOFT_MASK_HEADER} read (src/ app.ts)`));
    assert.ok(prioritized.includes("28 chars, 3 lines omitted"));
    assert.ok(prioritized.includes("Head: alpha beta gamma delta"));
    assert.ok(!prioritized.includes("Tail:"), "identical head and tail must not duplicate");

    const commandTarget = formatMaskedToolStub("bash", { command: "npm test" }, "");
    assert.ok(commandTarget.includes("bash (npm test) — 0 chars, 0 lines omitted"));
    assert.ok(!commandTarget.includes("Head:"));

    const patternTarget = formatMaskedToolStub("grep", { pattern: "TODO" }, "x");
    assert.ok(patternTarget.includes("grep (TODO)"));

    const queryTarget = formatMaskedToolStub("search", { query: "abc" }, "x");
    assert.ok(queryTarget.includes("search (abc)"));

    const urlTarget = formatMaskedToolStub("fetch", { url: "https://lune.dev" }, "x");
    assert.ok(urlTarget.includes("fetch (https://lune.dev)"));

    const fallbackTarget = formatMaskedToolStub(
        "custom",
        {},
        `${"HEAD ".repeat(100)}${"TAIL ".repeat(100)}`,
    );
    assert.ok(fallbackTarget.includes("custom ((no target))"));
    assert.ok(fallbackTarget.includes("\nHead: HEAD"));
    assert.ok(fallbackTarget.includes("\nTail: "));
    assert.ok(fallbackTarget.includes("TAIL"));
});

test("parseSoftCompactionRecord accepts valid records and rejects malformed inputs", () => {
    const heuristic: SoftCompactionRecord = {
        version: 1,
        mode: "heuristic",
        maskedCalls: 2,
        keptCandidates: 0,
        protectedCalls: 1,
        tokensBefore: 170_000,
        tokensAfter: 70_000,
        reclaimedTokens: 100_000,
        triggerTokens: 170_000,
        passNumber: 1,
    };
    assert.deepEqual(parseSoftCompactionRecord(heuristic), heuristic);

    const jev: SoftCompactionRecord = {
        ...heuristic,
        mode: "jev",
        model: "provider/jev-latest",
        keptCandidates: 3,
        passNumber: 2,
        usage: [
            {
                input: 10,
                output: 5,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 15,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
        ],
    };
    assert.deepEqual(parseSoftCompactionRecord(jev), jev);

    const badVariants: unknown[] = [
        null,
        undefined,
        "soft",
        { ...heuristic, version: 2 },
        { ...heuristic, mode: "off" },
        { ...heuristic, model: 123 },
        { ...heuristic, maskedCalls: -1 },
        { ...heuristic, keptCandidates: 1.5 },
        { ...heuristic, protectedCalls: undefined },
        { ...heuristic, tokensBefore: Number.MAX_SAFE_INTEGER + 1 },
        { ...heuristic, tokensAfter: Number.NaN },
        { ...heuristic, reclaimedTokens: -5 },
        { ...heuristic, triggerTokens: "100" },
        { ...heuristic, passNumber: 0 },
        { ...heuristic, passNumber: -1 },
    ];
    for (const variant of badVariants) {
        assert.throws(() => parseSoftCompactionRecord(variant), {
            message: "Malformed soft compaction record",
        });
    }
    assert.equal(SOFT_COMPACTION_ENTRY_TYPE, "lune-compaction-soft");
});

test("planSoftCompaction reports every skip reason cleanly", async () => {
    const entries = [
        projected("u1", user("start")),
        projected("c1", assistantToolCall("r1", "read", { path: "a.ts" })),
        projected("r1", toolResult("r1", "read", "A".repeat(2_000))),
        projected("a1", assistantText("T".repeat(100))),
    ];
    const event = turnEvent(entries);
    const { ctx } = buildTurnContext({ entries, contextWindow: 1_000, usageTokens: 900 });

    const disabled = await planSoftCompaction(
        event,
        ctx,
        softOptions({ mode: "off" }),
        policy(),
        0,
        new AbortController().signal,
    );
    assert.deepEqual(disabled, { applied: false, reason: "disabled", drafts: [] });

    const breaker = await planSoftCompaction(
        event,
        ctx,
        softOptions({ maxConsecutivePasses: 2 }),
        policy(),
        2,
        new AbortController().signal,
    );
    assert.deepEqual(breaker, { applied: false, reason: "circuit-breaker", drafts: [] });

    const noWindow = buildTurnContext({ entries, contextWindow: 0 });
    assert.deepEqual(
        await planSoftCompaction(
            event,
            noWindow.ctx,
            softOptions(),
            policy(),
            0,
            new AbortController().signal,
        ),
        { applied: false, reason: "below-threshold", drafts: [] },
    );

    const belowUsage = buildTurnContext({ entries, contextWindow: 10_000, usageTokens: 1_000 });
    assert.deepEqual(
        await planSoftCompaction(
            event,
            belowUsage.ctx,
            softOptions(),
            policy(),
            0,
            new AbortController().signal,
        ),
        { applied: false, reason: "below-threshold", drafts: [] },
    );

    const noCandidatesEntries = [
        projected("u1", user("start")),
        projected("a1", assistantText("short")),
    ];
    const noCand = buildTurnContext({
        entries: noCandidatesEntries,
        contextWindow: 1_000,
        usageTokens: 900,
    });
    assert.deepEqual(
        await planSoftCompaction(
            turnEvent(noCandidatesEntries),
            noCand.ctx,
            softOptions(),
            policy(),
            0,
            new AbortController().signal,
        ),
        { applied: false, reason: "no-candidates", drafts: [] },
    );

    const highMinReclaim = await planSoftCompaction(
        event,
        ctx,
        softOptions({ minReclaimTokens: 50_000 }),
        policy(),
        0,
        new AbortController().signal,
    );
    assert.deepEqual(highMinReclaim, {
        applied: false,
        reason: "insufficient-reclaim",
        drafts: [],
    });

    const highRemaining = buildTurnContext({ entries, contextWindow: 1_000, usageTokens: 950 });
    const aboveWatermark = await planSoftCompaction(
        event,
        highRemaining.ctx,
        softOptions({ maxPostMaskRatio: 0.1 }),
        policy(),
        0,
        new AbortController().signal,
    );
    assert.deepEqual(aboveWatermark, {
        applied: false,
        reason: "above-post-watermark",
        drafts: [],
    });
});

test("planSoftCompaction protects recent tail, current turn, edited/masked entries, errors, media, non-deletable, nested, failure signals, and short results", async () => {
    const longBody = "X".repeat(4_000);
    const entries: ProjectedSessionEntry[] = [
        projected("u1", user("start")),
        // Already edited via branch entry after latest compaction -> skipped, not counted as protected.
        projected("c-branch-edited", assistantToolCall("be", "read", { path: "be.ts" })),
        projected("r-branch-edited", toolResult("be", "read", longBody)),
        // Already edited via current turn event.entries -> skipped, not counted as protected.
        projected("c-event-edited", assistantToolCall("ee", "read", { path: "ee.ts" })),
        projected("r-event-edited", toolResult("ee", "read", longBody)),
        // Already masked stub -> skipped, not counted as protected.
        projected("c-masked", assistantToolCall("ms", "read", { path: "ms.ts" })),
        projected("r-masked", toolResult("ms", "read", `${SOFT_MASK_HEADER} read (ms.ts)]`)),
        // Error result -> protectedCalls + 1
        projected("c-err", assistantToolCall("err", "read", { path: "err.ts" })),
        projected("r-err", toolResult("err", "read", longBody, { isError: true })),
        // Non-text media result -> protectedCalls + 1
        projected("c-media", assistantToolCall("med", "read", { path: "img.png" })),
        projected(
            "r-media",
            toolResultBlocks("med", "read", [{ type: "text", text: longBody }, image()]),
        ),
        // Non-deletable tool -> protectedCalls + 1
        projected("c-write", assistantToolCall("wr", "write", { path: "out.ts" })),
        projected("r-write", toolResult("wr", "write", longBody)),
        // Unsafe nested calls -> protectedCalls + 1
        projected("c-nested", assistantToolCall("nst", "codemode", {})),
        projected("r-nested", {
            ...toolResult("nst", "codemode", longBody),
            nestedCalls: { complete: false, calls: [] },
        } as AgentMessage),
        // Non-isError execution failure signal -> protectedCalls + 1
        projected("c-fail", assistantToolCall("sh", "bash", { command: "npm test" })),
        projected("r-fail", toolResult("sh", "bash", `${longBody}\nCommand exited with code 1`)),
        // Below minChars -> skipped, not counted as protected
        projected("c-short", assistantToolCall("shrt", "read", { path: "s.ts" })),
        projected("r-short", toolResult("shrt", "read", "short")),
        // Eligible candidate -> masked!
        projected("c-ok", assistantToolCall("ok", "read", { path: "ok.ts" })),
        projected("r-ok", toolResult("ok", "read", "X".repeat(20_000))),
        // Current turn result -> protected by currentTurnIds
        projected("c-cur", assistantToolCall("cur", "read", { path: "cur.ts" })),
        projected("r-cur", toolResult("cur", "read", longBody)),
        // Recent tail -> protected by keepRecentTokens
        projected("a-tail", assistantText("Z".repeat(500))),
    ];

    const branchEntries = [
        { type: "compaction", id: "cmp-1" },
        { type: "context_edit", id: "ce-1", targetId: "r-branch-edited" },
    ] as unknown as SessionEntry[];

    const event = turnEvent(entries, {
        messageEntryId: "a-tail",
        toolResultEntryIds: ["r-cur"],
        entries: [
            {
                type: "context_edit",
                targetId: "r-event-edited",
                replacement: { content: "already edited" },
            },
        ],
    });

    const { ctx } = buildTurnContext({
        entries,
        branchEntries,
        contextWindow: 14_000,
        usageTokens: 14_000,
    });
    const result = await planSoftCompaction(
        event,
        ctx,
        softOptions({
            mode: "heuristic",
            keepRecentTokens: 100,
            minReclaimTokens: 100,
            maxPostMaskRatio: 0.9,
        }),
        policy({ deletableTools: ["read", "codemode", "bash"] }),
        0,
        new AbortController().signal,
    );

    assert.equal(result.applied, true, `unexpected skip reason: ${result.reason}`);
    assert.deepEqual(
        result.drafts.map((d) => d.targetId),
        ["r-ok"],
    );
    assert.equal(result.record?.mode, "heuristic");
    assert.equal(result.record?.model, undefined);
    assert.equal(result.record?.maskedCalls, 1);
    assert.equal(result.record?.keptCandidates, 0);
    assert.equal(result.record?.protectedCalls, 5);
    assert.equal(result.record?.passNumber, 1);
});

test("planSoftCompaction jev mode sends bounded excerpts, filters by dropThreshold, preserves overflows, and records usage", async () => {
    const hugeBody = `HEAD_MARKER_${"A".repeat(3_000)}${"B".repeat(3_000)}_TAIL_MARKER`;
    const dropBody = "DROP_ME ".repeat(400);
    const overflowBody = "OVERFLOW ".repeat(300);
    const entries: ProjectedSessionEntry[] = [
        projected("u1", user("analyze files")),
        projected("c1", assistantToolCall("id-drop", "read", { path: "drop.ts" })),
        projected("r1", toolResult("id-drop", "read", dropBody)),
        projected("c2", assistantToolCall("id-keep", "read", { path: "keep.ts" })),
        projected("r2", toolResult("id-keep", "read", hugeBody)),
        projected("c3", assistantToolCall("id-ovf", "read", { path: "ovf.ts" })),
        projected("r3", toolResult("id-ovf", "read", overflowBody)),
        projected("a1", assistantText("summary of turn")),
        projected("u2", user("current request")),
        projected("a-tail", assistantText("Z".repeat(100))),
    ];
    const sampleUsage: Usage = {
        input: 25,
        output: 5,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 30,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const { ctx, captured } = buildTurnContext({
        entries,
        contextWindow: 10_000,
        usageTokens: 9_000,
        classify: async (_model, request) => {
            const text = String(request.state.result);
            if (text.startsWith("DROP_ME")) {
                return {
                    api: "generic-classifier",
                    provider: "provider",
                    model: "jev-soft",
                    timestamp: 0,
                    stopReason: "stop",
                    answers: { safeToDrop: { type: "bool", probability: 0.6 } },
                    usage: sampleUsage,
                } as ClassifierResult;
            }
            if (text.startsWith("HEAD_MARKER_")) {
                return {
                    api: "generic-classifier",
                    provider: "provider",
                    model: "jev-soft",
                    timestamp: 0,
                    stopReason: "stop",
                    answers: { safeToDrop: { type: "bool", probability: 0.59 } },
                    usage: sampleUsage,
                } as ClassifierResult;
            }
            return {
                api: "generic-classifier",
                provider: "provider",
                model: "jev-soft",
                timestamp: 0,
                stopReason: "error",
                errorMessage: "HTTP 400: max_tokens_exceeded",
                answers: {},
            } as ClassifierResult;
        },
    });

    const result = await planSoftCompaction(
        turnEvent(entries),
        ctx,
        softOptions({
            mode: "jev",
            dropThreshold: 0.6,
            keepRecentTokens: 10,
            minReclaimTokens: 100,
            maxPostMaskRatio: 0.99,
        }),
        policy({ deletableTools: ["read"] }),
        1,
        new AbortController().signal,
    );

    assert.equal(captured.length, 3);
    const hugeRequestText = String(captured[1]!.state.result);
    assert.ok(hugeRequestText.length <= 4_000);
    assert.ok(hugeRequestText.startsWith("HEAD_MARKER_"));
    assert.ok(hugeRequestText.endsWith("_TAIL_MARKER"));
    assert.ok(hugeRequestText.includes("chars omitted"));
    assert.equal(captured[0]!.state.originatingRequest, "analyze files");
    assert.equal(captured[0]!.state.currentRequest, "current request");
    assert.equal(captured[0]!.state.sameTurnOutcome, "summary of turn");

    assert.equal(result.applied, true);
    assert.deepEqual(
        result.drafts.map((d) => d.targetId),
        ["r1"],
    );
    assert.equal(result.record?.mode, "jev");
    assert.equal(result.record?.model, "provider/jev-soft");
    assert.equal(result.record?.maskedCalls, 1);
    assert.equal(result.record?.keptCandidates, 2);
    assert.equal(result.record?.passNumber, 2);
    assert.deepEqual(result.record?.usage, [sampleUsage, sampleUsage]);
});

test("planSoftCompaction aborts promptly when given an already-aborted signal", async () => {
    const abort = new AbortController();
    abort.abort(new DOMException("cancelled", "AbortError"));
    const entries = [projected("u1", user("start"))];
    const { ctx } = buildTurnContext({ entries });
    await assert.rejects(
        planSoftCompaction(turnEvent(entries), ctx, softOptions(), policy(), 0, abort.signal),
        { name: "AbortError" },
    );
});

test("planSoftCompaction falls back to getContextUsage().contextWindow when virtual ctx.model reports 0", async () => {
    const entries = [
        projected("u1", user("start")),
        projected("c1", assistantToolCall("r1", "read", { path: "big.ts" })),
        projected("r1", toolResult("r1", "read", "X".repeat(20_000))),
        projected("a-tail", assistantText("Z".repeat(100))),
    ];
    const { ctx } = buildTurnContext({
        entries,
        contextWindow: 10_000,
        usageTokens: 9_000,
    });
    // Pi virtual models expose contextWindow: 0 on ctx.model while getContextUsage() holds the resolved window.
    (ctx as { model: { contextWindow: number } }).model = {
        ...ctx.model!,
        contextWindow: 0,
    };

    const result = await planSoftCompaction(
        turnEvent(entries),
        ctx,
        softOptions({
            mode: "heuristic",
            triggerRatio: 0.85,
            maxPostMaskRatio: 0.5,
            keepRecentTokens: 10,
            minReclaimTokens: 100,
        }),
        policy(),
        0,
        new AbortController().signal,
    );

    assert.equal(result.applied, true, `unexpected skip reason: ${result.reason}`);
    assert.deepEqual(
        result.drafts.map((d) => d.targetId),
        ["r1"],
    );
    assert.equal(result.record?.triggerTokens, 8_500);
});
