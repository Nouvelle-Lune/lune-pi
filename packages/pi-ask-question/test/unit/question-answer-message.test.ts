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
import { stripTerminalSequences, type Component } from "@earendil-works/pi-tui";
import type { LuneRecord } from "@lune_99/pi-lune-extensions-core/theme";
import { publishThemeRenderer } from "@lune_99/pi-lune-extensions-core/theme/host";

import { ASK_QUESTION_ANSWER_MESSAGE } from "../../src/core/question-delivery.ts";
import type { AnswerMessageQuestion } from "../../src/core/question-types.ts";
import {
    questionAnswerCard,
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

const releases: (() => void)[] = [];

/** A published renderer whose record card is observable instead of drawn. */
function recorder(): { readonly calls: RecordCall[] } {
    const calls: RecordCall[] = [];

    releases.push(
        publishThemeRenderer({
            version: 1,
            renderActivity: () => ({ render: () => [], invalidate() {} }),
            renderRecord: (record, options, theme) => {
                calls.push({ record, options, theme });

                return { render: (width) => [`record ${width}`], invalidate() {} };
            },
        }),
    );

    return { calls };
}

function message(details: AskQuestionAnswerMessageDetails | undefined) {
    return {
        role: "custom" as const,
        customType: ASK_QUESTION_ANSWER_MESSAGE,
        content: "",
        display: true,
        timestamp: Date.now(),
        details,
    };
}

function component(
    details: AskQuestionAnswerMessageDetails | undefined = ANSWERED,
    options: { expanded?: boolean } = {},
): Component {
    const card = questionAnswerCard(
        message(details),
        { ...messageOptions, expanded: options.expanded ?? false },
        createFakeTheme(),
    );

    assert.ok(card);

    return card;
}

function text(view: Component, width = 120): string {
    return stripTerminalSequences(view.render(width).join("\n"));
}

afterEach(() => {
    for (const release of releases.splice(0)) release();
});

describe("answer message record", () => {
    it("delegates the settled answers to the published renderer", () => {
        const card = recorder();

        const lines = component(ANSWERED, { expanded: true }).render(120);

        assert.deepEqual(lines, ["record 120"]);
        assert.equal(card.calls.length, 1);
        assert.deepEqual(card.calls[0]?.record, {
            title: "Questions answered",
            stage: "agent",
            status: "done",
            summary: "Storage · Auth",
            detail: "2/2 answered",
            detailTone: "success",
            subjects: [
                {
                    id: "abcd",
                    label: "Storage · Auth",
                    status: "done",
                    detail: "2/2 answered",
                },
            ],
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
            collapsedBlocks: [
                {
                    kind: "fields",
                    items: [
                        { label: "Storage", value: "SQLite" },
                        { label: "Auth", value: "JWT" },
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

        assert.equal(card.calls[0]?.options.key, ANSWERED);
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
        assert.deepEqual(card.calls[0]?.record.collapsedBlocks, []);
    });

    it("leads the reply to a single question with a mark and names the chosen options", () => {
        const card = recorder();

        component({
            ...ANSWERED,
            questions: [QUESTIONS[0]!],
            answers: [{ selectedIndexes: [1, 0] }],
        }).render(80);

        assert.deepEqual(card.calls[0]?.record.collapsedBlocks, [
            { kind: "fields", items: [{ label: "›", value: "SQLite, Postgres" }] },
        ]);
    });

    it("tells written replies on one clipped line and leaves unanswered questions out", () => {
        const REPLY_COLUMNS = 240;
        const card = recorder();

        component({
            ...ANSWERED,
            questions: [...QUESTIONS, { ...QUESTIONS[0]!, header: "Region" }],
            answers: [
                { selectedIndexes: [], customText: "keep it\nlocal" },
                { selectedIndexes: [] },
                { selectedIndexes: [], customText: "x".repeat(500) },
            ],
        }).render(80);

        const [block] = card.calls[0]!.record.collapsedBlocks!;
        assert.equal(block?.kind, "fields");
        const [written, long] = (block as unknown as { items: { label: string; value: string }[] })
            .items;
        assert.deepEqual(written, { label: "Storage", value: "keep it local" });
        assert.equal(long?.label, "Region");
        assert.equal(long?.value, `${"x".repeat(REPLY_COLUMNS - 1)}…`);
        assert.equal((block as unknown as { items: unknown[] }).items.length, 2);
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
});

describe("answer message with corrupt data", () => {
    it("renders corrupt persisted details through the theme without throwing", () => {
        const corrupt = {
            requestId: 42,
            status: "answered",
            questions: [null, {}, { question: 7 }],
            answers: [{}],
        } as unknown as AskQuestionAnswerMessageDetails;
        const card = recorder();

        const lines = component(corrupt).render(120);

        assert.deepEqual(lines, ["record 120"]);
        assert.equal(card.calls[0]?.record.detail, "0/0 answered");
        assert.deepEqual(card.calls[0]?.record.blocks, [{ kind: "qa", items: [] }]);
        assert.deepEqual(card.calls[0]?.record.collapsedBlocks, []);
    });

    it("renders corrupt persisted details through its own row without throwing", () => {
        const corrupt = {
            status: "answered",
            questions: [null],
            answers: [{}],
        } as unknown as AskQuestionAnswerMessageDetails;

        assert.match(text(component(corrupt)), /Questions answered/);
    });
});

describe("answer message without the theme", () => {
    it("draws the standalone row while no renderer is published", () => {
        const actual = text(component(ANSWERED));

        assert.match(actual, /Questions answered/);
        assert.match(actual, /Storage: Which database\?/);
        assert.match(actual, /selected: 2\. SQLite/);
    });

    it("keeps the standalone renderer of the module unchanged", () => {
        const theme = createFakeTheme();

        assert.deepEqual(
            component(ANSWERED).render(120),
            renderQuestionAnswerMessage(ANSWERED, theme).render(120),
        );
    });
});

describe("registered answer message renderer", () => {
    it("is the card of the answer message", () => {
        const host = loadAskQuestion();

        assert.equal(host.messageRenderers.get(ASK_QUESTION_ANSWER_MESSAGE), questionAnswerCard);
    });

    it("keys a message without details by the message itself", () => {
        const card = recorder();
        const custom = message(undefined);

        questionAnswerCard(custom, messageOptions, createFakeTheme())!.render(80);

        assert.equal(card.calls[0]?.options.key, custom);
    });
});
