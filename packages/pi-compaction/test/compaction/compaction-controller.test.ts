import test from "node:test";
import assert from "node:assert/strict";
import {
    createAssistantMessageEventStream,
    type AssistantMessage,
    type AssistantMessageEventStream,
    type Model,
} from "@earendil-works/pi-ai";
import type {
    ExtensionAPI,
    ExtensionContext,
    SessionBeforeCompactEvent,
    SessionEntry,
    TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import {
    CompactionController,
    composeSummaryInstructions,
    mergePriorExtensionFileOps,
    type CompactionRunUpdate,
} from "../../src/compaction-controller.ts";
import { ANTI_ELONGATION_INSTRUCTIONS, type CompactionOptions } from "../../src/options.ts";
import { SOFT_COMPACTION_ENTRY_TYPE } from "../../src/soft-compaction.ts";
import { createReviewNotice } from "../../src/ui/review-notice.ts";
import {
    emptyProjection,
    assistantText,
    assistantToolCall,
    policy,
    toolResult,
    user,
    ZERO_USAGE,
} from "../harness/fixtures.ts";
import { createControllerHarness, hangingStream } from "../harness/lifecycle-host.ts";
import { recordWidgets } from "../harness/widget-ui.ts";

function summaryModel(id: string, reasoning = false): Model<string> {
    return {
        id,
        name: id,
        api: "faux",
        provider: "lune-summary",
        baseUrl: "http://localhost:0",
        input: ["text"],
        reasoning,
        contextWindow: 200_000,
        maxTokens: 8_192,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    } as unknown as Model<string>;
}

function summaryResponse(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        api: "faux",
        provider: "lune-summary",
        model: "summary-A",
        usage: ZERO_USAGE,
        stopReason: "stop",
        timestamp: Date.now(),
    };
}

function resolvedStream(message: AssistantMessage): AssistantMessageEventStream {
    const stream = createAssistantMessageEventStream();
    stream.push({ type: "done", reason: "stop", message });
    stream.end(message);
    return stream;
}

function config(overrides: Partial<CompactionOptions> = {}): CompactionOptions {
    return {
        summaryModel: { provider: "lune-summary", id: "summary-A" },
        summaryThinkingLevel: "off",
        policy: policy(),
        jev: { enabled: false },
        ...overrides,
    };
}

function splitEvent(signal: AbortSignal): SessionBeforeCompactEvent {
    return {
        type: "session_before_compact",
        preparation: {
            firstKeptEntryId: "keep-1",
            messagesToSummarize: [user("prior history")],
            turnPrefixMessages: [user("current turn prefix")],
            isSplitTurn: true,
            tokensBefore: 100,
            fileOps: {
                read: new Set<string>(),
                edited: new Set<string>(),
                written: new Set<string>(),
            },
            settings: { enabled: true, reserveTokens: 4_096, keepRecentTokens: 100 },
        },
        branchEntries: [],
        reason: "manual",
        willRetry: false,
        signal,
    } as never;
}

/** Resolve once the provider request has entered `streamSimple`, so no timing sleep is needed. */
function enteredGate(): { promise: Promise<void>; enter: () => void } {
    let enter!: () => void;
    const promise = new Promise<void>((resolve) => {
        enter = resolve;
    });
    return { promise, enter };
}

test("controller: a pending summary has no plugin timeout and a late result cannot commit after caller cancellation", async (t) => {
    // Pi owns cancellation, so elapsed time alone must leave an in-flight provider request pending.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const gate = enteredGate();
    const { stream, resolve } = hangingStream();
    const providerResult = stream.result();
    let requestSignal: AbortSignal | undefined;
    const harness = createControllerHarness({
        configuration: () => config(),
        registry: {
            models: [summaryModel("summary-A")],
            streamSimple: (_model, _context, options) => {
                requestSignal = options?.signal;
                gate.enter();
                return stream;
            },
        },
    });
    const abort = new AbortController();
    const promise = harness.controller.beforeCompact(splitEvent(abort.signal), harness.ctx);
    await gate.promise;
    assert.ok(requestSignal, "the summary request must receive Pi's combined cancellation signal");

    t.mock.timers.tick(120_001);
    assert.equal(
        requestSignal.aborted,
        false,
        "elapsed time must not create a plugin-owned deadline",
    );
    assert.equal(harness.controller.getRun()?.stage, "summarizing");

    const requestAborted = new Promise<void>((resolve) =>
        requestSignal!.addEventListener("abort", () => resolve(), { once: true }),
    );
    abort.abort();
    await requestAborted;
    resolve(summaryResponse("late summary"));
    await providerResult;
    const result = await promise;
    assert.equal(result.cancel, true);
    assert.equal(harness.controller.getRun()?.stage, "cancelled");
    assert.equal(harness.controller.getRun()?.error, undefined);
    assert.equal(
        harness.controller.getRun()?.summary,
        undefined,
        "a late response must not become a checkpoint",
    );
});

test("controller: a generation change cancels a pending operation and a late result is not committed", async () => {
    // A provider response from the previous generation must never revive a retired checkpoint.
    const gate = enteredGate();
    const { stream, resolve } = hangingStream();
    const harness = createControllerHarness({
        configuration: () => config(),
        registry: {
            models: [summaryModel("summary-A")],
            streamSimple: () => {
                gate.enter();
                return stream;
            },
        },
    });
    const promise = harness.controller.beforeCompact(
        splitEvent(new AbortController().signal),
        harness.ctx,
    );
    await gate.promise;
    await harness.emit("session_before_switch");
    // A late provider result must not flip a retired operation back to a committed checkpoint.
    resolve(summaryResponse("late checkpoint"));
    const result = await promise;
    assert.equal(result.cancel, true);
    const run = harness.controller.getRun();
    assert.equal(run?.stage, "cancelled");
    assert.equal(run?.summary, undefined);
});

test("controller: session_shutdown cancels a pending operation", async () => {
    // A provider that settles after Pi shuts down must not revive the cancelled run.
    const gate = enteredGate();
    const pending = hangingStream();
    const harness = createControllerHarness({
        configuration: () => config(),
        registry: {
            models: [summaryModel("summary-A")],
            streamSimple: () => {
                gate.enter();
                return pending.stream;
            },
        },
    });
    const promise = harness.controller.beforeCompact(
        splitEvent(new AbortController().signal),
        harness.ctx,
    );
    await gate.promise;
    await harness.emit("session_shutdown");
    pending.resolve(summaryResponse("late shutdown response"));
    const result = await promise;
    assert.equal(result.cancel, true);
    assert.equal(harness.controller.getRun()?.stage, "cancelled");
});

test("controller: a leaf change discards a late result instead of committing it", async () => {
    // A checkpoint is valid only for the exact branch leaf captured when compaction began.
    const gate = enteredGate();
    const { stream, resolve } = hangingStream();
    const harness = createControllerHarness({
        configuration: () => config(),
        registry: {
            models: [summaryModel("summary-A")],
            streamSimple: () => {
                gate.enter();
                return stream;
            },
        },
    });
    const promise = harness.controller.beforeCompact(
        splitEvent(new AbortController().signal),
        harness.ctx,
    );
    await gate.promise;
    harness.session.leafId = "leaf-2";
    resolve(summaryResponse("checkpoint for another leaf"));
    const result = await promise;
    assert.equal(result.cancel, true);
    const run = harness.controller.getRun();
    assert.equal(run?.stage, "cancelled");
    assert.equal(run?.summary, undefined);
});

test("controller: configuration is frozen once per operation, including across a split-turn's two requests", async () => {
    // Pi clamps saved max to high for this model, while settings edits apply only to the next compact.
    const requests: { model: string; reasoning: unknown }[] = [];
    let reads = 0;
    let live = config({
        summaryModel: { provider: "lune-summary", id: "summary-A" },
        summaryThinkingLevel: "max",
        policy: policy({ deleteThreshold: 0.05 }),
    });
    const harness = createControllerHarness({
        configuration: () => {
            reads++;
            return live;
        },
        registry: {
            models: [summaryModel("summary-A", true), summaryModel("summary-B", true)],
            streamSimple: (model, _context, options) => {
                requests.push({ model: model.id, reasoning: options?.reasoning });
                // Reconfigure the source after the first request has entered, as a host would on reload.
                if (requests.length === 1)
                    live = config({
                        summaryModel: { provider: "lune-summary", id: "summary-B" },
                        summaryThinkingLevel: "medium",
                        policy: policy({ deleteThreshold: 0.1 }),
                    });
                return resolvedStream(summaryResponse("checkpoint"));
            },
        },
    });

    const first = await harness.controller.beforeCompact(
        splitEvent(new AbortController().signal),
        harness.ctx,
    );
    assert.ok(first.compaction, "the split-turn operation must produce a checkpoint");
    assert.equal(requests.length, 2, "a split turn issues a history and a turn-prefix request");
    assert.deepEqual(
        requests.map((request) => request.model),
        ["summary-A", "summary-A"],
        "the frozen model must serve both requests",
    );
    assert.deepEqual(
        requests.map((request) => request.reasoning),
        ["high", "high"],
        "the frozen thinking level must serve both requests",
    );
    assert.equal(reads, 1, "the configuration getter is read once per operation");
    const details = (
        first.compaction!.details as {
            luneCompaction: {
                summaryModel: { id: string };
                summaryThinkingLevel: string;
                policyVersion: string;
            };
        }
    ).luneCompaction;
    assert.equal(details.summaryModel.id, "summary-A");
    assert.equal(details.summaryThinkingLevel, "high");
    assert.equal(details.policyVersion, "lune-jev-v5");

    // Confirm Pi's commit so a second operation can start, then observe the new configuration is read.
    await harness.emit(
        "session_compact",
        {
            compactionEntry: {
                summary: first.compaction!.summary,
                details: first.compaction!.details,
            },
        },
        harness.ctx,
    );
    assert.equal(harness.controller.getRun()?.stage, "complete");

    requests.length = 0;
    const second = await harness.controller.beforeCompact(
        splitEvent(new AbortController().signal),
        harness.ctx,
    );
    assert.ok(second.compaction);
    assert.deepEqual(
        requests.map((request) => request.model),
        ["summary-B", "summary-B"],
        "the next operation reads the new configuration",
    );
    assert.deepEqual(
        requests.map((request) => request.reasoning),
        ["medium", "medium"],
    );
    assert.equal(reads, 2);
    assert.equal(
        (second.compaction!.details as { luneCompaction: { policyVersion: string } }).luneCompaction
            .policyVersion,
        "lune-jev-v5",
    );
});

test("composeSummaryInstructions appends anti-elongation guidance only when preserveFailureSignals is true", () => {
    assert.equal(composeSummaryInstructions(undefined, true), ANTI_ELONGATION_INSTRUCTIONS);
    assert.equal(composeSummaryInstructions("   \n ", true), ANTI_ELONGATION_INSTRUCTIONS);
    assert.equal(
        composeSummaryInstructions("Focus on auth", true),
        `Focus on auth\n\n${ANTI_ELONGATION_INSTRUCTIONS}`,
    );
    assert.equal(composeSummaryInstructions(undefined, false), undefined);
    assert.equal(composeSummaryInstructions("Focus on auth", false), "Focus on auth");
});

test("mergePriorExtensionFileOps clones sets and merges fromHook compaction readFiles/modifiedFiles", () => {
    const originalRead = new Set(["current-read.ts"]);
    const originalWritten = new Set(["current-written.ts"]);
    const originalEdited = new Set(["read-then-edited.ts"]);
    const preparation = {
        firstKeptEntryId: "k1",
        messagesToSummarize: [],
        turnPrefixMessages: [],
        isSplitTurn: false,
        tokensBefore: 100,
        fileOps: {
            read: originalRead,
            written: originalWritten,
            edited: originalEdited,
        },
        settings: { enabled: true, reserveTokens: 4_096, keepRecentTokens: 100 },
    } as unknown as SessionBeforeCompactEvent["preparation"];

    const priorHookEntry = {
        type: "compaction",
        id: "c1",
        parentId: null,
        timestamp: new Date().toISOString(),
        summary: "prior",
        firstKeptEntryId: "k0",
        tokensBefore: 50,
        fromHook: true,
        details: {
            readFiles: ["prior-read.ts", "read-then-edited.ts", "", "   ", 42],
            modifiedFiles: ["prior-edited.ts", " ", null],
        },
    } as unknown as SessionEntry;

    const ctx = {
        sessionManager: {
            buildSessionProjection: () => ({
                entries: [{ sourceEntry: priorHookEntry, messages: [user("prior")] }],
                messages: [user("prior")],
            }),
        },
    } as unknown as ExtensionContext;

    const merged = mergePriorExtensionFileOps(preparation, [priorHookEntry], ctx);
    assert.notStrictEqual(merged.fileOps.read, originalRead);
    assert.notStrictEqual(merged.fileOps.written, originalWritten);
    assert.notStrictEqual(merged.fileOps.edited, originalEdited);
    assert.deepEqual([...originalRead], ["current-read.ts"]);
    assert.deepEqual([...merged.fileOps.read].sort(), [
        "current-read.ts",
        "prior-read.ts",
        "read-then-edited.ts",
    ]);
    assert.deepEqual([...merged.fileOps.edited].sort(), ["prior-edited.ts", "read-then-edited.ts"]);
    assert.deepEqual([...merged.fileOps.written], ["current-written.ts"]);

    // Non-hook entries are ignored, found on the branch when the projection holds no checkpoint.
    const nativeEntry = { ...priorHookEntry, fromHook: false } as unknown as SessionEntry;
    const unprojectedCtx = {
        sessionManager: { buildSessionProjection: emptyProjection },
    } as unknown as ExtensionContext;
    const unmerged = mergePriorExtensionFileOps(preparation, [nativeEntry], unprojectedCtx);
    assert.deepEqual([...unmerged.fileOps.read], ["current-read.ts"]);
    assert.deepEqual([...unmerged.fileOps.edited], ["read-then-edited.ts"]);
});

test("controller: beforeCompact records preserveFailureSignals and propagates instructions", async () => {
    const prompts: string[] = [];
    for (const preserveFailureSignals of [true, false]) {
        prompts.length = 0;
        const harness = createControllerHarness({
            configuration: () => config({ preserveFailureSignals }),
            registry: {
                models: [summaryModel("summary-A")],
                streamSimple: (_model, context) => {
                    prompts.push(JSON.stringify(context));
                    return resolvedStream(summaryResponse("ok"));
                },
            },
        });
        const event = {
            ...splitEvent(new AbortController().signal),
            customInstructions: "USER_FOCUS",
        };
        const result = await harness.controller.beforeCompact(event, harness.ctx);
        assert.ok(result.compaction);
        const luneDetails = (
            result.compaction.details as {
                luneCompaction: { preserveFailureSignals: boolean };
            }
        ).luneCompaction;
        assert.equal(luneDetails.preserveFailureSignals, preserveFailureSignals);
        assert.ok(prompts.every((p) => p.includes("USER_FOCUS")));
        assert.equal(
            prompts.every((p) => p.includes("Preserve failure signals verbatim")),
            preserveFailureSignals,
        );
    }
});

function errorStream(stopReason: "error" | "aborted" | "length", errorMessage?: string) {
    const message: AssistantMessage = {
        role: "assistant",
        content: [],
        api: "faux",
        provider: "lune-summary",
        model: "summary-A",
        usage: ZERO_USAGE,
        stopReason,
        ...(errorMessage ? { errorMessage } : {}),
        timestamp: Date.now(),
    };
    const stream = createAssistantMessageEventStream();
    stream.end(message);
    return stream;
}

function singleEvent(signal: AbortSignal): SessionBeforeCompactEvent {
    return {
        ...splitEvent(signal),
        preparation: {
            ...splitEvent(signal).preparation,
            turnPrefixMessages: [],
            isSplitTurn: false,
        },
    } as never;
}

function retryHarness(
    configuration: () => CompactionOptions,
    streamSimple: (
        model: Model<string>,
        context: unknown,
        options: unknown,
    ) => AssistantMessageEventStream,
) {
    const handlers = new Map<string, Array<(...args: never[]) => unknown>>();
    const pi = {
        on: (event: string, handler: (...args: never[]) => unknown) => {
            handlers.set(event, [...(handlers.get(event) ?? []), handler]);
            return () => undefined;
        },
    } as unknown as ExtensionAPI;
    const notifications: { text: string; type?: string }[] = [];
    const updates: (CompactionRunUpdate | undefined)[] = [];
    const ctx = {
        hasUI: true,
        ui: { notify: (text: string, type?: string) => notifications.push({ text, type }) },
        sessionManager: {
            getSessionId: () => "session-1",
            getLeafId: () => "leaf-1",
            buildSessionProjection: emptyProjection,
        },
        modelRegistry: {
            find: () => summaryModel("summary-A"),
            streamSimple,
        },
    } as unknown as ExtensionContext;
    const controller = new CompactionController(pi, configuration, {
        onRunChange: (update) => updates.push(update),
    });
    return { controller, ctx, updates, notifications, handlers };
}

test("controller: transient summary errors retry via compact(), report retry progress, record retryAttempts, and clear notice", async () => {
    let calls = 0;
    const harness = retryHarness(
        () =>
            config({
                summaryRetry: { enabled: true, maxRetries: 2, baseDelayMs: 1, maxAgentDelayMs: 10 },
            }),
        () => {
            calls++;
            if (calls === 1) return errorStream("error", "503 Service Unavailable: terminated");
            return resolvedStream(summaryResponse("## Goal\nrecovered summary"));
        },
    );

    const result = await harness.controller.beforeCompact(
        singleEvent(new AbortController().signal),
        harness.ctx,
    );
    assert.ok(result.compaction);
    assert.equal(calls, 2);
    const lune = (result.compaction.details as { luneCompaction: { retryAttempts?: number } })
        .luneCompaction;
    assert.equal(lune.retryAttempts, 1);
    assert.deepEqual(
        harness.updates.map((u) =>
            u
                ? {
                      stage: u.stage,
                      attempt: u.retryAttempt,
                      max: u.retryMaxAttempts,
                      err: u.retryError,
                  }
                : undefined,
        ),
        [
            undefined,
            {
                stage: "summarizing",
                attempt: 1,
                max: 2,
                err: "503 Service Unavailable: terminated",
            },
            undefined,
        ],
    );
});

test("controller: aborted, length, and empty summary responses do not retry", async (t) => {
    t.mock.method(console, "error", () => undefined);
    const scenarios = [
        {
            name: "aborted",
            stream: () => errorStream("aborted", "Aborted"),
        },
        {
            name: "length",
            stream: () => errorStream("length"),
        },
        {
            name: "empty",
            stream: () => resolvedStream(summaryResponse("   \n  ")),
        },
    ];
    for (const scenario of scenarios) {
        let calls = 0;
        const harness = retryHarness(
            () =>
                config({
                    summaryRetry: {
                        enabled: true,
                        maxRetries: 2,
                        baseDelayMs: 1,
                        maxAgentDelayMs: 10,
                    },
                }),
            () => {
                calls++;
                return scenario.stream();
            },
        );
        const result = await harness.controller.beforeCompact(
            singleEvent(new AbortController().signal),
            harness.ctx,
        );
        assert.equal(result.cancel, true, scenario.name);
        assert.equal(calls, 1, `${scenario.name} must not retry`);
    }
});

test("controller: exhausting summary retries clears the progress notice and cancels", async (t) => {
    t.mock.method(console, "error", () => undefined);
    let calls = 0;
    const widgets = recordWidgets();
    const handlers = new Map<string, Array<(...args: never[]) => unknown>>();
    const pi = {
        on: (event: string, handler: (...args: never[]) => unknown) => {
            handlers.set(event, [...(handlers.get(event) ?? []), handler]);
            return () => undefined;
        },
        registerEntryRenderer: () => undefined,
        appendEntry: () => undefined,
    } as unknown as ExtensionAPI;
    const notifications: { text: string; type?: string }[] = [];
    const ctx = {
        hasUI: true,
        ui: {
            notify: (text: string, type?: string) => notifications.push({ text, type }),
            setWidget: widgets.setWidget,
        },
        sessionManager: {
            getSessionId: () => "session-1",
            getLeafId: () => "leaf-1",
            buildSessionProjection: emptyProjection,
        },
        modelRegistry: {
            find: () => summaryModel("summary-A"),
            streamSimple: () => {
                calls++;
                return errorStream("error", "HTTP 503 Service Unavailable");
            },
        },
    } as unknown as ExtensionContext;
    const controller = new CompactionController(
        pi,
        () =>
            config({
                summaryRetry: { enabled: true, maxRetries: 2, baseDelayMs: 1, maxAgentDelayMs: 10 },
            }),
        { onRunChange: createReviewNotice(pi) },
    );

    const result = await controller.beforeCompact(singleEvent(new AbortController().signal), ctx);
    assert.equal(result.cancel, true);
    assert.equal(calls, 3);
    assert.equal(controller.getRun()?.stage, "failed");
    assert.equal(
        widgets.calls.some((call) => call.content !== undefined),
        true,
    );
    assert.equal(widgets.calls.at(-1)?.content, undefined);
    assert.equal(widgets.component(), undefined);
    assert.equal(notifications.at(-1)?.type, "error");
});

function softTurnHarness(options: {
    configuration: () => CompactionOptions | null;
    classify?: () => Promise<unknown>;
    contextWindow?: number;
    usageTokens?: number;
    hasUI?: boolean;
    notify?: (text: string, type?: string) => void;
}) {
    const handlers = new Map<string, Array<(...args: never[]) => unknown>>();
    const pi = {
        on: (event: string, handler: (...args: never[]) => unknown) => {
            handlers.set(event, [...(handlers.get(event) ?? []), handler]);
            return () => undefined;
        },
    } as unknown as ExtensionAPI;
    const notifications: { text: string; type?: string }[] = [];
    const branchEntries: SessionEntry[] = [];
    const ctx = {
        hasUI: options.hasUI ?? true,
        ui: {
            notify:
                options.notify ??
                ((text: string, type?: string) => notifications.push({ text, type })),
        },
        model: {
            provider: "lune-summary",
            id: "summary-A",
            contextWindow: options.contextWindow ?? 1_000,
        },
        getContextUsage: () => ({
            tokens: options.usageTokens ?? 900,
            contextWindow: options.contextWindow ?? 1_000,
            percent: 90,
        }),
        sessionManager: {
            getSessionId: () => "session-1",
            getLeafId: () => "leaf-1",
            getBranch: () => branchEntries,
            buildSessionProjection: emptyProjection,
        },
        modelRegistry: {
            find: () => summaryModel("summary-A"),
            getAvailableOfType: async () => [{ id: "clf", provider: "p", contextWindow: 64_000 }],
            classify: options.classify,
            streamSimple: () => resolvedStream(summaryResponse("ok")),
        },
    } as unknown as ExtensionContext;
    const controller = new CompactionController(pi, options.configuration);
    const emit = async (eventName: string, ...args: unknown[]) => {
        let last: unknown;
        for (const handler of handlers.get(eventName) ?? []) {
            last = await (handler as (...values: unknown[]) => unknown)(...args);
        }
        return last;
    };
    return { controller, ctx, notifications, branchEntries, emit };
}

function softTurnEvent(
    outcome: TurnEndEvent["outcome"] = "completed",
    bigBody = "X".repeat(3_500),
): TurnEndEvent {
    const u1 = user("start");
    const c1 = assistantToolCall("c1", "read", { path: "big.ts" });
    const r1 = toolResult("c1", "read", bigBody);
    const a1 = assistantText("done".padEnd(60, "."));
    const currentTurnMsg = assistantText("latest turn".padEnd(60, "."));
    return {
        type: "turn_end",
        turnIndex: 1,
        message: currentTurnMsg,
        toolResults: [],
        messageEntryId: "e-latest",
        toolResultEntryIds: [],
        outcome,
        continue: false,
        entries: [{ type: "custom", customType: "existing", data: 1 }],
        context: {
            contextEntries: [
                { sourceEntry: { id: "e0", type: "message" }, messages: [u1] },
                { sourceEntry: { id: "e1", type: "message" }, messages: [c1] },
                { sourceEntry: { id: "e2", type: "message" }, messages: [r1] },
                { sourceEntry: { id: "e3", type: "message" }, messages: [a1] },
                { sourceEntry: { id: "e-latest", type: "message" }, messages: [currentTurnMsg] },
            ],
            contextMessages: [u1, c1, r1, a1, currentTurnMsg],
            llmMessages: [],
            pendingMessages: [],
            canContinue: false,
        },
    } as unknown as TurnEndEvent;
}

test("controller.onTurnEnd applies Tier-1 edits, respects circuit breaker, and resets on lifecycle events", async () => {
    const softConfig = (): CompactionOptions =>
        config({
            softCompaction: {
                mode: "heuristic",
                triggerRatio: 0.85,
                maxPostMaskRatio: 0.5,
                minChars: 1_500,
                dropThreshold: 0.6,
                keepRecentTokens: 10,
                minReclaimTokens: 100,
                maxConsecutivePasses: 1,
                classifier: null,
                concurrency: 2,
            },
        });
    const harness = softTurnHarness({
        configuration: softConfig,
        contextWindow: 1_000,
        usageTokens: 900,
    });

    // Skips non-completed turn outcomes.
    const abortedRes = await harness.emit("turn_end", softTurnEvent("aborted"), harness.ctx);
    assert.equal(abortedRes, undefined);

    // First completed pass emits existing entries + context_edit + soft compaction record.
    const first = (await harness.emit("turn_end", softTurnEvent("completed"), harness.ctx)) as {
        entries: Array<{ type: string; customType?: string; targetId?: string; data?: unknown }>;
    };
    assert.ok(first);
    assert.equal(first.entries[0]!.type, "custom");
    assert.equal(first.entries[0]!.customType, "existing");
    assert.equal(first.entries[1]!.type, "context_edit");
    assert.equal(first.entries[1]!.targetId, "e2");
    assert.equal(first.entries[2]!.customType, SOFT_COMPACTION_ENTRY_TYPE);
    assert.equal((first.entries[2]!.data as { passNumber: number }).passNumber, 1);

    // Circuit breaker blocks a second consecutive pass (maxConsecutivePasses === 1).
    const blocked = await harness.emit("turn_end", softTurnEvent("completed"), harness.ctx);
    assert.equal(blocked, undefined);

    // session_compact resets consecutiveSoftPasses.
    await harness.emit("session_compact", { compactionEntry: {} }, harness.ctx);
    const afterReset = (await harness.emit(
        "turn_end",
        softTurnEvent("completed"),
        harness.ctx,
    )) as { entries: unknown[] };
    assert.ok(afterReset);

    // session_start and session_before_switch also reset consecutiveSoftPasses.
    await harness.emit("session_start", {}, harness.ctx);
    assert.ok(await harness.emit("turn_end", softTurnEvent("completed"), harness.ctx));
    await harness.emit("session_before_switch", {}, harness.ctx);
    assert.ok(await harness.emit("turn_end", softTurnEvent("completed"), harness.ctx));
});

test("controller.onTurnEnd skips when off/null and warns without partial edits on classifier failure", async (t) => {
    const error = t.mock.method(console, "error", () => undefined);
    const warn = t.mock.method(console, "warn", () => undefined);
    const offHarness = softTurnHarness({ configuration: () => config() });
    assert.equal(
        await offHarness.emit("turn_end", softTurnEvent("completed"), offHarness.ctx),
        undefined,
    );

    const nullHarness = softTurnHarness({ configuration: () => null });
    assert.equal(
        await nullHarness.emit("turn_end", softTurnEvent("completed"), nullHarness.ctx),
        undefined,
    );

    const errHarness = softTurnHarness({
        configuration: () =>
            config({
                softCompaction: {
                    mode: "jev",
                    triggerRatio: 0.85,
                    maxPostMaskRatio: 0.5,
                    minChars: 1_500,
                    dropThreshold: 0.6,
                    keepRecentTokens: 10,
                    minReclaimTokens: 100,
                    maxConsecutivePasses: 2,
                    classifier: null,
                    concurrency: 2,
                },
            }),
        classify: async () => {
            throw new Error("classifier down");
        },
    });
    const result = await errHarness.emit("turn_end", softTurnEvent("completed"), errHarness.ctx);
    assert.equal(result, undefined);
    assert.equal(error.mock.callCount(), 0);
    assert.equal(warn.mock.callCount(), 0);
    assert.equal(errHarness.notifications.length, 1);
    assert.equal(errHarness.notifications[0]!.type, "warning");
    assert.match(errHarness.notifications[0]!.text, /classifier down/);
});

test("controller.onTurnEnd falls back to console.warn on failure when UI is absent or notify throws", async (t) => {
    const error = t.mock.method(console, "error", () => undefined);
    const warn = t.mock.method(console, "warn", () => undefined);
    const softJevConfig = (): CompactionOptions =>
        config({
            softCompaction: {
                mode: "jev",
                triggerRatio: 0.85,
                maxPostMaskRatio: 0.5,
                minChars: 1_500,
                dropThreshold: 0.6,
                keepRecentTokens: 10,
                minReclaimTokens: 100,
                maxConsecutivePasses: 2,
                classifier: null,
                concurrency: 2,
            },
        });

    for (const scenario of [
        { name: "headless", hasUI: false },
        {
            name: "broken notify",
            hasUI: true,
            notify: () => {
                throw new Error("notify sink retired");
            },
        },
    ]) {
        error.mock.resetCalls();
        warn.mock.resetCalls();
        const errHarness = softTurnHarness({
            hasUI: scenario.hasUI,
            notify: scenario.notify,
            configuration: softJevConfig,
            classify: async () => {
                throw new Error("classifier down");
            },
        });
        const result = await errHarness.emit(
            "turn_end",
            softTurnEvent("completed"),
            errHarness.ctx,
        );
        assert.equal(result, undefined, scenario.name);
        assert.equal(warn.mock.callCount(), 1, scenario.name);
        assert.equal(error.mock.callCount(), 0, scenario.name);
    }
});

test("controller.onTurnEnd suppresses console.warn on soft compaction classifier retry when UI is active and logs when headless", async (t) => {
    const error = t.mock.method(console, "error", () => undefined);
    const warn = t.mock.method(console, "warn", () => undefined);
    const softJevConfig = (): CompactionOptions =>
        config({
            softCompaction: {
                mode: "jev",
                triggerRatio: 0.85,
                maxPostMaskRatio: 0.9,
                minChars: 1_500,
                dropThreshold: 0.6,
                keepRecentTokens: 10,
                minReclaimTokens: 100,
                maxConsecutivePasses: 2,
                classifier: null,
                concurrency: 2,
            },
        });

    for (const hasUI of [true, false]) {
        error.mock.resetCalls();
        warn.mock.resetCalls();
        let attempts = 0;
        const harness = softTurnHarness({
            hasUI,
            configuration: softJevConfig,
            classify: async () => {
                attempts++;
                if (attempts === 1) {
                    throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
                }
                return {
                    api: "generic-classifier",
                    provider: "provider",
                    model: "clf",
                    timestamp: 0,
                    stopReason: "stop",
                    answers: { safeToDrop: { type: "bool", probability: 1 } },
                };
            },
        });

        const result = (await harness.emit("turn_end", softTurnEvent("completed"), harness.ctx)) as
            | { entries: unknown[] }
            | undefined;
        assert.ok(result, `hasUI=${hasUI} must succeed after transient retry`);
        assert.equal(attempts, 2);
        assert.equal(error.mock.callCount(), 0);
        if (hasUI) {
            assert.equal(warn.mock.callCount(), 0);
        } else {
            assert.equal(warn.mock.callCount(), 1);
            assert.match(
                String(warn.mock.calls[0]!.arguments[0]),
                /Classifier transport retry 1\/2 in 500ms: read ECONNRESET/,
            );
        }
    }
});

test("controller: retiring session during summary retry backoff prevents onRetryFinished from republishing notice", async () => {
    for (const jevEnabled of [true, false]) {
        const widgets = recordWidgets();
        const updates: (CompactionRunUpdate | undefined)[] = [];
        const handlers = new Map<string, Array<(...args: never[]) => unknown>>();
        const pi = {
            on: (event: string, handler: (...args: never[]) => unknown) => {
                handlers.set(event, [...(handlers.get(event) ?? []), handler]);
                return () => undefined;
            },
            registerEntryRenderer: () => undefined,
            appendEntry: () => undefined,
        } as unknown as ExtensionAPI;

        let markScheduled!: () => void;
        const retryScheduled = new Promise<void>((resolve) => {
            markScheduled = resolve;
        });

        const notice = createReviewNotice(pi);
        const controller = new CompactionController(
            pi,
            () =>
                config({
                    summaryRetry: {
                        enabled: true,
                        maxRetries: 2,
                        baseDelayMs: 200,
                        maxAgentDelayMs: 1_000,
                    },
                    jev: jevEnabled
                        ? {
                              enabled: true,
                              model: { provider: "provider", id: "clf" },
                              concurrency: 2,
                              minResultChars: 0,
                          }
                        : { enabled: false },
                }),
            {
                onRunChange: (update, listenerCtx) => {
                    updates.push(update);
                    notice(update, listenerCtx);
                    if (update?.retryAttempt === 1) markScheduled();
                },
            },
        );

        const r1 = toolResult("r1", "read", "X".repeat(600));
        const msgHistory = [user("inspect"), assistantToolCall("r1", "read", {}), r1];
        const entries = [...msgHistory, user("keep")].map((message, index) => ({
            sourceEntry: { id: `e${index}`, type: "message" },
            messages: [message],
        }));

        const ctx = {
            hasUI: true,
            ui: { notify: () => undefined, setWidget: widgets.setWidget },
            sessionManager: {
                getSessionId: () => "session-1",
                getLeafId: () => "leaf-1",
                buildSessionProjection: () => ({
                    entries,
                    messages: entries.flatMap((e) => e.messages),
                }),
            },
            modelRegistry: {
                find: () => summaryModel("summary-A"),
                getAvailableOfType: async () => [
                    { id: "clf", provider: "provider", contextWindow: 64_000 },
                ],
                classify: async () => ({
                    api: "generic-classifier",
                    provider: "provider",
                    model: "clf",
                    timestamp: 0,
                    stopReason: "stop",
                    answers: { safeToDrop: { type: "bool", probability: 1 } },
                }),
                streamSimple: () => errorStream("error", "503 Service Unavailable"),
            },
        } as unknown as ExtensionContext;

        const event = {
            type: "session_before_compact",
            preparation: {
                firstKeptEntryId: "e3",
                messagesToSummarize: msgHistory,
                turnPrefixMessages: [],
                isSplitTurn: false,
                tokensBefore: 100,
                fileOps: {
                    read: new Set<string>(),
                    edited: new Set<string>(),
                    written: new Set<string>(),
                },
                settings: { enabled: true, reserveTokens: 4_096, keepRecentTokens: 100 },
            },
            branchEntries: [],
            reason: "manual",
            willRetry: false,
            signal: new AbortController().signal,
        } as unknown as SessionBeforeCompactEvent;

        const pending = controller.beforeCompact(event, ctx);
        await retryScheduled;
        const beforeRetire = updates.length;
        for (const handler of handlers.get("session_before_switch") ?? []) {
            await (handler as (ev: unknown, c: ExtensionContext) => unknown)({}, ctx);
        }
        const result = await pending;
        assert.equal(result.cancel, true);
        assert.deepEqual(
            updates.slice(beforeRetire),
            [undefined],
            `jev=${jevEnabled}: no spurious publish after retire`,
        );
        assert.equal(widgets.component(), undefined);
        if (jevEnabled) {
            assert.equal(widgets.calls.at(-1)?.content, undefined);
        }
    }
});

test("controller: classifier retries during beforeCompact update retry state and clear on finish, warning only when headless", async (t) => {
    const warn = t.mock.method(console, "warn", () => undefined);
    const error = t.mock.method(console, "error", () => undefined);

    for (const hasUI of [true, false]) {
        warn.mock.resetCalls();
        error.mock.resetCalls();
        let attempts = 0;
        const updates: (CompactionRunUpdate | undefined)[] = [];
        const runSnapshotsDuringRetry: {
            retryAttempt?: number;
            retryMaxAttempts?: number;
            retryError?: string;
        }[] = [];
        const pi = {
            on: () => () => undefined,
        } as unknown as ExtensionAPI;

        const controller = new CompactionController(
            pi,
            () =>
                config({
                    jev: {
                        enabled: true,
                        model: { provider: "provider", id: "clf" },
                        concurrency: 2,
                        minResultChars: 0,
                    },
                }),
            {
                onRunChange: (update) => {
                    updates.push(update);
                    if (update?.retryAttempt !== undefined) {
                        const snapshot = controller.getRun();
                        runSnapshotsDuringRetry.push({
                            retryAttempt: snapshot?.retryAttempt,
                            retryMaxAttempts: snapshot?.retryMaxAttempts,
                            retryError: snapshot?.retryError,
                        });
                    }
                },
            },
        );

        const r1 = toolResult("r1", "read", "X".repeat(600));
        const msgHistory = [user("inspect"), assistantToolCall("r1", "read", {}), r1];
        const entries = [...msgHistory, user("keep")].map((message, index) => ({
            sourceEntry: { id: `e${index}`, type: "message" },
            messages: [message],
        }));

        const ctx = {
            hasUI,
            ui: { notify: () => undefined },
            sessionManager: {
                getSessionId: () => "session-1",
                getLeafId: () => "leaf-1",
                buildSessionProjection: () => ({
                    entries,
                    messages: entries.flatMap((e) => e.messages),
                }),
            },
            modelRegistry: {
                find: () => summaryModel("summary-A"),
                getAvailableOfType: async () => [
                    { id: "clf", provider: "provider", contextWindow: 64_000 },
                ],
                classify: async () => {
                    attempts++;
                    if (attempts === 1) {
                        throw Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" });
                    }
                    return {
                        api: "generic-classifier",
                        provider: "provider",
                        model: "clf",
                        timestamp: 0,
                        stopReason: "stop",
                        answers: { safeToDrop: { type: "bool", probability: 1 } },
                    };
                },
                streamSimple: () => resolvedStream(summaryResponse("## Goal\nrecovered")),
            },
        } as unknown as ExtensionContext;

        const event = {
            type: "session_before_compact",
            preparation: {
                firstKeptEntryId: "e3",
                messagesToSummarize: msgHistory,
                turnPrefixMessages: [],
                isSplitTurn: false,
                tokensBefore: 100,
                fileOps: {
                    read: new Set<string>(),
                    edited: new Set<string>(),
                    written: new Set<string>(),
                },
                settings: { enabled: true, reserveTokens: 4_096, keepRecentTokens: 100 },
            },
            branchEntries: [],
            reason: "manual",
            willRetry: false,
            signal: new AbortController().signal,
        } as unknown as SessionBeforeCompactEvent;

        const result = await controller.beforeCompact(event, ctx);
        assert.ok(result.compaction, `hasUI=${hasUI}`);
        assert.equal(attempts, 2);
        assert.deepEqual(runSnapshotsDuringRetry, [
            { retryAttempt: 1, retryMaxAttempts: 2, retryError: "read ECONNRESET" },
        ]);

        const retryUpdateIndex = updates.findIndex(
            (u) => u?.stage === "chunks" && u.retryAttempt === 1,
        );
        assert.ok(retryUpdateIndex >= 0, `hasUI=${hasUI} must publish retry update`);
        const clearedUpdate = updates[retryUpdateIndex + 1];
        assert.equal(clearedUpdate?.stage, "chunks");
        assert.equal(clearedUpdate?.retryAttempt, undefined);
        assert.equal(clearedUpdate?.retryMaxAttempts, undefined);
        assert.equal(clearedUpdate?.retryError, undefined);

        const finalRun = controller.getRun();
        assert.equal(finalRun?.retryAttempt, undefined);
        assert.equal(finalRun?.retryMaxAttempts, undefined);
        assert.equal(finalRun?.retryError, undefined);

        assert.equal(error.mock.callCount(), 0);
        if (hasUI) {
            assert.equal(warn.mock.callCount(), 0);
        } else {
            assert.equal(warn.mock.callCount(), 1);
            assert.match(
                String(warn.mock.calls[0]!.arguments[0]),
                /Classifier transport retry 1\/2 in 500ms: read ECONNRESET/,
            );
        }
    }
});

test("controller: compaction failure reports via ui.notify without console output when UI is active, and falls back to console.error when headless or notify throws", async (t) => {
    const error = t.mock.method(console, "error", () => undefined);
    const warn = t.mock.method(console, "warn", () => undefined);

    const runFailure = async (options: {
        hasUI: boolean;
        notify?: (text: string, type?: string) => void;
    }) => {
        const notifications: { text: string; type?: string }[] = [];
        const pi = { on: () => () => undefined } as unknown as ExtensionAPI;
        const controller = new CompactionController(pi, () => config());
        const ctx = {
            hasUI: options.hasUI,
            ui: {
                notify:
                    options.notify ??
                    ((text: string, type?: string) => notifications.push({ text, type })),
            },
            sessionManager: {
                getSessionId: () => "session-1",
                getLeafId: () => "leaf-1",
                buildSessionProjection: emptyProjection,
            },
            modelRegistry: { find: () => undefined },
        } as unknown as ExtensionContext;

        const result = await controller.beforeCompact(
            singleEvent(new AbortController().signal),
            ctx,
        );
        assert.equal(result.cancel, true);
        return notifications;
    };

    // Active UI: reports via ui.notify without console.error/warn.
    const activeNotifications = await runFailure({ hasUI: true });
    assert.equal(error.mock.callCount(), 0);
    assert.equal(warn.mock.callCount(), 0);
    assert.equal(activeNotifications.length, 1);
    assert.equal(activeNotifications[0]!.type, "error");
    assert.match(activeNotifications[0]!.text, /is not registered/);

    // Headless: falls back to console.error.
    error.mock.resetCalls();
    warn.mock.resetCalls();
    const headlessNotifications = await runFailure({ hasUI: false });
    assert.deepEqual(headlessNotifications, []);
    assert.equal(error.mock.callCount(), 1);
    assert.equal(warn.mock.callCount(), 0);

    // Broken UI sink: notify throws -> falls back to console.error.
    error.mock.resetCalls();
    warn.mock.resetCalls();
    await runFailure({
        hasUI: true,
        notify: () => {
            throw new Error("notify sink retired");
        },
    });
    assert.equal(error.mock.callCount(), 1);
    assert.equal(warn.mock.callCount(), 0);
});
