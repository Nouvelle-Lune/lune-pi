import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { QuestionManager } from "./questionManager.ts";

export type QuestionToolName = "ask_user_questions" | "withdraw_user_questions";

/**
 * Which question tools the model is told about in this session.
 *
 * Only the TUI has the panel, so `ask_user_questions` is left out everywhere else. So is
 * `withdraw_user_questions`, unless the session brought a pending question along: the prompt of a
 * print or RPC session can answer that one.
 *
 * A tool that is left out stays active and only its declaration is hidden. Pi records deactivated
 * tools in the session, so the next TUI session would start without them, and activating them
 * there would also bring back a tool that the user had turned off.
 */
export class QuestionToolOffer {
    private readonly pi: ExtensionAPI;
    private readonly manager: QuestionManager;
    private readonly left = new Set<QuestionToolName>();

    constructor(pi: ExtensionAPI, manager: QuestionManager) {
        this.pi = pi;
        this.manager = manager;
    }

    /**
     * Decide for the branch that was just restored. The offer then holds until the next restore,
     * because every change rewrites the prompt and misses its cache.
     */
    update(ctx: ExtensionContext): void {
        const tui = ctx.mode === "tui";
        const changedAsk = this.set("ask_user_questions", tui);
        const changedWithdraw = this.set(
            "withdraw_user_questions",
            tui || this.manager.getPendingRequests().length > 0,
        );

        if (changedAsk || changedWithdraw) {
            // Pi asks `prepareLoadout` again when the active set is applied, and only then.
            this.pi.setActiveTools(this.pi.getActiveTools());
        }
    }

    /** The `prepareLoadout` hook of one question tool. */
    loadoutOf(name: QuestionToolName): { hiddenDeclarations: string[] } | undefined {
        return this.left.has(name) ? { hiddenDeclarations: [name] } : undefined;
    }

    /** Returns whether the offer of this tool changed. */
    private set(name: QuestionToolName, offered: boolean): boolean {
        const changed = this.left.has(name) === offered;

        if (offered) {
            this.left.delete(name);
        } else {
            this.left.add(name);
        }

        return changed;
    }
}
