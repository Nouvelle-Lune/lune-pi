import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { MessageDelivery, type DeliveredMessage } from "@lune_99/pi-lune-extensions-core/delivery";

import { formatAnswerMessage } from "./question-format.ts";
import { toAnswerMessageQuestion, type QuestionManager } from "./questionManager.ts";
import type { AskQuestionRequest } from "./question-types.ts";

/** Custom message type carrying answers (or a skip) back to the model. */
export const ASK_QUESTION_ANSWER_MESSAGE = "pi-ask-question-answer";

/**
 * Delivers the settled requests of one session to its agent, one message per request.
 *
 * The manager's outbox is durable, so an answer survives Pi closing before the session holds it.
 * The active branch is the only acknowledgement: a request leaves the outbox once its message is
 * really there. Matching is by requestId, so one request's message says nothing about another's.
 */
export class QuestionDelivery {
    private readonly manager: QuestionManager;
    private readonly ctx: ExtensionContext;
    private readonly delivery: MessageDelivery;
    private readonly unsubscribe: () => void;
    /** Requests that Pi has a message for, although the branch may not show it yet. */
    private readonly handedOver = new Set<string>();

    constructor(pi: ExtensionAPI, manager: QuestionManager, ctx: ExtensionContext) {
        this.manager = manager;
        this.ctx = ctx;
        this.delivery = new MessageDelivery(pi, ctx, {
            take: () => this.take(),
            // The user answers one request at a time, so there is nothing to wait for.
            quietMs: 0,
        });
        this.unsubscribe = manager.subscribe((event) => {
            // A request answered into a waiting tool call has no outbox entry: the tool result
            // already carries the answer.
            if (
                (event.type === "request-answered" || event.type === "request-skipped") &&
                manager.get(event.id)
            ) {
                this.delivery.request();
            }
        });
    }

    /**
     * Compare the restored outbox with the active branch, after a session start or a tree move:
     * what the branch holds is released, and the rest is delivered.
     */
    reconcile(): void {
        this.handedOver.clear();
        this.releaseDelivered();

        if (this.manager.getUndeliveredRequests().length > 0) {
            this.delivery.request();
        }
    }

    /** Release the settled requests whose answer message the active branch holds. */
    releaseDelivered(): void {
        const undelivered = this.manager.getUndeliveredRequests();

        if (undelivered.length === 0) {
            return;
        }

        const committed = committedRequestIds(this.ctx);

        for (const { id } of undelivered) {
            if (committed.has(id)) {
                this.manager.acknowledgeDelivery(id);
            }
        }
    }

    dispose(): void {
        this.unsubscribe();
        this.delivery.dispose();
    }

    private take(): DeliveredMessage[] {
        this.releaseDelivered();

        const waiting = this.manager
            .getUndeliveredRequests()
            .filter(({ id }) => !this.handedOver.has(id));

        for (const { id } of waiting) {
            this.handedOver.add(id);
        }

        return waiting.map(answerMessage);
    }
}

function answerMessage(request: Readonly<AskQuestionRequest>): DeliveredMessage {
    return {
        customType: ASK_QUESTION_ANSWER_MESSAGE,
        content: formatAnswerMessage(request),
        display: true,
        details: {
            requestId: request.id,
            status: request.status,
            questions: request.questions.map(toAnswerMessageQuestion),
            answers: request.answers,
        },
    };
}

/** Request ids of the answer messages the active branch really holds. */
export function committedRequestIds(ctx: ExtensionContext): Set<string> {
    const ids = new Set<string>();

    for (const entry of ctx.sessionManager.getBranch()) {
        if (entry.type !== "custom_message" || entry.customType !== ASK_QUESTION_ANSWER_MESSAGE) {
            continue;
        }

        const requestId = answerRequestId(entry.details);

        if (requestId !== undefined) {
            ids.add(requestId);
        }
    }

    return ids;
}

/** The stable identity of an answer message; details without a string requestId never match. */
function answerRequestId(details: unknown): string | undefined {
    if (details === null || typeof details !== "object") {
        return undefined;
    }

    const candidate = details as { requestId?: unknown };

    return typeof candidate.requestId === "string" ? candidate.requestId : undefined;
}
