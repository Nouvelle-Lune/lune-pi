/** The runs a goal has had, read back from the conversation. */
import type { SessionEntry } from "@earendil-works/pi-coding-agent";

import type { Goal } from "./goal.ts";
import { NOTE_MESSAGE, type NoteDetails } from "./note.ts";
import { OBJECTIVE_MESSAGE, readObjectiveDetails } from "./objective.ts";
import type { RestartReason } from "./prompts.ts";
import { GOAL_ENTRY, WAKEUP_ENTRY } from "./session-entries.ts";
import { formatClock } from "./time.ts";
import type { Wakeup, WakeupEntry } from "./wakeup.ts";

export interface GoalRun {
    readonly number: number;
    /** What started it, as a sentence. Absent when nothing in the conversation tells. */
    readonly start: string | undefined;
    readonly startedAt: number;
    endedAt: number;
    calls: number;
    /** Without what the provider read from its cache. */
    tokens: number;
    /** The last thing the agent said. */
    words?: string;
    /** The agent ended its turn, so the next message starts another run. */
    spoke: boolean;
    /** The goal as the run left it. Absent when the run only ended, or still goes on. */
    end?: Goal;
    /** What it waits for, when it ended with waiting. */
    wakeup?: Wakeup;
    /** IDs of the wakeups it set. */
    readonly wakeupsSet: string[];
}

export interface GoalHistory {
    readonly runs: readonly GoalRun[];
    readonly finishedAt: number | undefined;
}

interface RunStart {
    readonly text: string;
    /** Any extension can send a message between runs, so a better reason replaces this one. */
    readonly vague?: boolean;
}

const RESTARTS: Record<RestartReason, string> = {
    set: "Started when you set the goal",
    edited: "Started when the goal changed",
    resumed: "Started by /goal resume",
    compacted: "Went on after /compact",
    reloaded: "Went on after /reload",
};

export function readHistory(branch: readonly SessionEntry[], goalId: string): GoalHistory {
    const runs: GoalRun[] = [];
    let goal: Goal | undefined;
    let run: GoalRun | undefined;
    let start: (RunStart & { at: number }) | undefined;
    let wakeup: Wakeup | undefined;
    let finishedAt: number | undefined;

    for (const entry of branch) {
        const at = Date.parse(entry.timestamp);
        if (entry.type === "custom" && entry.customType === WAKEUP_ENTRY) {
            const data = entry.data as WakeupEntry;
            if (data.kind === "set") {
                wakeup = data.wakeup;
                run?.wakeupsSet.push(wakeup.id);
            } else if (data.id === wakeup?.id) wakeup = undefined;
        } else if (entry.type === "custom" && entry.customType === GOAL_ENTRY) {
            const next = entry.data as Goal;
            const running = goal !== undefined && isOpen(goal);
            if (next.id === goalId) goal = next;
            else if (goal) break;
            else continue;
            if (goal.state === "finished") finishedAt = at;
            if (!isOpen(goal)) {
                if (start && running) {
                    // Stopped before the first answer.
                    run = createRun(runs.length + 1, start, start.at);
                    runs.push(run);
                }
                start = undefined;
                if (run && !run.end) {
                    run.end = goal;
                    if (goal.stop?.kind === "waiting" && wakeup) run.wakeup = wakeup;
                }
            }
        }
        if (!goal) continue;

        const active = goal.state === "active";
        const between = !run || run.end !== undefined || run.spoke;
        const cause = between ? startOf(entry, run) : undefined;
        if (cause && active) {
            if (!start || start.vague) start = { ...cause, at };
        } else if (cause) {
            // The user talks about something else, or goes on after the goal was met.
            run = undefined;
        }
        if (entry.type !== "message") continue;

        const { message } = entry;
        if (message.role === "assistant") {
            // The rest of a stopped run can come after the goal was resumed. It starts no run.
            const rest = message.stopReason === "aborted";
            if (active && (start || (between && !rest))) {
                run = createRun(runs.length + 1, start, at);
                runs.push(run);
                start = undefined;
            }
            if (!run) continue;
            const { content, stopReason, usage } = message;
            const words = content.flatMap((part) => (part.type === "text" ? [part.text] : []));
            run.calls += content.filter((part) => part.type === "toolCall").length;
            run.tokens += usage.input + usage.cacheWrite + usage.output;
            run.words = words.join("\n").trim() || run.words;
            run.spoke = stopReason === "stop";
            run.endedAt = at;
        } else if (message.role === "toolResult" && run) {
            run.endedAt = at;
        }
    }
    // The model has not answered yet.
    if (start && goal && isOpen(goal)) runs.push(createRun(runs.length + 1, start, start.at));
    return { runs, finishedAt };
}

/** A run works on the goal, or is about to. */
function isOpen(goal: Goal): boolean {
    return goal.state === "active" && !goal.stop;
}

function createRun(number: number, start: (RunStart & { at: number }) | undefined, at: number) {
    const run: GoalRun = {
        number,
        start: start?.text,
        startedAt: start?.at ?? at,
        endedAt: at,
        calls: 0,
        tokens: 0,
        spoke: false,
        wakeupsSet: [],
    };
    return run;
}

/** Why a run starts with this entry, or undefined for an entry that starts none. */
function startOf(entry: SessionEntry, previous: GoalRun | undefined): RunStart | undefined {
    if (entry.type === "message" && entry.message.role === "user") {
        const asked = previous?.end?.stop?.kind === "blocked";
        return { text: `Started by your ${asked ? "answer" : "message"}` };
    }
    if (entry.type !== "custom_message") return undefined;
    if (entry.customType === OBJECTIVE_MESSAGE) {
        // A hidden copy only puts the objective back after a compaction.
        if (!entry.display) return undefined;
        const revised = readObjectiveDetails(entry.details)?.previous !== undefined;
        return { text: RESTARTS[revised ? "edited" : "set"] };
    }
    if (entry.customType !== NOTE_MESSAGE)
        return { text: "Started by a background message", vague: true };
    const event = (entry.details as NoteDetails | undefined)?.event;
    switch (event?.kind) {
        case "continued":
            return {
                text: previous
                    ? `Went on by itself after run ${previous.number}`
                    : "Went on by itself",
            };
        case "restarted":
            return { text: RESTARTS[event.reason] };
        case "woke":
            return {
                text: `Started by the wakeup set for ${formatClock(event.dueAt, event.dueAt)}`,
            };
        default:
            return undefined;
    }
}
