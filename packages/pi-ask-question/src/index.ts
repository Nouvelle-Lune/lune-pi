import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { registerQuestionCommand } from "./commands/question.ts";
import { ASK_QUESTION_ANSWER_MESSAGE, QuestionDelivery } from "./core/question-delivery.ts";
import { QuestionManager } from "./core/questionManager.ts";
import { askUserQuestions } from "./tools/ask-user-questions.ts";
import { withdrawUserQuestions } from "./tools/withdraw-user-questions.ts";
import { acquireQuestionToolPresenters } from "./tui/lune-theme.ts";
import { QuestionPanels } from "./tui/panel/question-panel.ts";
import {
    QuestionAnswerMessageComponent,
    type AskQuestionAnswerMessageDetails,
} from "./tui/question-answer-message.ts";
import { createQuestionDockContribution } from "./tui/question-dock-contribution.ts";

export default function (pi: ExtensionAPI): void {
    installAskQuestion(pi);
}

/**
 * Register the extension on `pi` and return the question manager of this load.
 *
 * The manager and the panel ownership belong to the load, not to the module: Pi reuses a loaded
 * module for the sessions it starts in the same working directory, subagent runs included, and
 * each of them owns its questions.
 */
export function installAskQuestion(pi: ExtensionAPI): QuestionManager {
    const questionManager = new QuestionManager();
    const panels = new QuestionPanels(questionManager);

    /**
     * Write the question state, and report a failure instead of throwing it.
     *
     * Everything that persists does a lifecycle step right after - the overlay closes, the
     * session shuts down, the branch switches - and a throw from `appendEntry` would leave
     * that step half done. The user still has to learn that the state will not survive a
     * restart, so the failure is shown rather than dropped.
     */
    const persist = (ctx: ExtensionContext): void => {
        try {
            questionManager.persist(pi);
        } catch (error) {
            ctx.ui.notify(
                `Question state could not be saved: ${error instanceof Error ? error.message : String(error)}`,
                "error",
            );
        }
    };

    const dock = createQuestionDockContribution(questionManager, panels, persist);

    let unsubscribeManager: (() => void) | undefined;
    let delivery: QuestionDelivery | undefined;

    const unsubscribe = (): void => {
        unsubscribeManager?.();
        unsubscribeManager = undefined;
        delivery?.dispose();
        delivery = undefined;
    };

    // Registered at load, so the tools present themselves as soon as the first card renders;
    // the registry is global, so the release is what keeps a reload or a disable from leaking.
    let releasePresenters: (() => void) | undefined = acquireQuestionToolPresenters();

    const releaseToolPresenters = (): void => {
        releasePresenters?.();
        releasePresenters = undefined;
    };

    pi.on("session_start", (_event, ctx) => {
        // A load that outlived its previous session registers again for this one.
        releasePresenters ??= acquireQuestionToolPresenters();

        // The previous session's listeners close over its ctx and a duplicate subscription
        // would render and persist twice per event, so they go first - before the state
        // changes below would wake them.
        unsubscribe();
        dock.detach({ retired: true });

        // A session starts from the question state recorded on its branch.
        questionManager.restore(ctx);
        dock.attach(ctx);

        unsubscribeManager = questionManager.subscribe(
            (event) => {
                try {
                    // `requests-cleared` is the session-boundary reset, not a state change;
                    // writing an empty snapshot there would shadow the pending questions of
                    // the branch being restored.
                    if (event.type !== "requests-cleared") {
                        persist(ctx);
                    }
                } finally {
                    // A snapshot that failed must not also leave the dock showing stale order.
                    dock.refresh();
                }
            },
            (error) => {
                // Persistence reports its own failures; this is for a listener that threw for
                // another reason, such as the dock render.
                ctx.ui.notify(
                    `Question dock could not be updated: ${error instanceof Error ? error.message : String(error)}`,
                    "error",
                );
            },
        );

        // A session can start with settled answers whose message never reached the previous one.
        delivery = new QuestionDelivery(pi, questionManager, ctx);
        delivery.reconcile();
    });

    // The delivered answers leave the outbox here instead of riding along in every snapshot until
    // the next session start.
    pi.on("agent_settled", () => {
        delivery?.releaseDelivered();
    });

    pi.on("session_shutdown", (_event, ctx) => {
        // Drafts change without a manager event, so the final snapshot is written here.
        persist(ctx);
        unsubscribe();
        releaseToolPresenters();
        dock.detach();
        // A panel that is still up belongs to the session that ends; the reset stops it from
        // continuing after the boundary.
        panels.reset();
        questionManager.clearAll();
    });

    pi.on("session_before_tree", (_event, ctx) => {
        persist(ctx);
    });

    pi.on("session_tree", (_event, ctx) => {
        // The branch changed under the overlay, so a panel that is still up belongs to the
        // branch being left; the reset stops it from continuing into this one.
        panels.reset();
        questionManager.clearAll();
        questionManager.restore(ctx);

        // Reconciliation reads the branch that is active now, never the one being left:
        // branch A's undelivered answers must not be sent into branch B.
        delivery?.reconcile();

        dock.refresh();
    });

    pi.registerTool(askUserQuestions(questionManager, panels, persist));
    pi.registerTool(withdrawUserQuestions(questionManager));
    registerQuestionCommand(pi, questionManager, panels, persist);

    pi.registerMessageRenderer<AskQuestionAnswerMessageDetails>(
        ASK_QUESTION_ANSWER_MESSAGE,
        (message, options, theme) =>
            new QuestionAnswerMessageComponent({
                details: message.details,
                expanded: options.expanded,
                // The message's own data outlives the component pi rebuilds on every invalidation.
                key: message.details ?? message,
                theme,
            }),
    );

    return questionManager;
}
