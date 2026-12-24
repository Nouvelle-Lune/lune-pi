import { createHash } from "node:crypto";

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";

import { LOOP_ENTRY, readEntries } from "./session-entries.ts";

const countsSchema = Type.Object({
    automaticRuns: Type.Integer({ minimum: 0 }),
    stalledRounds: Type.Integer({ minimum: 0 }),
});

export type LoopCounts = Static<typeof countsSchema>;

const NO_COUNTS: LoopCounts = { automaticRuns: 0, stalledRounds: 0 };

/**
 * Bounds what the host starts without the user: rounds that achieve nothing, and automatic runs.
 *
 * The counts are saved because `/reload` must not lift a limit. The results already seen are not:
 * after a reload the first repeated call counts as progress once.
 */
export class LoopGuard {
    private readonly save: (counts: LoopCounts) => void;
    private current: LoopCounts = NO_COUNTS;
    private readonly seen = new Set<string>();
    private progressed = false;

    constructor(save: (counts: LoopCounts) => void) {
        this.save = save;
    }

    get counts(): LoopCounts {
        return this.current;
    }

    restore(entries: readonly SessionEntry[]): void {
        this.current = readEntries(entries, LOOP_ENTRY, countsSchema).at(-1) ?? NO_COUNTS;
        this.seen.clear();
        this.progressed = false;
    }

    /** The user acted, so automatic work may start counting from zero. */
    reset(): void {
        this.update(NO_COUNTS);
    }

    /** A call that returns what an earlier identical call returned is not progress. */
    recordCall(toolName: string, input: unknown, content: unknown): void {
        const digest = createHash("sha256")
            .update(JSON.stringify([toolName, input, content]))
            .digest("base64");
        if (this.seen.has(digest)) return;
        this.seen.add(digest);
        this.progressed = true;
    }

    startRound(): void {
        this.progressed = false;
    }

    endRound(explained: boolean): void {
        if (this.progressed) this.update({ ...this.current, stalledRounds: 0 });
        else if (!explained)
            this.update({ ...this.current, stalledRounds: this.current.stalledRounds + 1 });
        this.startRound();
    }

    recordAutomaticRun(): void {
        this.update({ ...this.current, automaticRuns: this.current.automaticRuns + 1 });
    }

    private update(counts: LoopCounts): void {
        if (
            counts.automaticRuns === this.current.automaticRuns &&
            counts.stalledRounds === this.current.stalledRounds
        )
            return;
        this.current = counts;
        this.save(counts);
    }
}
