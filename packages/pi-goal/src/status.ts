import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import type { Goal, GoalPause, GoalStop } from "./goal.ts";
import type { LoopCounts } from "./loop-guard.ts";
import { GOAL_ENTRY } from "./session-entries.ts";
import { formatClock, formatDuration } from "./time.ts";
import type { Wakeup } from "./wakeup.ts";

const PAUSE_TEXT: Record<GoalPause["cause"], string> = {
    user: "",
    aborted: "",
    failed: ", the run failed",
    reopened: ", session reopened",
    forked: ", session forked",
    moved: ", moved in the session tree",
    refused: ", could not continue",
};

export function describePause(pause: GoalPause): string {
    return PAUSE_TEXT[pause.cause];
}

/** Nobody asked for this pause: something went wrong. */
export function isFailure(pause: GoalPause): boolean {
    return pause.cause === "failed" || pause.cause === "refused";
}

/** How a goal stands, the same wherever it shows. */
export type Standing = "working" | GoalStop["kind"] | "paused" | "failed" | "met" | "ended";

export function standingOf(goal: Goal): Standing {
    if (goal.state === "finished") return goal.evidence ? "met" : "ended";
    if (goal.state === "paused") return goal.pause && isFailure(goal.pause) ? "failed" : "paused";
    return goal.stop?.kind ?? "working";
}

/** One line for Pi's footer. */
export function statusLine(
    goal: Goal | undefined,
    wakeup: Wakeup | undefined,
    now: number,
): string | undefined {
    const at = wakeup && formatClock(wakeup.dueAt, now);
    if (!goal || goal.state === "finished") return at && `Wakeup: ${at}`;
    const state = describeState(goal);
    if (goal.stop?.kind === "waiting") return `Goal: ${state}${at ? ` until ${at}` : ""}`;
    return `Goal: ${state}${at ? ` · wakeup ${at}` : ""}`;
}

export function describeState(goal: Goal): string {
    if (goal.state === "finished") return "finished";
    if (goal.state === "paused") return `paused${goal.pause ? describePause(goal.pause) : ""}`;
    switch (goal.stop?.kind) {
        case "waiting":
            return "waiting";
        case "blocked":
            return "needs you";
        case "stalled":
            return "stalled";
        case undefined:
            return "working";
    }
}

export interface GoalReport {
    goal: Goal;
    wakeup: Wakeup | undefined;
    counts: LoopCounts;
    automaticRunLimit: number;
    branch: readonly SessionEntry[];
    now: number;
}

/** The answer to `/goal`. */
export function describeGoal(report: GoalReport): string {
    const { goal, wakeup, counts, automaticRunLimit, branch, now } = report;
    const usage = usageSince(branch, goal);
    const reason =
        goal.pause?.detail ??
        (goal.stop?.kind === "blocked" ? goal.stop.need : undefined) ??
        (goal.stop?.kind === "stalled" ? goal.stop.reason : undefined);
    return [
        `Goal (revision ${goal.revision}): ${goal.objective}`,
        `State: ${describeState(goal)}${reason ? `\n  ${reason}` : ""}`,
        ...(goal.evidence
            ? [`Evidence:\n${goal.evidence.map((item) => `  - ${item}`).join("\n")}`]
            : []),
        ...(wakeup ? [describeWakeup(wakeup, now)] : []),
        `Automatic runs since you last acted: ${counts.automaticRuns} of ${automaticRunLimit}`,
        `Set ${formatDuration(now - goal.setAt)} ago`,
        `Tokens: ${formatTokens(usage.input)} in, ${formatTokens(usage.output)} out, ${formatTokens(usage.cached)} from cache`,
    ].join("\n");
}

export function describeWakeup(wakeup: Wakeup, now: number): string {
    const owner = wakeup.goalId ? "for the goal" : "standalone";
    return `Wakeup at ${formatClock(wakeup.dueAt, now)} (${owner}): ${wakeup.message}`;
}

function usageSince(branch: readonly SessionEntry[], goal: Goal) {
    const start = branch.findIndex(
        (entry) =>
            entry.type === "custom" &&
            entry.customType === GOAL_ENTRY &&
            (entry.data as Goal).id === goal.id,
    );
    const total = { input: 0, output: 0, cached: 0 };
    for (const entry of branch.slice(start)) {
        if (entry.type !== "message" || entry.message.role !== "assistant") continue;
        const { usage } = entry.message;
        total.input += usage.input + usage.cacheWrite;
        total.output += usage.output;
        total.cached += usage.cacheRead;
    }
    return total;
}

const TOKEN_FORMAT = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

/** `412k` and `1.2M`, as Pi writes them. */
export function formatTokens(count: number): string {
    return TOKEN_FORMAT.format(count).replace("K", "k");
}
