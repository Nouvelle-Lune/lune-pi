import type { MessageRenderer, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import {
    ThemedCard,
    type LuneRecord,
    type LuneToolBlock,
    type LuneToolQaItem,
} from "@lune_99/pi-lune-extensions-core/theme";

import { formatAnswer, questionHeaderPrefix, summarizeText } from "../core/question-format.ts";
import type { AnswerMessageQuestion, AskQuestionAnswer } from "../core/question-types.ts";
import {
    answerReplies,
    answerSummary,
    answeredCount,
    readAnswers,
    readQuestions,
    type PresentedQuestion,
    type PresentedReply,
} from "./tool-presenters.ts";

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

/** The same message in the transcript, which the Lune theme draws as a record. */
export const questionAnswerCard: MessageRenderer<AskQuestionAnswerMessageDetails> = (
    message,
    { expanded },
    theme,
) =>
    new ThemedCard("renderRecord", () => answerRecord(message.details), {
        plain: renderQuestionAnswerMessage(message.details, theme),
        expanded,
        key: message.details ?? message,
        theme,
    });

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

/** Leads the reply to a single question, which the row above it already names. */
const REPLY_LEAD = "›";

/** The replies below the closed row, each beside the question it answers. */
function replyBlocks(replies: readonly PresentedReply[]): LuneToolBlock[] {
    if (replies.length === 0) {
        return [];
    }

    const items = replies.map(({ label, reply }) => ({
        label: replies.length === 1 ? REPLY_LEAD : label,
        value: reply,
    }));

    return [{ kind: "fields", items }];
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

    const summary = answerSummary(questions);
    const detail = skipped
        ? "skipped"
        : `${answeredCount(questions, answers)}/${questions.length} answered`;
    const requestId = typeof details?.requestId === "string" ? details.requestId : undefined;

    return {
        title: skipped ? "Questions skipped" : "Questions answered",
        stage: "agent",
        // A skip settles the request like an answer does; the detail says which one happened.
        status: "done",
        summary,
        detail,
        detailTone: skipped ? "warning" : "success",
        ...(requestId === undefined
            ? {}
            : {
                  subjects: [
                      {
                          id: requestId,
                          label: summary,
                          status: "done" as const,
                          detail,
                      },
                  ],
              }),
        blocks: [{ kind: "qa", items }],
        collapsedBlocks: skipped ? [] : replyBlocks(answerReplies(questions, answers)),
    };
}
