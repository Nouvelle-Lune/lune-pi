import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { AssistantMessage, StopReason } from "@earendil-works/pi-ai";
import type {
    ExtensionContext,
    MessageEndEvent,
    MessageStartEvent,
    MessageUpdateEvent,
} from "@earendil-works/pi-coding-agent";
import { createDockRegistry } from "@lune_99/pi-lune-extensions-core/dock/host";

import { DockController } from "../../src/dock-controller.ts";
import { DockStatusSource } from "../../src/dock-status.ts";
import {
    FakeDockUi,
    FakeFooterData,
    assistantEnd,
    assistantMessage,
    assistantStart,
    assistantUpdate,
    createCompactionReader,
    createMainEditor,
    createModel,
    createSessionContext,
    createUsage,
    settle,
} from "../harness.ts";

function createSource(options: { model?: ReturnType<typeof createModel> } = {}) {
    const { ctx, session } = createSessionContext();
    if (options.model) session.model = options.model;
    const footerData = new FakeFooterData();
    // The clock shares Pi's request timestamps, which are milliseconds since epoch.
    let clock = 0;
    const source = new DockStatusSource(createCompactionReader().read, () => clock);
    return {
        ctx,
        session,
        source,
        at: (ms: number) => {
            clock = ms;
        },
        tokenSpeed: () => source.collect(ctx, footerData).tokenSpeed,
    };
}

/** A finalized response as Pi's event stream reports it, with the request duration the SDK measured. */
function response(
    output: number,
    durationMs: number | undefined,
    overrides: Partial<AssistantMessage> = {},
    usage: Partial<Parameters<typeof createUsage>[0]> = {},
): AssistantMessage {
    return assistantMessage(createUsage({ ...usage, output }), {
        timestamp: 1000,
        ...(durationMs === undefined ? {} : { durationMs }),
        ...overrides,
    });
}

function endOf(message: AssistantMessage): MessageEndEvent {
    return assistantEnd(message);
}

/**
 * Plays a streamed response: start, one first-token update at `firstTokenAt` (default: the request
 * timestamp), any later updates, then the end.
 */
function stream(
    harness: { source: DockStatusSource; ctx: ExtensionContext; at: (ms: number) => void },
    message: AssistantMessage,
    firstTokenAt: number = message.timestamp,
    laterUpdateAt: number[] = [],
): void {
    const { source, ctx, at } = harness;
    at(message.timestamp);
    source.observeMessage(assistantStart(message), ctx);
    for (const time of [firstTokenAt, ...laterUpdateAt]) {
        at(time);
        source.observeMessage(assistantUpdate(message), ctx);
    }
    source.observeMessage(endOf(message), ctx);
}

function asMessageEvent<T extends MessageStartEvent | MessageUpdateEvent | MessageEndEvent>(event: {
    type: string;
    message: unknown;
}): T {
    return event as unknown as T;
}

describe("dock token speed source", () => {
    it("reports no rate before the first measurement while the assistant response streams", () => {
        const { ctx, source, tokenSpeed } = createSource();
        assert.deepEqual(tokenSpeed(), { tokensPerSecond: undefined, generating: false });

        const started = source.observeMessage(
            assistantStart(assistantMessage(createUsage({ output: 120 }))),
            ctx,
        );
        const startedSpeed = tokenSpeed();

        const updated = source.observeMessage(
            assistantUpdate(assistantMessage(createUsage({ output: 480 }))),
            ctx,
        );
        const updatedSpeed = tokenSpeed();

        assert.deepEqual(
            { started, startedSpeed, updated, updatedSpeed },
            {
                started: true,
                startedSpeed: { tokensPerSecond: undefined, generating: true },
                updated: true,
                updatedSpeed: { tokensPerSecond: undefined, generating: true },
            },
            "partial usage is not a reliable live token count",
        );
    });

    it("measures the decode speed from the tokens after the first one over the streamed window", () => {
        const cases: [number, number, number][] = [
            [501, 2000, 250],
            [101, 10_000, 10],
            [8, 1000, 7],
        ];

        for (const [output, durationMs, expected] of cases) {
            const h = createSource();

            stream(h, response(output, durationMs));

            assert.deepEqual(
                h.tokenSpeed(),
                { tokensPerSecond: expected, generating: false },
                `${output} tokens in ${durationMs}ms`,
            );
        }
    });

    it("reports an unknown rate when the duration or output cannot produce one", () => {
        const cases: [string, AssistantMessage][] = [
            ["no output", response(0, 1000)],
            ["a single token", response(1, 1000)],
            ["no duration", response(100, undefined)],
            ["zero duration", response(100, 0)],
            ["negative duration", response(100, -5)],
            ["non-finite output", response(Number.NaN, 1000)],
        ];

        for (const [name, message] of cases) {
            const h = createSource();

            stream(h, message);

            assert.deepEqual(
                h.tokenSpeed(),
                { tokensPerSecond: undefined, generating: false },
                name,
            );
        }
    });

    it("gives error and aborted responses no rate and keeps the previous one for the selection", () => {
        const stopReasons: StopReason[] = ["error", "aborted"];

        for (const stopReason of stopReasons) {
            const alone = createSource();
            stream(alone, response(501, 1000, { stopReason }));
            const withoutPrevious = alone.tokenSpeed();

            const h = createSource();
            stream(h, response(501, 2000));
            stream(h, response(901, 1000, { stopReason, timestamp: 5000 }));
            const retained = h.tokenSpeed();

            assert.deepEqual(
                { withoutPrevious, retained },
                {
                    withoutPrevious: { tokensPerSecond: undefined, generating: false },
                    retained: { tokensPerSecond: 250, generating: false },
                },
                stopReason,
            );
        }
    });

    it("retains the last measured rate through the next response and an unmeasured end", () => {
        const endings: [string, AssistantMessage][] = [
            ["blank", response(0, 1000, { timestamp: 2000 })],
            ["non-finite", response(Number.NaN, 1000, { timestamp: 2000 })],
            ["cancelled", response(0, undefined, { timestamp: 2000, stopReason: "aborted" })],
        ];

        for (const [name, ending] of endings) {
            const h = createSource();
            const { ctx, source, tokenSpeed } = h;
            stream(h, response(501, 2000, { timestamp: 1000 }));
            h.at(2000);
            source.observeMessage(
                assistantStart(assistantMessage(createUsage({ output: 120 }), { timestamp: 2000 })),
                ctx,
            );
            const whileStarting = tokenSpeed();
            source.observeMessage(
                assistantUpdate(
                    assistantMessage(createUsage({ output: 480 }), { timestamp: 2000 }),
                ),
                ctx,
            );
            const whileStreaming = tokenSpeed();

            source.observeMessage(endOf(ending), ctx);
            const afterEnd = tokenSpeed();

            assert.deepEqual(
                { whileStarting, whileStreaming, afterEnd },
                {
                    whileStarting: { tokensPerSecond: 250, generating: true },
                    whileStreaming: { tokensPerSecond: 250, generating: true },
                    afterEnd: { tokensPerSecond: 250, generating: false },
                },
                name,
            );
        }
    });

    it("replaces the retained rate when the next response has a valid measurement", () => {
        const h = createSource();
        stream(h, response(501, 2000, { timestamp: 1000 }));

        stream(h, response(301, 1000, { timestamp: 2000 }));

        const actual = h.tokenSpeed();
        assert.deepEqual(actual, { tokensPerSecond: 300, generating: false });
    });

    it("does not carry the rate into a response for another selected model", () => {
        const h = createSource();
        const { ctx, session, source, tokenSpeed } = h;
        stream(h, response(501, 2000, { timestamp: 1000 }));
        session.model = createModel({ provider: "anthropic", id: "claude-other" });

        h.at(2000);
        source.observeMessage(
            assistantStart(assistantMessage(createUsage(), { timestamp: 2000 })),
            ctx,
        );
        const whileStarting = tokenSpeed();
        source.observeMessage(assistantUpdate(response(0, 1000, { timestamp: 2000 })), ctx);
        source.observeMessage(endOf(response(0, 1000, { timestamp: 2000 })), ctx);
        const afterEnd = tokenSpeed();

        assert.deepEqual(
            { whileStarting, afterEnd },
            {
                whileStarting: { tokensPerSecond: undefined, generating: true },
                afterEnd: { tokensPerSecond: undefined, generating: false },
            },
        );
    });

    it("keeps the latest rate after the response ends across collected frames", () => {
        const h = createSource();
        stream(h, response(501, 2000));

        const first = h.tokenSpeed();
        const second = h.tokenSpeed();

        assert.deepEqual(first, { tokensPerSecond: 250, generating: false });
        assert.deepEqual(second, first);
    });

    it("ignores events for messages that are not assistant responses", () => {
        const h = createSource();
        const { ctx, source, tokenSpeed } = h;
        const user = { role: "user", content: "hello", timestamp: 0 };
        const toolResult = {
            role: "toolResult",
            toolCallId: "call-1",
            toolName: "shell",
            content: [{ type: "text", text: "ok" }],
            isError: false,
            timestamp: 0,
        };

        const observed = [
            source.observeMessage(asMessageEvent({ type: "message_start", message: user }), ctx),
            source.observeMessage(
                asMessageEvent({ type: "message_update", message: toolResult }),
                ctx,
            ),
            source.observeMessage(asMessageEvent({ type: "message_end", message: user }), ctx),
        ];
        const untouched = tokenSpeed();

        stream(h, response(501, 2000));
        source.observeMessage(asMessageEvent({ type: "message_end", message: user }), ctx);
        const retained = tokenSpeed();

        assert.deepEqual(
            { observed, untouched, retained },
            {
                observed: [false, false, false],
                untouched: { tokensPerSecond: undefined, generating: false },
                retained: { tokensPerSecond: 250, generating: false },
            },
        );
    });

    it("measures the selected virtual model although the response reports a routed physical one", () => {
        const h = createSource({
            model: createModel({ provider: "anthropic", id: "claude-opus-selected" }),
        });
        const { session, tokenSpeed } = h;
        const routed = response(301, 1000, {
            provider: "openai",
            model: "gpt-routed-physical",
        });

        stream(h, routed);

        const measured = tokenSpeed();
        const selected = { provider: session.model?.provider, model: session.model?.id };

        assert.deepEqual(measured, { tokensPerSecond: 300, generating: false });
        assert.deepEqual(selected, { provider: "anthropic", model: "claude-opus-selected" });
    });

    it("hides a rate for a selection that changed during the response", () => {
        const { ctx, session, source, tokenSpeed } = createSource({
            model: createModel({ provider: "anthropic", id: "claude-opus-selected" }),
        });
        const routed = response(300, 1000, {
            provider: "openai",
            model: "gpt-routed-physical",
        });
        source.observeMessage(assistantStart(routed), ctx);
        assert.equal(tokenSpeed().generating, true);

        session.model = createModel({ provider: "anthropic", id: "claude-sonnet-other" });
        const afterManualChange = tokenSpeed();
        source.observeMessage(assistantUpdate(routed), ctx);
        source.observeMessage(endOf(routed), ctx);
        const afterEnd = tokenSpeed();

        assert.deepEqual(
            { afterManualChange, afterEnd },
            {
                afterManualChange: { tokensPerSecond: undefined, generating: false },
                afterEnd: { tokensPerSecond: undefined, generating: false },
            },
            "a later event must not adopt the newly selected model",
        );
    });

    it("hides the rate when the session or the UI owner changes", () => {
        const first = createSource();
        stream(first, response(501, 2000));

        const otherSession = createSessionContext({ ui: first.ctx.ui });
        const otherSessionSpeed = first.source.collect(
            otherSession.ctx,
            new FakeFooterData(),
        ).tokenSpeed;
        const otherUiSpeed = first.source.collect(
            { ...first.ctx, ui: { setStatus: () => undefined } } as unknown as ExtensionContext,
            new FakeFooterData(),
        ).tokenSpeed;

        assert.deepEqual(
            { otherSessionSpeed, otherUiSpeed },
            {
                otherSessionSpeed: { tokensPerSecond: undefined, generating: false },
                otherUiSpeed: { tokensPerSecond: undefined, generating: false },
            },
        );
    });

    it("clears the rate on demand", () => {
        const h = createSource();
        stream(h, response(501, 2000));
        assert.equal(h.tokenSpeed().tokensPerSecond, 250);

        h.source.resetTokenSpeed();

        assert.deepEqual(h.tokenSpeed(), { tokensPerSecond: undefined, generating: false });
    });
});

describe("dock token speed decode window", () => {
    const noRate = { tokensPerSecond: undefined, generating: false };

    it("excludes the time to first token from the window", () => {
        const cases: [string, number, number, number, number][] = [
            // name, first token at, duration, output, expected
            ["first token at the request", 1000, 2000, 501, 250],
            ["first token after a wait", 3000, 4000, 401, 200],
            ["first token at the last moment", 4900, 4000, 11, 100],
        ];

        for (const [name, firstTokenAt, durationMs, output, expected] of cases) {
            const h = createSource();

            stream(h, response(output, durationMs), firstTokenAt);

            assert.deepEqual(
                h.tokenSpeed(),
                { tokensPerSecond: expected, generating: false },
                name,
            );
        }
    });

    it("takes the first token time from the first update only", () => {
        const h = createSource();

        stream(h, response(401, 4000), 3000, [3500, 4500]);

        const actual = h.tokenSpeed();
        assert.deepEqual(actual, { tokensPerSecond: 200, generating: false });
    });

    it("gives no rate to a response whose start was not observed", () => {
        const message = response(501, 2000);
        const cases: [string, (h: ReturnType<typeof createSource>) => void][] = [
            ["end only", (h) => h.source.observeMessage(endOf(message), h.ctx)],
            [
                "update and end",
                (h) => {
                    h.at(1000);
                    h.source.observeMessage(assistantUpdate(message), h.ctx);
                    h.source.observeMessage(endOf(message), h.ctx);
                },
            ],
            [
                "end of another request than the one started",
                (h) => {
                    h.at(1000);
                    h.source.observeMessage(assistantStart(message), h.ctx);
                    h.source.observeMessage(assistantUpdate(message), h.ctx);
                    h.source.observeMessage(endOf(response(501, 2000, { timestamp: 2000 })), h.ctx);
                },
            ],
        ];

        for (const [name, play] of cases) {
            const h = createSource();

            play(h);

            assert.deepEqual(h.tokenSpeed(), noRate, name);
        }
    });

    it("gives no rate to a response that ends before any update", () => {
        const h = createSource();
        const message = response(501, 2000);

        h.at(1000);
        h.source.observeMessage(assistantStart(message), h.ctx);
        h.source.observeMessage(endOf(message), h.ctx);

        assert.deepEqual(h.tokenSpeed(), noRate);
    });

    it("forgets the first token time when a new response starts", () => {
        const h = createSource();
        const first = response(501, 2000);
        const second = response(501, 2000, { timestamp: 5000 });
        stream(h, first);

        // The second response never streams, so the earlier first token must not be reused.
        h.at(5000);
        h.source.observeMessage(assistantStart(second), h.ctx);
        h.source.observeMessage(endOf(second), h.ctx);

        assert.deepEqual(h.tokenSpeed(), { tokensPerSecond: 250, generating: false });
    });

    it("accepts a window of 100 ms and rejects shorter or non-finite ones", () => {
        const cases: [string, number, number | undefined][] = [
            ["99 ms", 99, undefined],
            ["100 ms", 100, 100],
            ["not a number", Number.NaN, undefined],
            ["infinite", Number.POSITIVE_INFINITY, undefined],
        ];

        for (const [name, durationMs, expected] of cases) {
            const h = createSource();

            stream(h, response(11, durationMs));

            assert.deepEqual(
                h.tokenSpeed(),
                { tokensPerSecond: expected, generating: false },
                name,
            );
        }
    });

    it("counts only tokens after the first one", () => {
        const cases: [number, number | undefined][] = [
            [0, undefined],
            [1, undefined],
            [2, 1],
        ];

        for (const [output, expected] of cases) {
            const h = createSource();

            stream(h, response(output, 1000));

            assert.deepEqual(
                h.tokenSpeed(),
                { tokensPerSecond: expected, generating: false },
                `${output} output tokens`,
            );
        }
    });

    it("subtracts reasoning that never streamed from the decoded tokens", () => {
        const thinking = [
            { type: "thinking", thinking: "..." },
            { type: "text", text: "done" },
        ] as AssistantMessage["content"];
        const cases: [
            string,
            number | undefined,
            AssistantMessage["content"] | undefined,
            number | undefined,
        ][] = [
            // name, usage.reasoning, content, expected
            ["hidden reasoning", 300, undefined, 100],
            ["reasoning streamed as a thinking block", 300, thinking, 400],
            ["no reasoning reported", undefined, undefined, 400],
            ["reasoning leaves one token", 400, undefined, undefined],
            ["reasoning exceeds the output", 500, undefined, undefined],
        ];

        for (const [name, reasoning, content, expected] of cases) {
            const h = createSource();
            const message = response(
                401,
                1000,
                content ? { content } : {},
                reasoning === undefined ? {} : { reasoning },
            );

            stream(h, message);

            assert.deepEqual(
                h.tokenSpeed(),
                { tokensPerSecond: expected, generating: false },
                name,
            );
        }
    });
});

function streamThrough(
    controller: DockController,
    ctx: ExtensionContext,
    at: (ms: number) => void,
    message: AssistantMessage,
): void {
    at(message.timestamp);
    controller.observeMessage(assistantStart(message), ctx);
    controller.observeMessage(assistantUpdate(message), ctx);
    controller.observeMessage(endOf(message), ctx);
}

describe("dock controller token speed", () => {
    function attachedController() {
        const editor = createMainEditor();
        const ui = new FakeDockUi(editor);
        const { ctx, session } = createSessionContext({ ui });
        let clock = 0;
        const controller = new DockController(
            createDockRegistry(),
            new DockStatusSource(createCompactionReader().read, () => clock),
        );
        controller.attach(ctx);
        return {
            ui,
            ctx,
            session,
            controller,
            at: (ms: number) => {
                clock = ms;
            },
            tokenSpeed: () => controller.collectStatus()?.tokenSpeed,
        };
    }

    it("accepts assistant events from its own UI and session and requests a redraw", () => {
        const { ui, ctx, controller, at, tokenSpeed } = attachedController();
        const before = ui.tui.renderRequests;
        const message = response(501, 2000);

        at(1000);
        controller.observeMessage(assistantStart(message), ctx);
        const started = tokenSpeed();
        const renders = ui.tui.renderRequests - before;

        controller.observeMessage(assistantUpdate(message), ctx);
        controller.observeMessage(endOf(message), ctx);
        const ended = tokenSpeed();

        assert.deepEqual(
            { started, ended, renders },
            {
                started: { tokensPerSecond: undefined, generating: true },
                ended: { tokensPerSecond: 250, generating: false },
                renders: 1,
            },
        );
    });

    it("ignores events from another UI or session without redrawing", () => {
        const { ui, ctx, controller, tokenSpeed } = attachedController();
        const otherSession = createSessionContext({ ui }).ctx;
        const otherUi = {
            ...ctx,
            ui: new FakeDockUi(createMainEditor()),
        } as unknown as ExtensionContext;
        const before = ui.tui.renderRequests;

        controller.observeMessage(endOf(response(500, 2000)), otherSession);
        controller.observeMessage(endOf(response(500, 2000)), otherUi);

        assert.deepEqual(tokenSpeed(), { tokensPerSecond: undefined, generating: false });
        assert.equal(ui.tui.renderRequests, before);
    });

    it("clears the rate and invalidates when reset", async () => {
        const { ui, ctx, controller, at, tokenSpeed } = attachedController();
        streamThrough(controller, ctx, at, response(501, 2000));
        assert.equal(tokenSpeed()?.tokensPerSecond, 250);
        const before = ui.tui.renderRequests;

        controller.resetTokenSpeed();
        await settle();

        assert.deepEqual(tokenSpeed(), { tokensPerSecond: undefined, generating: false });
        assert.ok(ui.tui.renderRequests > before);
    });

    it("drops the rate when the dock detaches", () => {
        const { ctx, controller, at, tokenSpeed } = attachedController();
        streamThrough(controller, ctx, at, response(501, 2000));
        assert.equal(tokenSpeed()?.tokensPerSecond, 250);

        controller.detach();
        controller.attach(ctx);

        assert.deepEqual(tokenSpeed(), { tokensPerSecond: undefined, generating: false });
    });
});
