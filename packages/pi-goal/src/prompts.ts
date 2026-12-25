/**
 * Every text the agent reads from this package.
 *
 * The tool texts and the objective are part of the cached prompt prefix. Keep them free of times,
 * counts and settings values, which would change them between requests.
 */
import type { Goal } from "./goal.ts";
import { DEFAULT_MAX_DELAY_MINUTES, DEFAULT_MIN_DELAY_MINUTES } from "./settings.ts";
import { formatClock } from "./time.ts";
import type { ClosedWakeup, Wakeup } from "./wakeup.ts";

const MINUTES_PER_HOUR = 60;

export const goalToolText = {
    description:
        "Report on the goal the user set with /goal. `complete`: every requirement is met; give the evidence for each one. `blocked`: nothing useful is left to do without the user; say exactly what you need. `revise`: the user changed the goal in a later message; give the full new objective and quote their words exactly. Only the user can pause or resume a goal.",
    snippet:
        "Finish the user's goal, report that it is blocked, or record a change they asked for.",
    action: "What to report.",
    evidence:
        "For `complete`: one item per requirement, naming the requirement and what shows that it is met, such as a command and its result.",
    need: "For `blocked`: the decision, access or information that only the user can give.",
    objective: "For `revise`: the full new objective. It replaces the current one.",
    quote: "For `revise`: the user's exact words that ask for the change, copied from a message they typed after the goal was last set or changed.",
};

export const wakeupToolText = {
    description:
        "Schedule one message to yourself in this session. At the set time you receive it and continue. Write it so that it makes sense on its own. `set` stops this run and waits, unless you pass `wait: false` to keep working. While you wait, results from background commands and subagents still arrive as soon as they are ready, and the wakeup stays set until it fires or you change it. `wait` waits for the wakeup already set. `cancel` removes it. There is one wakeup per session, and setting another replaces it. Waiting uses no model calls, so do not poll.",
    snippet: "Wait without polling: stop now and receive a message from yourself at a set time.",
    action: "`set` schedules a wakeup, `wait` stops now and waits for the one already set, `cancel` removes it.",
    delayMinutes: `For \`set\`: minutes from now, normally ${DEFAULT_MIN_DELAY_MINUTES} minute to ${DEFAULT_MAX_DELAY_MINUTES / MINUTES_PER_HOUR} hours. When you wait for background work, use the latest time at which you want to check on it.`,
    message: "For `set`: what you should know and do when it arrives.",
    wait: "For `set`: true, the default, ends this run now and waits. false only schedules the wakeup, and you keep working.",
    replace:
        "For `set`: true replaces a wakeup that was set outside the current goal. Without it, that wakeup is kept and the call is refused.",
};

export function objectiveText(goal: Goal): string {
    return [
        `The user's goal, revision ${goal.revision}. It replaces any earlier version, including one in a summary.`,
        `<objective>\n${goal.objective}\n</objective>`,
        "Work until it is met. You choose the plan. Ending your turn does not end the goal: you will be asked to continue unless you called `goal` with `complete` or `blocked`, or declared a wait with `wakeup`. Declare a wait for background commands and subagents too. The goal does not widen what you are allowed to do.",
    ].join("\n\n");
}

export function continuationText(pending: Wakeup | undefined, now: number): string {
    return [
        "The goal is still open and you stopped without saying why. Take the next step. If you are waiting, declare it with `wakeup`. If only the user can unblock you, call `goal` with `blocked`.",
        ...(pending
            ? [
                  `A wakeup is set for ${formatClock(pending.dueAt, now)}. It does not count as waiting until you call \`wakeup\` with \`wait\`.`,
              ]
            : []),
    ].join(" ");
}

export type RestartReason = "set" | "edited" | "resumed" | "compacted" | "reloaded";

export function restartText(reason: RestartReason): string {
    switch (reason) {
        case "set":
        case "edited":
            return "Start on the goal above.";
        case "resumed":
            return "The user resumed the goal. Continue with it.";
        case "compacted":
            return "The conversation was compacted while you were working. Continue with the goal.";
        case "reloaded":
            return "The extensions were reloaded. Continue with the goal.";
    }
}

export const pausedNotice =
    "The goal is paused. Do not continue it unless the user asks for that work. Only the user can resume it, with /goal resume or /goal edit.";

export const stalledNotice = (reason: string) =>
    `The goal stopped, because it went on by itself for too long: ${reason}. It waits for the user.`;

export const clearedNotice =
    "The user ended the goal. Do not continue it unless they ask for that work.";

export function standaloneWakeupNotice(wakeup: Wakeup, now: number): string {
    return `A wakeup from before this goal is still set for ${formatClock(wakeup.dueAt, now)}: "${wakeup.message}" It is separate from the goal. To wait for another time, set a new one with \`replace: true\`.`;
}

export function wakeupText(wakeup: Wakeup, now: number): string {
    return `Your wakeup, set at ${formatClock(wakeup.setAt, now)} for ${formatClock(wakeup.dueAt, now)}:\n\n${wakeup.message}`;
}

export const goalReplies = {
    noGoal: "There is no goal. Only the user can set one, with /goal.",
    paused: "The goal is paused, so it cannot be changed or finished. Only the user can resume it, with /goal resume or /goal edit.",
    messageWaiting:
        "Not finished: the user sent a message that you have not read yet. It arrives after this call. Read it, then decide whether the goal is met.",
    missing: (field: string, action: string) => `\`${action}\` needs \`${field}\`.`,
    quoteNotFound:
        "The quote was not found in a message the user typed after the goal was last set or changed. Copy their words exactly. If they did not ask for a change, keep the goal as it is.",
    completed: (cancelled: Wakeup | undefined, now: number) =>
        [
            "The goal is finished. Write your final reply to the user now: what was done and the evidence.",
            ...(cancelled ? [`Its wakeup was cancelled. ${describeWakeup(cancelled, now)}`] : []),
        ].join(" "),
    blocked: "Recorded. The user sees what you need, and the goal waits for them.",
    revised: (revision: number) =>
        `The goal is now revision ${revision}. The user was shown the change. Continue with the new objective.`,
};

export const wakeupReplies = {
    set: (wakeup: Wakeup, options: { wait: boolean; replaced?: Wakeup }, now: number) =>
        [
            `Wakeup set for ${formatClock(wakeup.dueAt, now)}${wakeup.goalId ? ", for the current goal" : ""}.`,
            options.wait ? "You are waiting now." : "You are not waiting, so keep working.",
            ...(options.replaced
                ? [`It replaced another wakeup. ${describeWakeup(options.replaced, now)}`]
                : []),
        ].join(" "),
    waiting: (wakeup: Wakeup, now: number) =>
        `You are waiting for the wakeup at ${formatClock(wakeup.dueAt, now)}.`,
    cancelled: (wakeup: Wakeup, now: number) => `Wakeup cancelled. ${describeWakeup(wakeup, now)}`,
    nothingPending: (last: ClosedWakeup | undefined, now: number) =>
        last
            ? `No wakeup is set. The last one was ${last.outcome} at ${formatClock(last.at, now)}. ${describeWakeup(last.wakeup, now)}`
            : "No wakeup is set.",
    delayOutOfRange: (min: number, max: number) =>
        `\`delay_minutes\` must be between ${min} and ${max}.`,
    limitReached: (limit: number) =>
        `No wakeup was set: ${limit} automatic runs have passed since the user last acted. Tell the user where things stand and end your turn.`,
    wouldReplaceStandalone: (wakeup: Wakeup, now: number) =>
        `No wakeup was set, because one from outside this goal is pending. ${describeWakeup(wakeup, now)} Wait for it with \`wait\`, or pass \`replace: true\` and carry over what still matters in its message.`,
    oneShotSession:
        "No wakeup was set: Pi exits when this run ends, so it would never arrive. Do the waiting inside this run, for example with a command that waits.",
};

function describeWakeup(wakeup: Wakeup, now: number): string {
    return `It was set for ${formatClock(wakeup.dueAt, now)} with this message: "${wakeup.message}".`;
}
