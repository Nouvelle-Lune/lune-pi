/**
 * The `/question` panel under Core Theme's tokens.
 *
 * The panel draws before a card exists, so it asks the published renderer for palette-bound
 * tokens on every render. With the theme off it must keep its standalone colours and the exact
 * layout it had before, which is what the identical-output tests pin.
 */
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import type { AskQuestion, AskQuestionDraft } from "../../src/core/question-types.ts";
import {
    QuestionPanelRenderer,
    type QuestionPanelRenderState,
} from "../../src/tui/panel/question-panel-renderer.ts";
import type { QuestionPanelView } from "../../src/tui/panel/question-panel-controller.ts";
import type { LuneSurface, LuneThemeTokens } from "../../src/tui/lune-theme.ts";
import { createFakeTheme } from "../harness.ts";

const RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");
const INK = { kind: "indexed", index: 231 } as const;

const QUESTIONS: AskQuestion[] = [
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

interface TokenCalls {
    readonly stageText: [string, string][];
    readonly inkText: string[];
    readonly paintRow: [string, LuneSurface][];
}

interface Fixture {
    readonly renderer: QuestionPanelRenderer;
    readonly calls: TokenCalls;
    readonly theme: Theme;
}

/** Theme whose styles are zero-width markers, so the panel's own layout math stays unchanged. */
function taggedTheme(): Theme {
    const mark = (name: string, value: string) => `\x1b_${name}\x07${value}\x1b_/${name}\x07`;

    return {
        ...createFakeTheme(),
        fg: (color: string, value: string) => mark(color, value),
        bg: (color: string, value: string) => mark(`bg:${color}`, value),
        bold: (value: string) => mark("bold", value),
    } as unknown as Theme;
}

function unwind(lines: readonly string[]): string[] {
    return lines.map((line) => line.replace(/\x1b_([^\x07]*)\x07/g, "<$1>"));
}

function view(
    questions: readonly AskQuestion[],
    currentIndex = 0,
    answers: AskQuestionDraft["answers"] = [],
): QuestionPanelView {
    return {
        draft: { currentIndex, optionIndex: 0, answers, customDrafts: [] },
        questions,
        isMultiQuestion: questions.length > 1,
        isSubmitTab: currentIndex >= questions.length,
        currentQuestion: () => questions[currentIndex],
        allAnswered: () => false,
    };
}

const state: QuestionPanelRenderState = { inputMode: false, maxBodyHeight: 20 };

function fixture(calls: TokenCalls = { stageText: [], inkText: [], paintRow: [] }): Fixture {
    const theme = taggedTheme();

    return {
        renderer: new QuestionPanelRenderer({ view: view(QUESTIONS), theme }),
        calls,
        theme,
    };
}

/** A published tokens object that marks what it styles, so a test can see each use. */
function tokens(calls: TokenCalls): LuneThemeTokens {
    const mark = (name: string, value: string) => `\x1b_${name}\x07${value}\x1b_/${name}\x07`;

    return {
        stageColor: () => INK,
        stageText: (stage, value) => {
            calls.stageText.push([stage, value]);

            return mark(`stage:${stage}`, value);
        },
        inkColor: () => INK,
        inkText: (value) => {
            calls.inkText.push(value);

            return mark("ink", value);
        },
        controlBorderColor: () => INK,
        surface: () => INK,
        paintRow: (line, layer) => {
            calls.paintRow.push([line, layer]);

            return mark(layer, line);
        },
    };
}

function publish(renderer: unknown): void {
    Object.defineProperty(globalThis, RENDERER, { value: renderer, configurable: true });
}

afterEach(() => {
    Reflect.deleteProperty(globalThis, RENDERER);
});

describe("question panel with the theme tokens", () => {
    it("titles the panel in the agent stage colour", () => {
        const calls: TokenCalls = { stageText: [], inkText: [], paintRow: [] };

        publish({ version: 1, tokens: () => tokens(calls) });

        const lines = unwind(fixture(calls).renderer.render(100, state).lines);

        assert.deepEqual(calls.stageText, [["agent", "Questions"]]);
        assert.match(lines[1]!, /<bold><stage:agent>Questions<\/stage:agent><\/bold>/);
    });

    it("draws the question prompt in the ink colour", () => {
        const calls: TokenCalls = { stageText: [], inkText: [], paintRow: [] };

        publish({ version: 1, tokens: () => tokens(calls) });

        const lines = unwind(fixture(calls).renderer.render(100, state).lines).join("\n");

        assert.ok(calls.inkText.includes("Which database?"));
        assert.match(lines, /<bold><ink>Which database\?<\/ink><\/bold>/);
    });

    it("paints the active tab on the active surface", () => {
        const calls: TokenCalls = { stageText: [], inkText: [], paintRow: [] };

        publish({ version: 1, tokens: () => tokens(calls) });

        const lines = unwind(fixture(calls).renderer.render(100, state).lines).join("\n");

        assert.ok(
            calls.paintRow.some(([, layer]) => layer === "surfaceActive"),
            "the focused tab must use the theme's active surface",
        );
        assert.match(
            lines,
            /<surfaceActive><bold><ink> □ Storage <\/ink><\/bold><\/surfaceActive>/,
        );
    });

    it("keeps the layout of the standalone panel", () => {
        const standalone = fixture();

        publish({ version: 1, tokens: () => tokens(standalone.calls) });

        const themed = new QuestionPanelRenderer({
            view: view(QUESTIONS),
            theme: standalone.theme,
        });

        assert.deepEqual(
            themed.render(100, state).layout,
            standalone.renderer.render(100, state).layout,
        );
    });

    it("fits every line of a narrow panel", () => {
        const calls: TokenCalls = { stageText: [], inkText: [], paintRow: [] };

        publish({ version: 1, tokens: () => tokens(calls) });

        for (const width of [40, 60, 100]) {
            const lines = fixture(calls).renderer.render(width, state).lines;

            for (const line of lines) {
                assert.ok(
                    visibleWidth(line) <= width,
                    `a ${width}-column panel must not exceed it: ${JSON.stringify(line)}`,
                );
            }
        }
    });
});

describe("question panel without the theme tokens", () => {
    function rendered(): string[] {
        return fixture().renderer.render(100, state).lines;
    }

    it("keeps the standalone title and prompt of the panel", () => {
        const lines = unwind(rendered());

        assert.match(lines[1]!, /<bold><text>Questions<\/text><\/bold>/);
        assert.match(lines.join("\n"), /<text><bold>Which database\?<\/bold><\/text>/);
    });

    it("keeps pi's own background for the active tab", () => {
        const lines = unwind(rendered()).join("\n");

        assert.match(
            lines,
            /<bg:userMessageBg><bold><text> □ Storage <\/text><\/bold><\/bg:userMessageBg>/,
        );
    });

    it("draws the same lines for a renderer that publishes no tokens", () => {
        const standalone = rendered();

        publish({ version: 1 });

        assert.deepEqual(fixture().renderer.render(100, state).lines, standalone);
    });

    it("draws the same lines when the tokens throw", () => {
        const standalone = rendered();

        publish({
            version: 1,
            tokens: () => {
                throw new Error("broken tokens");
            },
        });

        assert.deepEqual(fixture().renderer.render(100, state).lines, standalone);
    });

    it("draws the same lines for a renderer of another contract version", () => {
        const standalone = rendered();

        publish({ version: 2, tokens: () => tokens({ stageText: [], inkText: [], paintRow: [] }) });

        assert.deepEqual(fixture().renderer.render(100, state).lines, standalone);
    });
});
