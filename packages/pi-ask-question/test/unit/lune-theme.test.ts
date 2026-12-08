/**
 * Contract of the Lune tool presenters registered by this package.
 *
 * The presenters are pure functions of the presenter context, so these tests drive them directly
 * instead of going through a theme: what Core Theme draws from the result is pinned by its own
 * renderer tests.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";

import type { AnswerMessageQuestion } from "../../src/core/question-types.ts";
import {
    LUNE_TOOL_PRESENTERS,
    acquireQuestionToolPresenters,
    lookupToolPresenter,
    luneThemeTokens,
    registerQuestionToolPresenters,
    registerToolPresenter,
    type LuneThemeTokens,
    type LuneToolPresenterContext,
    type LuneToolPresenterRegistry,
} from "../../src/tui/lune-theme.ts";
import { createFakeTheme } from "../harness.ts";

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

function context(overrides: Partial<LuneToolPresenterContext> = {}): LuneToolPresenterContext {
    return {
        toolName: "ask_user_questions",
        args: {},
        isPartial: false,
        isError: false,
        ...overrides,
    };
}

function askArgs(questionList: unknown, mode?: "continue" | "block"): Record<string, unknown> {
    return mode === undefined ? { questions: questionList } : { questions: questionList, mode };
}

/** The presenter the registry holds for `name`, so the tests read what Core Theme would call. */
function presenter(name: string) {
    const found = lookupToolPresenter(name);

    assert.ok(found, `${name} must be registered`);

    return found;
}

function registry(): LuneToolPresenterRegistry | undefined {
    return (globalThis as unknown as Record<symbol, unknown>)[LUNE_TOOL_PRESENTERS] as
        | LuneToolPresenterRegistry
        | undefined;
}

const RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");

/** The tools register on load, as they do in the extension, so the tests read that registry. */
let releaseRegistered: () => void;

beforeEach(() => {
    releaseRegistered = registerQuestionToolPresenters();
});

afterEach(() => {
    releaseRegistered();
    Reflect.deleteProperty(globalThis, LUNE_TOOL_PRESENTERS);
    Reflect.deleteProperty(globalThis, RENDERER);
});

describe("ask_user_questions presenter", () => {
    it("reports a pending request as waiting and names the panel action", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({
                args: askArgs(QUESTIONS),
                result: { content: [], details: { status: "pending", requestId: "abcd" } },
            }),
        );

        assert.deepEqual(heading, {
            stage: "agent",
            summary: "Storage · Auth",
            status: "waiting",
            detail: "2 waiting · /question",
            detailTone: "warning",
        });
    });

    it("keeps a single question count in the waiting detail of one question", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({
                args: askArgs([QUESTIONS[0]]),
                result: { content: [], details: { status: "waiting", requestId: "abcd" } },
            }),
        );

        assert.equal(heading?.detail, "1 waiting · /question");
        assert.equal(heading?.status, "waiting");
    });

    it("does not count anything while the waiting request has no known question", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({ result: { content: [], details: { status: "waiting", requestId: "abcd" } } }),
        );

        assert.equal(heading?.detail, "waiting · /question");
        assert.equal(heading?.summary, "");
    });

    it("reports an interrupted wait as waiting with the interruption in the detail", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({
                args: askArgs(QUESTIONS),
                result: { content: [], details: { status: "interrupted", requestId: "abcd" } },
            }),
        );

        assert.equal(heading?.status, "waiting");
        assert.equal(heading?.detail, "interrupted · /question");
        assert.equal(heading?.detailTone, "warning");
    });

    it("counts the answers of a settled request", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({
                args: askArgs(QUESTIONS),
                result: {
                    content: [],
                    details: {
                        status: "answered",
                        requestId: "abcd",
                        questions: QUESTIONS,
                        answers: [{ selectedIndexes: [1] }, { selectedIndexes: [0] }],
                    },
                },
            }),
        );

        assert.equal(heading?.status, "done");
        assert.equal(heading?.detail, "2/2 answered");
        assert.equal(heading?.detailTone, "success");
    });

    it("counts only the answers that carry a choice", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({
                args: askArgs(QUESTIONS),
                result: {
                    content: [],
                    details: {
                        status: "answered",
                        requestId: "abcd",
                        questions: QUESTIONS,
                        answers: [{ selectedIndexes: [] }, { selectedIndexes: [0] }],
                    },
                },
            }),
        );

        assert.equal(heading?.detail, "1/2 answered");
    });

    it("counts a replayed answer list whose holes came back as null", () => {
        // A partial answer list serializes its holes as `null`, and the replay hands them back.
        const replayed = JSON.parse(
            JSON.stringify({
                status: "answered",
                requestId: "r1",
                questions: QUESTIONS,
                answers: [{ selectedIndexes: [1] }, undefined],
            }),
        ) as { status: string; requestId: string; questions: unknown; answers: unknown };

        assert.deepEqual((replayed.answers as unknown[])[1], null);

        const heading = presenter("ask_user_questions").presentHeading?.(
            context({ args: askArgs(QUESTIONS), result: { content: [], details: replayed } }),
        );
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({ args: askArgs(QUESTIONS), result: { content: [], details: replayed } }),
        );

        assert.equal(heading?.detail, "1/2 answered");
        assert.deepEqual((expanded?.blocks[1] as unknown as { items: unknown[] }).items, [
            {
                header: "Storage",
                question: "Which database?",
                answer: "selected: 2. SQLite",
                answerTone: "text",
            },
            { header: "Auth", question: "Which auth?", answer: "(skipped)", answerTone: "dim" },
        ]);
    });

    it("survives corrupt persisted details", () => {
        const corrupt = {
            status: "answered",
            requestId: 42,
            questions: [null, {}, { question: 7 }],
            answers: [{}, null, "chosen"],
        };
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({ args: askArgs(QUESTIONS), result: { content: [], details: corrupt } }),
        );
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({ args: askArgs(QUESTIONS), result: { content: [], details: corrupt } }),
        );

        assert.equal(heading?.status, "done");
        assert.equal(heading?.detail, "0/0 answered");
        assert.deepEqual(expanded?.blocks, [
            {
                kind: "meta",
                items: [
                    { label: "status", value: "answered", tone: "success" },
                    { label: "questions", value: "0" },
                ],
            },
            { kind: "qa", items: [] },
        ]);
    });

    it("keeps the request fact out when the result has no id", () => {
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({
                args: askArgs(QUESTIONS),
                result: {
                    content: [],
                    details: {
                        status: "answered",
                        questions: QUESTIONS,
                        answers: [{ selectedIndexes: [1] }, { selectedIndexes: [0] }],
                    },
                },
            }),
        );

        assert.deepEqual((expanded?.blocks[0] as unknown as { items: unknown[] }).items, [
            { label: "status", value: "answered", tone: "success" },
            { label: "questions", value: "2" },
        ]);
    });

    it("keeps the generic card for a status this version does not know", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({
                args: askArgs(QUESTIONS),
                result: { content: [], details: { status: "reviewing", requestId: "r1" } },
            }),
        );
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({
                args: askArgs(QUESTIONS),
                result: { content: [], details: { status: "reviewing", requestId: "r1" } },
            }),
        );

        assert.deepEqual(heading, { stage: "agent", summary: "Storage · Auth" });
        assert.deepEqual(expanded?.blocks[0], {
            kind: "meta",
            items: [
                { label: "status", value: "asking", tone: "muted" },
                { label: "mode", value: "continue" },
            ],
        });
    });

    it("reports a skip as settled, not as a wait", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({
                args: askArgs(QUESTIONS),
                result: {
                    content: [],
                    details: { status: "skipped", requestId: "abcd", questions: QUESTIONS },
                },
            }),
        );

        assert.deepEqual(heading, {
            stage: "agent",
            summary: "Storage · Auth",
            status: "done",
            detail: "skipped",
            detailTone: "warning",
        });
    });

    it("reports a mode without the interactive TUI as failed", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({
                args: askArgs(QUESTIONS),
                result: { content: [], details: { status: "unavailable" } },
            }),
        );

        assert.deepEqual(heading, {
            stage: "agent",
            summary: "Storage · Auth",
            status: "failed",
            detail: "unavailable",
            detailTone: "error",
        });
    });

    it("reports a streaming call as running and names block mode", () => {
        const blocked = presenter("ask_user_questions").presentHeading?.(
            context({ args: askArgs(QUESTIONS, "block"), isPartial: true }),
        );
        const continued = presenter("ask_user_questions").presentHeading?.(
            context({ args: askArgs(QUESTIONS, "continue"), isPartial: true }),
        );

        assert.equal(blocked?.status, "running");
        assert.equal(blocked?.detail, "block");
        assert.equal(continued?.status, "running");
        assert.equal(continued?.detail, undefined);
    });

    it("leaves the status alone for a call that is neither streaming nor settled", () => {
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({ args: askArgs(QUESTIONS) }),
        );

        assert.deepEqual(heading, { stage: "agent", summary: "Storage · Auth" });
    });

    it("names up to three headers and counts the rest", () => {
        const many = ["One", "Two", "Three", "Four"].map((header) => ({
            header,
            question: `${header}?`,
        }));
        const heading = presenter("ask_user_questions").presentHeading?.(
            context({ args: askArgs(many) }),
        );

        assert.equal(heading?.summary, "One · Two · Three · +1");
    });

    it("falls back to the question text while a header streams, and to the count after it", () => {
        const streaming = presenter("ask_user_questions").presentHeading?.(
            context({ args: askArgs([{ question: "Which database should the service use?" }]) }),
        );
        const counted = presenter("ask_user_questions").presentHeading?.(
            context({ args: askArgs([{}, {}]) }),
        );

        assert.equal(streaming?.summary, "Which database should t…");
        assert.equal(
            streaming?.summary.includes("\x1b"),
            false,
            "a heading must not carry truncation resets into the transcript",
        );
        assert.equal(counted?.summary, "2 questions");
    });

    it("renders settled answers as Q&A rows with the request metadata", () => {
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({
                args: askArgs(QUESTIONS),
                result: {
                    content: [],
                    details: {
                        status: "answered",
                        requestId: "abcd",
                        questions: QUESTIONS,
                        answers: [{ selectedIndexes: [1] }, { customText: "shared session" }],
                    },
                },
            }),
        );

        assert.deepEqual(expanded?.blocks, [
            {
                kind: "meta",
                items: [
                    { label: "status", value: "answered", tone: "success" },
                    { label: "questions", value: "2" },
                    { label: "request", value: "abcd", tone: "dim" },
                ],
            },
            {
                kind: "qa",
                items: [
                    {
                        header: "Storage",
                        question: "Which database?",
                        answer: "selected: 2. SQLite",
                        answerTone: "text",
                    },
                    {
                        header: "Auth",
                        question: "Which auth?",
                        answer: "wrote: shared session",
                        answerTone: "text",
                    },
                ],
            },
        ]);
    });

    it("keeps the rows of a skipped request dim, answered or not", () => {
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({
                args: askArgs(QUESTIONS),
                result: {
                    content: [],
                    details: {
                        status: "skipped",
                        requestId: "abcd",
                        questions: QUESTIONS,
                        answers: [{ selectedIndexes: [0] }, { selectedIndexes: [] }],
                    },
                },
            }),
        );

        assert.deepEqual(expanded?.blocks[0], {
            kind: "meta",
            items: [
                { label: "status", value: "skipped", tone: "warning" },
                { label: "questions", value: "2" },
                { label: "request", value: "abcd", tone: "dim" },
            ],
        });
        assert.deepEqual((expanded?.blocks[1] as unknown as { items: unknown[] }).items, [
            {
                header: "Storage",
                question: "Which database?",
                answer: "selected: 1. Postgres",
                answerTone: "dim",
            },
            {
                header: "Auth",
                question: "Which auth?",
                answer: "(skipped)",
                answerTone: "dim",
            },
        ]);
    });

    it("shows the tool text of a mode without the interactive TUI as an error", () => {
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({
                args: askArgs(QUESTIONS),
                result: {
                    content: [
                        { type: "text", text: "ask_user_questions needs the interactive TUI" },
                    ],
                    details: { status: "unavailable" },
                },
            }),
        );

        assert.deepEqual(expanded?.blocks, [
            {
                kind: "text",
                text: "ask_user_questions needs the interactive TUI",
                tone: "error",
            },
        ]);
    });

    it("shows the pending questions with their mode and the panel action", () => {
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({
                args: askArgs(QUESTIONS, "block"),
                result: { content: [], details: { status: "pending", requestId: "abcd" } },
            }),
        );

        assert.deepEqual(expanded?.blocks, [
            {
                kind: "meta",
                items: [
                    { label: "status", value: "pending", tone: "warning" },
                    { label: "mode", value: "block" },
                    { label: "action", value: "/question", tone: "accent" },
                ],
            },
            {
                kind: "qa",
                items: [
                    { header: "Storage", question: "Which database?" },
                    { header: "Auth", question: "Which auth?" },
                ],
            },
        ]);
    });

    it("asks for the questions to be reopened once the wait was interrupted", () => {
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({
                args: askArgs(QUESTIONS, "continue"),
                result: { content: [], details: { status: "interrupted", requestId: "abcd" } },
            }),
        );

        assert.deepEqual(expanded?.blocks[0], {
            kind: "meta",
            items: [
                { label: "status", value: "interrupted", tone: "warning" },
                { label: "mode", value: "continue" },
                { label: "action", value: "/question", tone: "accent" },
            ],
        });
    });

    it("describes a call whose arguments still stream", () => {
        const expanded = presenter("ask_user_questions").presentExpanded?.(
            context({
                args: askArgs([{ header: "Storage", question: "Which database?" }]),
                isPartial: true,
            }),
        );

        assert.deepEqual(expanded?.blocks, [
            {
                kind: "meta",
                items: [
                    { label: "status", value: "asking", tone: "muted" },
                    { label: "mode", value: "continue" },
                ],
            },
            {
                kind: "qa",
                items: [{ header: "Storage", question: "Which database?" }],
            },
        ]);
    });
});

describe("withdraw_user_questions presenter", () => {
    function withdraw(overrides: Partial<LuneToolPresenterContext> = {}): LuneToolPresenterContext {
        return context({ toolName: "withdraw_user_questions", ...overrides });
    }

    it("names the withdrawn request by its question headers", () => {
        const heading = presenter("withdraw_user_questions").presentHeading?.(
            withdraw({
                args: { requestId: "abcd", reason: "answered by the test run" },
                result: {
                    content: [],
                    details: {
                        status: "withdrawn",
                        requestId: "abcd",
                        headers: "Storage, Auth",
                        reason: "answered by the test run",
                    },
                },
            }),
        );

        assert.deepEqual(heading, {
            stage: "agent",
            summary: "Storage, Auth",
            detail: "withdrawn",
            detailTone: "muted",
        });
    });

    it("reports a settled request as too late and a refused one as an error", () => {
        const tooLate = presenter("withdraw_user_questions").presentHeading?.(
            withdraw({
                args: { requestId: "abcd" },
                result: { content: [], details: { status: "too-late", requestId: "abcd" } },
            }),
        );
        const refused = presenter("withdraw_user_questions").presentHeading?.(
            withdraw({
                args: { requestId: "abcd" },
                result: { content: [], details: { status: "refused", requestId: "abcd" } },
            }),
        );

        assert.equal(tooLate?.detail, "already settled");
        assert.equal(tooLate?.detailTone, "warning");
        assert.equal(refused?.detail, "refused");
        assert.equal(refused?.detailTone, "error");
    });

    it("names the request id while the call has no result yet", () => {
        const heading = presenter("withdraw_user_questions").presentHeading?.(
            withdraw({ args: { requestId: "abcd1234" }, isPartial: true }),
        );

        assert.equal(heading?.summary, "abcd1234");
        assert.equal(heading?.status, "running");
    });

    it("lists the request, its outcome and the reason", () => {
        const expanded = presenter("withdraw_user_questions").presentExpanded?.(
            withdraw({
                args: { requestId: "abcd", reason: "replaced by a clearer question" },
                result: {
                    content: [],
                    details: {
                        status: "withdrawn",
                        requestId: "abcd",
                        headers: "Storage",
                        reason: "replaced by a clearer question",
                    },
                },
            }),
        );

        assert.deepEqual(expanded?.blocks, [
            {
                kind: "meta",
                items: [
                    { label: "request", value: "abcd", tone: "dim" },
                    { label: "status", value: "withdrawn", tone: "success" },
                ],
            },
            {
                kind: "fields",
                items: [{ label: "reason", value: "replaced by a clearer question" }],
            },
        ]);
    });

    it("omits the reason field when the withdrawal had none", () => {
        const expanded = presenter("withdraw_user_questions").presentExpanded?.(
            withdraw({
                args: { requestId: "abcd" },
                result: { content: [], details: { status: "refused", requestId: "abcd" } },
            }),
        );

        assert.deepEqual(expanded?.blocks, [
            {
                kind: "meta",
                items: [
                    { label: "request", value: "abcd", tone: "dim" },
                    { label: "status", value: "refused", tone: "error" },
                ],
            },
        ]);
    });

    it("survives corrupt persisted details of a withdrawal", () => {
        const corrupt = { status: "withdrawn", requestId: null, headers: 5, reason: {} };
        const heading = presenter("withdraw_user_questions").presentHeading?.(
            withdraw({
                args: { requestId: "abcd1234" },
                result: { content: [], details: corrupt },
            }),
        );
        const expanded = presenter("withdraw_user_questions").presentExpanded?.(
            withdraw({
                args: { requestId: "abcd1234" },
                result: { content: [], details: corrupt },
            }),
        );

        assert.equal(heading?.summary, "abcd1234");
        assert.equal(heading?.detail, "withdrawn");
        assert.deepEqual(expanded?.blocks, [
            {
                kind: "meta",
                items: [
                    { label: "request", value: "abcd1234", tone: "dim" },
                    { label: "status", value: "withdrawn", tone: "success" },
                ],
            },
        ]);
    });
});

describe("question presenter registry", () => {
    it("registers both question tools", () => {
        const release = registerQuestionToolPresenters();

        assert.ok(registry()?.presenters.has("ask_user_questions"));
        assert.ok(registry()?.presenters.has("withdraw_user_questions"));
        assert.equal(registry()?.version, 1);

        release();

        assert.equal(registry()?.presenters.size, 0);
    });

    it("keeps the presenters for a session that still holds them", () => {
        const first = acquireQuestionToolPresenters();
        const second = acquireQuestionToolPresenters();

        first();

        assert.ok(
            registry()?.presenters.has("ask_user_questions"),
            "one session closing must not take the tools from another",
        );

        second();

        assert.equal(registry()?.presenters.size, 0);
    });

    it("does not remove a presenter that a later registration replaced", () => {
        const release = registerQuestionToolPresenters();
        const replacement = { version: 1 as const };
        const releaseReplacement = registerToolPresenter("ask_user_questions", replacement);

        release();

        assert.equal(
            registry()?.presenters.get("ask_user_questions"),
            replacement,
            "releasing an older set must not remove the presenter of a newer load",
        );

        releaseReplacement();

        assert.equal(registry()?.presenters.size, 0);
    });
});

describe("lune theme lookup", () => {
    it("finds nothing while the theme is off", () => {
        assert.equal(luneThemeTokens(createFakeTheme()), undefined);
    });

    it("ignores a renderer of another contract version", () => {
        defineRenderer({ version: 2, tokens: () => ({}) });

        assert.equal(luneThemeTokens(createFakeTheme()), undefined);
    });

    it("passes the current theme to the published tokens", () => {
        const theme = createFakeTheme();
        const tokens = {} as LuneThemeTokens;
        const seen: Theme[] = [];

        defineRenderer({
            version: 1,
            tokens: (value: Theme) => {
                seen.push(value);

                return tokens;
            },
        });

        assert.equal(luneThemeTokens(theme), tokens);
        assert.deepEqual(seen, [theme]);
    });

    it("keeps a surface standalone when the tokens throw", () => {
        defineRenderer({
            version: 1,
            tokens: () => {
                throw new Error("broken tokens");
            },
        });

        assert.equal(luneThemeTokens(createFakeTheme()), undefined);
    });
});

function defineRenderer(renderer: unknown): void {
    Object.defineProperty(globalThis, RENDERER, { value: renderer, configurable: true });
}
