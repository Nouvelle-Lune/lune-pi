import { defineTool } from "@earendil-works/pi-coding-agent";

import { Text } from "@earendil-works/pi-tui";

import { committedRequestIds } from "../core/question-delivery.ts";
import { requestHeaders, singleLine, summarizeText } from "../core/question-format.ts";
import type { QuestionManager } from "../core/questionManager.ts";
import type { QuestionToolOffer } from "../core/tool-offer.ts";

import Type from "typebox";

export type WithdrawUserQuestionsDetails =
    | {
          status: "withdrawn";
          requestId: string;
          headers: string;
          reason: string;
      }
    | {
          /** The user answered or skipped first; the answer reaches the model anyway. */
          status: "too-late";
          requestId: string;
      }
    | {
          status: "refused";
          requestId: string;
      };

/**
 * Lets the agent take back its own pending question. In the TUI it is offered whether or not one is
 * pending: switching tools on and off within a session changes the system prompt and breaks its
 * cache. `QuestionToolOffer` decides for the other modes.
 */
export function withdrawUserQuestions(manager: QuestionManager, offer: QuestionToolOffer) {
    return defineTool({
        name: "withdraw_user_questions",
        label: "Withdraw User Questions",
        description:
            "Withdraw your own pending ask_user_questions request by its request id when it no longer needs the user's answer.",

        promptSnippet: "Withdraw your own pending question when it no longer needs the user.",

        promptGuidelines: [
            "Before replying to any user message, check each pending ask_user_questions request separately and withdraw only those the message answers, cancels, or invalidates.",
            "Also withdraw a pending request when a file, tool, or test answers it or the plan changes; to improve a question, withdraw it before asking again.",
            "Keep a pending request when the user is slow, defers the panel, or sends an unrelated message; never withdraw to decide a user-owned question yourself, and withdraw to use a default only when the user explicitly opts out, stating which default and why.",
        ],
        parameters: withdrawUserQuestionsSchema,
        // It closes the shared panel, so it runs alone like `ask_user_questions`.
        exposure: "model-only",
        executionMode: "sequential",
        prepareLoadout: () => offer.loadoutOf("withdraw_user_questions"),

        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
            const requestId = params.requestId.trim();
            const reason = singleLine(params.reason);
            const outcome = manager.withdraw(requestId, reason);

            if (outcome.status === "withdrawn") {
                return {
                    content: [
                        {
                            type: "text" as const,
                            text: `Withdrew request ${requestId}. The user will not answer it.`,
                        },
                    ],
                    details: {
                        status: "withdrawn",
                        requestId,
                        headers: requestHeaders(outcome.request),
                        reason,
                    } as WithdrawUserQuestionsDetails,
                };
            }

            if (outcome.status === "waiting") {
                return refused(
                    requestId,
                    `Request ${requestId} cannot be withdrawn: a blocking ask_user_questions call waits on it.`,
                );
            }

            // A settled request leaves the outbox once its message is on the branch, so the
            // branch is what still knows about it.
            const inConversation = committedRequestIds(ctx).has(requestId);

            if (outcome.status === "unknown" && !inConversation) {
                return refused(requestId, `No pending question request has id ${requestId}.`);
            }

            const settled =
                outcome.status !== "settled"
                    ? "answered or skipped"
                    : outcome.request.status === "skipped"
                      ? "skipped"
                      : "answered";

            return {
                content: [
                    {
                        type: "text" as const,
                        text: [
                            `Too late: the user already ${settled} request ${requestId}.`,
                            inConversation
                                ? "The answer message is already in the conversation."
                                : "The answer message will arrive as a follow-up message.",
                        ].join(" "),
                    },
                ],
                details: { status: "too-late", requestId } as WithdrawUserQuestionsDetails,
            };
        },

        renderCall(args, theme, _context) {
            // Pi renders the call while the model still streams its arguments.
            const requestId = typeof args.requestId === "string" ? args.requestId : "";

            return new Text(
                theme.fg("toolTitle", theme.bold("withdraw_user_questions ")) +
                    theme.fg("muted", summarizeText(requestId, 40)),
                0,
                0,
            );
        },

        renderResult(result, _options, theme, _context) {
            const details = result.details as WithdrawUserQuestionsDetails | undefined;
            const text = result.content[0]?.type === "text" ? result.content[0].text : "";

            if (details?.status === "withdrawn") {
                return new Text(
                    theme.bold(theme.fg("warning", "Question withdrawn")) +
                        theme.fg(
                            "muted",
                            [details.headers, details.reason]
                                .filter((part) => part.length > 0)
                                .map((part) => ` · ${summarizeText(part, 60)}`)
                                .join(""),
                        ),
                    0,
                    0,
                );
            }

            return new Text(
                theme.fg(details?.status === "too-late" ? "warning" : "error", text),
                0,
                0,
            );
        },
    });
}

function refused(requestId: string, text: string) {
    return {
        content: [{ type: "text" as const, text }],
        details: { status: "refused", requestId } as WithdrawUserQuestionsDetails,
        isError: true,
    };
}

const withdrawUserQuestionsSchema = Type.Object(
    {
        requestId: Type.String({
            minLength: 1,
            description: "The request id from the ask_user_questions result.",
        }),

        reason: Type.String({
            minLength: 1,
            description:
                "Short reason shown to the user, summarizing the chat answer when applicable, such as 'answered in chat: use SQLite', 'answered by the test run', or 'replaced by a clearer question'.",
        }),
    },
    { additionalProperties: false },
);
