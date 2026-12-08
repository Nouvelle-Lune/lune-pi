import type { Theme } from "@earendil-works/pi-coding-agent";

import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { Text } from "@earendil-works/pi-tui";

import { formatAnswer, questionHeaderPrefix, summarizeText } from "../core/question-format.ts";
import type { AnswerMessageQuestion, AskQuestionAnswer } from "../core/question-types.ts";
import {
    answerSummary,
    answeredCount,
    luneThemeRenderer,
    readAnswers,
    readQuestions,
    type LuneRecord,
    type LuneThemeRenderer,
    type LuneToolQaItem,
    type PresentedQuestion,
} from "./lune-theme.ts";

export interface AskQuestionAnswerMessageDetails {
    requestId?: string;
    status?: "answered" | "skipped";
    questions?: AnswerMessageQuestion[];
    answers?: AskQuestionAnswer[];
}

/** Transcript row for the follow-up message that carries answers or a skip. */
export function renderQuestionAnswerMessage(
    details: AskQuestionAnswerMessageDetails | undefined,
    theme: Theme,
): Text {
    const { skipped, questions, answers } = readAnswerMessage(details);

    const lines: string[] = [
        theme.bold(
            skipped
                ? theme.fg("warning", "Questions skipped")
                : theme.fg("success", "Questions answered"),
        ),
    ];

    for (const [index, question] of questions.entries()) {
        lines.push(
            `${theme.fg("muted", questionHeaderPrefix(question))}${theme.fg("text", summarizeText(question.question, 60))}`,
        );

        const answer = formatAnswer(question, answers[index]);

        if (answer !== undefined) {
            lines.push(`    ${theme.fg("text", answer)}`);
        }
    }

    return new Text(lines.join("\n"), 0, 0);
}

export interface QuestionAnswerMessageOptions {
    details: AskQuestionAnswerMessageDetails | undefined;
    /** Follows Pi's global expand toggle. */
    expanded: boolean;
    /** The message's own data, so what a click opened survives pi rebuilding the component. */
    key: object;
    theme: Theme;
}

/**
 * The answer message as a Lune record when Core Theme is on, and as the standalone row otherwise.
 *
 * The theme is looked up on every render because it can be switched while the message stays on
 * screen, and the card is rebuilt when the published renderer changes. A renderer that throws is
 * dropped instead of retried: it must never take the transcript down with it.
 */
export class QuestionAnswerMessageComponent implements Component {
    private readonly options: QuestionAnswerMessageOptions;
    private themed: { renderer: LuneThemeRenderer; component: Component } | undefined;
    private brokenRenderer: LuneThemeRenderer | undefined;

    constructor(options: QuestionAnswerMessageOptions) {
        this.options = options;
    }

    render(width: number): readonly string[] {
        const renderer = luneThemeRenderer();

        if (renderer && renderer !== this.brokenRenderer) {
            try {
                const renderRecord = renderer.renderRecord;

                if (renderRecord) {
                    return this.themedCard(renderer, renderRecord).render(width);
                }
            } catch {
                this.dropRenderer(renderer);
            }
        }

        return this.standalone(width);
    }

    handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
        const renderer = luneThemeRenderer();

        if (!renderer || renderer === this.brokenRenderer) {
            return undefined;
        }

        try {
            const renderRecord = renderer.renderRecord;

            return renderRecord
                ? this.themedCard(renderer, renderRecord).handleMouse?.(event)
                : undefined;
        } catch {
            this.dropRenderer(renderer);

            return undefined;
        }
    }

    invalidate(): void {
        this.themed?.component.invalidate();
        this.themed = undefined;
    }

    private themedCard(
        renderer: LuneThemeRenderer,
        renderRecord: NonNullable<LuneThemeRenderer["renderRecord"]>,
    ): Component {
        if (this.themed?.renderer !== renderer) {
            this.themed = {
                renderer,
                component: renderRecord(
                    answerRecord(this.options.details),
                    { expanded: this.options.expanded, key: this.options.key },
                    this.options.theme,
                ),
            };
        }

        return this.themed.component;
    }

    /**
     * A broken renderer or card is skipped for the rest of the message instead of throwing on
     * every frame; a renderer installed later is a new object and gets its own try.
     */
    private dropRenderer(renderer: LuneThemeRenderer): void {
        this.brokenRenderer = renderer;
        this.themed = undefined;
    }

    /** The module's own row, and the last resort when the theme or the recorded details throw. */
    private standalone(width: number): readonly string[] {
        try {
            return renderQuestionAnswerMessage(this.options.details, this.options.theme).render(
                width,
            );
        } catch {
            // Reads only the status: a plain line cannot fail on a corrupt theme or record.
            return [
                this.options.details?.status === "skipped"
                    ? "Questions skipped"
                    : "Questions answered",
            ];
        }
    }
}

/** Persisted details as the row and the record need them, with corrupt entries dropped. */
function readAnswerMessage(details: AskQuestionAnswerMessageDetails | undefined): {
    skipped: boolean;
    questions: readonly PresentedQuestion[];
    answers: readonly (AskQuestionAnswer | undefined)[];
} {
    return {
        skipped: details?.status === "skipped",
        questions: readQuestions(details?.questions),
        answers: readAnswers(details?.answers),
    };
}

/** The follow-up message in the theme's record vocabulary. */
function answerRecord(details: AskQuestionAnswerMessageDetails | undefined): LuneRecord {
    const { skipped, questions, answers } = readAnswerMessage(details);
    const items: LuneToolQaItem[] = [];

    for (const [index, question] of questions.entries()) {
        const answer = formatAnswer(question, answers[index]);

        items.push({
            header: question.header,
            question: question.question,
            ...(answer === undefined
                ? skipped
                    ? { answer: "(skipped)", answerTone: "dim" as const }
                    : {}
                : { answer }),
        });
    }

    return {
        title: skipped ? "Questions skipped" : "Questions answered",
        stage: "agent",
        // A skip settles the request like an answer does; the detail says which one happened.
        status: "done",
        summary: answerSummary(questions),
        detail: skipped
            ? "skipped"
            : `${answeredCount(questions, answers)}/${questions.length} answered`,
        detailTone: skipped ? "warning" : "success",
        blocks: [{ kind: "qa", items }],
    };
}
