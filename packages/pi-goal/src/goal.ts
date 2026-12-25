import { randomUUID } from "node:crypto";

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";

import { GOAL_ENTRY, readEntries } from "./session-entries.ts";

/** Why an active goal is idle. A new message in the conversation removes it. */
const stopSchema = Type.Union([
    Type.Object({ kind: Type.Literal("waiting") }),
    Type.Object({ kind: Type.Literal("blocked"), need: Type.String() }),
    Type.Object({ kind: Type.Literal("stalled"), reason: Type.String() }),
]);

const pauseSchema = Type.Object({
    cause: Type.Union([
        Type.Literal("user"),
        Type.Literal("aborted"),
        Type.Literal("failed"),
        Type.Literal("reopened"),
        Type.Literal("forked"),
        Type.Literal("moved"),
        Type.Literal("refused"),
    ]),
    detail: Type.Optional(Type.String()),
});

const goalSchema = Type.Object({
    id: Type.String(),
    revision: Type.Integer({ minimum: 1 }),
    objective: Type.String(),
    state: Type.Union([Type.Literal("active"), Type.Literal("paused"), Type.Literal("finished")]),
    setAt: Type.Number(),
    stop: Type.Optional(stopSchema),
    pause: Type.Optional(pauseSchema),
    /** Only when the agent finished it. `/goal clear` leaves no evidence. */
    evidence: Type.Optional(Type.Array(Type.String())),
});

export type Goal = Static<typeof goalSchema>;
export type GoalStop = Static<typeof stopSchema>;
export type GoalPause = Static<typeof pauseSchema>;

export function createGoal(objective: string, now: number): Goal {
    return { id: randomUUID(), revision: 1, objective, state: "active", setAt: now };
}

/** A new revision is always active: only the user or a quote from the user can cause one. */
export function reviseGoal(goal: Goal, objective: string): Goal {
    return { ...activateGoal(goal), revision: goal.revision + 1, objective };
}

export function activateGoal(goal: Goal): Goal {
    const { pause: _pause, stop: _stop, ...rest } = goal;
    return { ...rest, state: "active" };
}

export function stopGoal(goal: Goal, stop: GoalStop): Goal {
    return { ...goal, stop };
}

export function pauseGoal(goal: Goal, pause: GoalPause): Goal {
    const { stop: _stop, ...rest } = goal;
    return { ...rest, state: "paused", pause };
}

export function finishGoal(goal: Goal, evidence?: string[]): Goal {
    const { pause: _pause, stop: _stop, ...rest } = goal;
    return { ...rest, state: "finished", ...(evidence && { evidence }) };
}

/** Pass the active branch: the goal belongs to the conversation the user is in. */
export function readGoal(branch: readonly SessionEntry[]): Goal | undefined {
    return readEntries(branch, GOAL_ENTRY, goalSchema).at(-1);
}

/** The text that the goal's current revision replaced. */
export function readPreviousObjective(
    branch: readonly SessionEntry[],
    goal: Goal,
): string | undefined {
    return readEntries(branch, GOAL_ENTRY, goalSchema).findLast(
        (entry) => entry.id === goal.id && entry.revision < goal.revision,
    )?.objective;
}
