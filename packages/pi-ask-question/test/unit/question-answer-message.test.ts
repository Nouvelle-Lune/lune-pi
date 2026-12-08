/**
 * The answer message as a Lune record, and its standalone row while the theme is off.
 *
 * `renderRecord` belongs to Core Theme, so the tests stand in a renderer that records what the
 * message asks of it. What the record looks like once drawn is Core Theme's own contract.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
    keyHint,
    keyText,
    type MessageRenderOptions,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";

import { ASK_QUESTION_ANSWER_MESSAGE } from "../../src/core/question-delivery.ts";
import type { AnswerMessageQuestion } from "../../src/core/question-types.ts";
import {
    luneThemeRenderer,
    type LuneRecord,
    type LuneThemeRenderer,
} from "../../src/tui/lune-theme.ts";
import {
    QuestionAnswerMessageComponent,
    renderQuestionAnswerMessage,
    type AskQuestionAnswerMessageDetails,
} from "../../src/tui/question-answer-message.ts";
import { createFakeTheme, loadAskQuestion } from "../harness.ts";

const QUESTIONS: AnswerMessageQuestion[] = [
    {
        header: "Storage",
        question: "Which database?",
        options: [{ label: "Postgres" }, { label: "SQLite" }],
    },
    {
        header: "Auth",
        question: "Which auth?",
        options: [{ label: "JWT" }, { label: "OAuth" }],
    },
];

const ANSWERED: AskQuestionAnswerMessageDetails = {
    requestId: "abcd",
    status: "answered",
    questions: QUESTIONS,
    answers: [{ selectedIndexes: [1] }, { selectedIndexes: [0] }],
};

const SKIPPED: AskQuestionAnswerMessageDetails = {
    requestId: "abcd",
    status: "skipped",
    questions: QUESTIONS,
};

const messageOptions: MessageRenderOptions = { expanded: false, outputPad: 0, keyText, keyHint };

interface RecordCall {
    record: LuneRecord;
    options: { expanded: boolean; key?: object };
    theme: Theme;
}

interface Recorder {
    readonly calls: RecordCall[];
    readonly mouse: TuiMouseEvent[];
    readonly invalidations: number[];
    readonly renderer: LuneThemeRenderer;
}

/** A published renderer whose record card is observable instead of drawn. */
function recorder(details = ""): Recorder {
    const calls: RecordCall[] = [];
    const mouse: TuiMouseEvent[] = [];
    const invalidations: number[] = [];
    const card: Component = {
        render: (width: number) => [`record ${details} ${width}`],
        handleMouse: (event: TuiMouseEvent) => {
            mouse.push(event);

            return { handled: true, render: true };
        },
        invalidate: () => {
            invalidations.push(invalidations.length);
        },
    };
    const renderer: LuneThemeRenderer = {
        version: 1,
        renderRecord: (record, options, theme) => {
            calls.push({ record, options, theme });

            return card;
        },
    };

    publish(renderer);

    return { calls, mouse, invalidations, renderer };
}

function publish(renderer: unknown): void {
    Object.defineProperty(globalThis, Symbol.for("@lune_99/pi-core-theme/renderer/v1"), {
        value: renderer,
        configurable: true,
    });
}

function component(
    details: AskQuestionAnswerMessageDetails | undefined = ANSWERED,
    options: { expanded?: boolean; key?: object } = {},
): QuestionAnswerMessageComponent {
    return new QuestionAnswerMessageComponent({
        details,
        expanded: options.expanded ?? false,
        key: options.key ?? details ?? {},
        theme: createFakeTheme(),
    });
}

const clickEvent = { type: "click", x: 2, y: 1, button: "left" } as unknown as TuiMouseEvent;

/** A theme that every styled line would throw on, to reach the last-resort status line. */
function throwingTheme(): Theme {
    return {
        ...createFakeTheme(),
        fg: () => {
            throw new Error("broken theme");
        },
    } as unknown as Theme;
}

/** A published renderer that fails where the test asks it to. */
function failingRenderer(where: "record" | "card"): { calls: number; renders: number } {
    const counts = { calls: 0, renders: 0 };

    publish({
        version: 1,
        renderRecord: () => {
            counts.calls += 1;

            if (where === "record") {
                throw new Error("broken record");
            }

            return {
                render: () => {
                    counts.renders += 1;
                    throw new Error("broken card");
                },
                invalidate: () => undefined,
            };
        },
    });

    return counts;
}

function text(view: QuestionAnswerMessageComponent, width = 120): string {
    return stripTerminalSequences(view.render(width).join("\n"));
}

afterEach(() => {
    Reflect.deleteProperty(globalThis, Symbol.for("@lune_99/pi-core-theme/renderer/v1"));
});

describe("answer message record", () => {
    it("delegates the settled answers to the published renderer", () => {
        const card = recorder();

        const lines = component(ANSWERED, { expanded: true }).render(120);

        assert.deepEqual(lines, ["record  120"]);
        assert.equal(card.calls.length, 1);
        assert.deepEqual(card.calls[0]?.record, {
            title: "Questions answered",
            stage: "agent",
            status: "done",
            summary: "Storage · Auth",
            detail: "2/2 answered",
            detailTone: "success",
            blocks: [
                {
                    kind: "qa",
                    items: [
                        {
                            header: "Storage",
                            question: "Which database?",
                            answer: "selected: 2. SQLite",
                        },
                        { header: "Auth", question: "Which auth?", answer: "selected: 1. JWT" },
                    ],
                },
            ],
        });
        assert.equal(card.calls[0]?.options.expanded, true);
    });

    it("passes the message data as the stable key of the card", () => {
        const card = recorder();
        const view = component();

        view.render(80);
        view.render(80);

        assert.equal(card.calls[0]?.options.key, ANSWERED);
        assert.equal(card.calls.length, 1, "the card is reused across renders");
    });

    it("marks a skipped request as settled and dims the answers", () => {
        const card = recorder();

        component(SKIPPED).render(80);

        assert.equal(card.calls[0]?.record.title, "Questions skipped");
        assert.equal(card.calls[0]?.record.status, "done");
        assert.equal(card.calls[0]?.record.detail, "skipped");
        assert.equal(card.calls[0]?.record.detailTone, "warning");
        assert.deepEqual((card.calls[0]?.record.blocks[0] as { items: unknown }).items, [
            {
                header: "Storage",
                question: "Which database?",
                answer: "(skipped)",
                answerTone: "dim",
            },
            { header: "Auth", question: "Which auth?", answer: "(skipped)", answerTone: "dim" },
        ]);
    });

    it("counts only the answered questions of a partially answered request", () => {
        const card = recorder();

        component({ ...ANSWERED, answers: [{ selectedIndexes: [1] }] }).render(80);

        assert.equal(card.calls[0]?.record.detail, "1/2 answered");
    });

    it("counts a replayed answer list whose holes came back as null", () => {
        const replayed = JSON.parse(
            JSON.stringify({ ...ANSWERED, answers: [{ selectedIndexes: [1] }, undefined] }),
        ) as AskQuestionAnswerMessageDetails;
        const card = recorder();

        assert.equal(replayed.answers?.[1], null);

        component(replayed).render(80);

        assert.equal(card.calls[0]?.record.detail, "1/2 answered");
    });

    it("forwards mouse events to the record card", () => {
        const card = recorder();

        assert.deepEqual(component().handleMouse?.(clickEvent), { handled: true, render: true });
        assert.deepEqual(card.mouse, [clickEvent]);
    });

    it("rebuilds the card when the published renderer changes", () => {
        const first = recorder("first");
        const view = component();

        view.render(80);

        const second = recorder("second");

        assert.deepEqual(view.render(80), ["record second 80"]);
        assert.equal(first.calls.length, 1);
        assert.equal(second.calls.length, 1);
    });

    it("invalidates the card and rebuilds it on the next render", () => {
        const card = recorder();
        const view = component();

        view.render(80);
        view.invalidate();
        view.render(80);

        assert.equal(card.invalidations.length, 1);
        assert.equal(card.calls.length, 2);
    });
});

describe("answer message with a broken theme or data", () => {
    it("falls back to its own row when the published renderer throws", () => {
        const counts = failingRenderer("record");
        const view = component();

        assert.match(text(view), /Questions answered/);
        assert.equal(counts.calls, 1);

        assert.match(text(view), /Questions answered/);
        assert.equal(counts.calls, 1, "a broken renderer is not retried on every frame");
    });

    it("falls back when the record card throws while drawing", () => {
        const counts = failingRenderer("card");
        const view = component();

        assert.match(text(view), /selected: 2\. SQLite/);
        assert.equal(counts.renders, 1);

        assert.match(text(view), /Questions answered/);
        assert.equal(counts.renders, 1, "a card that threw is not drawn again");
    });

    it("tries a renderer installed after the broken one", () => {
        const counts = failingRenderer("record");
        const view = component();

        view.render(80);

        const card = recorder();

        assert.deepEqual(view.render(80), ["record  80"]);
        assert.equal(counts.calls, 1);
        assert.equal(card.calls.length, 1);
    });

    it("drops a card that threw as well, so invalidation and hover stay quiet", () => {
        failingRenderer("card");
        const view = component();

        view.render(80);

        assert.doesNotThrow(() => view.invalidate());
        assert.equal(view.handleMouse?.(clickEvent), undefined);
    });

    it("renders corrupt persisted details through the theme without throwing", () => {
        const corrupt = {
            requestId: 42,
            status: "answered",
            questions: [null, {}, { question: 7 }],
            answers: [{}],
        } as unknown as AskQuestionAnswerMessageDetails;
        const card = recorder();

        const lines = component(corrupt).render(120);

        assert.deepEqual(lines, ["record  120"]);
        assert.equal(card.calls[0]?.record.detail, "0/0 answered");
        assert.deepEqual(card.calls[0]?.record.blocks, [{ kind: "qa", items: [] }]);
    });

    it("renders corrupt persisted details through its own row without throwing", () => {
        const corrupt = {
            status: "answered",
            questions: [null],
            answers: [{}],
        } as unknown as AskQuestionAnswerMessageDetails;

        assert.match(text(component(corrupt)), /Questions answered/);
    });

    it("degrades to a plain status line when the theme throws too", () => {
        failingRenderer("record");
        const view = new QuestionAnswerMessageComponent({
            details: SKIPPED,
            expanded: false,
            key: SKIPPED,
            theme: throwingTheme(),
        });

        assert.deepEqual(view.render(80), ["Questions skipped"]);
    });
});

describe("answer message without the theme", () => {
    it("draws the standalone row while no renderer is published", () => {
        const text = stripTerminalSequences(component(ANSWERED).render(120).join("\n"));

        assert.match(text, /Questions answered/);
        assert.match(text, /Storage: Which database\?/);
        assert.match(text, /selected: 2\. SQLite/);
    });

    it("draws the standalone row for a renderer without records", () => {
        publish({ version: 1 });

        const text = stripTerminalSequences(component(SKIPPED).render(120).join("\n"));

        assert.match(text, /Questions skipped/);
        assert.match(text, /Which auth\?/);
    });

    it("has no mouse targets and nothing to invalidate while the theme is off", () => {
        const view = component();

        assert.equal(view.handleMouse?.(clickEvent), undefined);
        assert.doesNotThrow(() => view.invalidate());
    });

    it("keeps the standalone renderer of the module unchanged", () => {
        const theme = createFakeTheme();
        const view = component(ANSWERED);

        assert.deepEqual(
            view.render(120),
            renderQuestionAnswerMessage(ANSWERED, theme).render(120),
        );
    });

    it("reports the theme as absent through the module lookup", () => {
        assert.equal(luneThemeRenderer(), undefined);
    });
});

describe("registered answer message renderer", () => {
    function renderer() {
        const host = loadAskQuestion();
        const registered = host.messageRenderers.get(ASK_QUESTION_ANSWER_MESSAGE);

        assert.ok(registered);

        return registered;
    }

    function message(details: AskQuestionAnswerMessageDetails | undefined) {
        return {
            role: "custom",
            customType: ASK_QUESTION_ANSWER_MESSAGE,
            content: "",
            display: true,
            timestamp: Date.now(),
            details,
        } as never;
    }

    it("passes the expand state and the message data to the card", () => {
        const card = recorder();
        const details = { ...ANSWERED };

        const component = renderer()(
            message(details),
            { ...messageOptions, expanded: true },
            createFakeTheme(),
        );

        component!.render(100);

        assert.equal(card.calls[0]?.options.expanded, true);
        assert.equal(card.calls[0]?.options.key, details);
    });

    it("keys a message without details by the message itself", () => {
        const card = recorder();
        const custom = message(undefined);

        renderer()(custom, messageOptions, createFakeTheme())!.render(80);

        assert.equal(card.calls[0]?.options.key, custom);
    });

    it("falls back to the standalone row while the theme is off", () => {
        const text = stripTerminalSequences(
            renderer()(message(ANSWERED), messageOptions, createFakeTheme())!
                .render(120)
                .join("\n"),
        );

        assert.match(text, /Questions answered/);
        assert.match(text, /selected: 2\. SQLite/);
    });
});
