import { randomUUID } from "node:crypto";

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";

import { readEntries, WAKEUP_ENTRY } from "./session-entries.ts";

const wakeupSchema = Type.Object({
    id: Type.String(),
    /** A fork copies the entries, so the session that set a wakeup is part of its identity. */
    sessionId: Type.String(),
    /** The goal that was active when it was set. Absent for a standalone wakeup. */
    goalId: Type.Optional(Type.String()),
    setAt: Type.Number(),
    dueAt: Type.Number(),
    message: Type.String(),
});

const outcomeSchema = Type.Union([
    Type.Literal("delivered"),
    Type.Literal("cancelled"),
    Type.Literal("replaced"),
    Type.Literal("missed"),
]);

const wakeupEntrySchema = Type.Union([
    Type.Object({ kind: Type.Literal("set"), wakeup: wakeupSchema }),
    Type.Object({
        kind: Type.Literal("closed"),
        id: Type.String(),
        outcome: outcomeSchema,
        at: Type.Number(),
    }),
]);

export type Wakeup = Static<typeof wakeupSchema>;
export type WakeupOutcome = Static<typeof outcomeSchema>;
export type WakeupEntry = Static<typeof wakeupEntrySchema>;

export interface ClosedWakeup {
    wakeup: Wakeup;
    outcome: WakeupOutcome;
    at: number;
}

export function createWakeup(options: Omit<Wakeup, "id">): Wakeup {
    return { id: randomUUID(), ...options };
}

/**
 * Pass every entry of the session, not the branch: moving in the tree must not bring back a wakeup
 * that was already delivered or cancelled on another branch.
 */
export function readWakeups(entries: readonly SessionEntry[]): {
    pending: Wakeup | undefined;
    lastClosed: ClosedWakeup | undefined;
} {
    let pending: Wakeup | undefined;
    let lastClosed: ClosedWakeup | undefined;
    for (const entry of readEntries(entries, WAKEUP_ENTRY, wakeupEntrySchema)) {
        if (entry.kind === "set") {
            pending = entry.wakeup;
        } else if (pending?.id === entry.id) {
            lastClosed = { wakeup: pending, outcome: entry.outcome, at: entry.at };
            pending = undefined;
        }
    }
    return { pending, lastClosed };
}
