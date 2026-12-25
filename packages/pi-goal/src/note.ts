import type { GoalPause } from "./goal.ts";
import type { RestartReason } from "./prompts.ts";

/** Short messages from this package to the agent, shown to the user as one line. */
export const NOTE_MESSAGE = "pi-goal:note";

export interface NoteDetails {
    title: string;
    body?: string;
    tone: "accent" | "warning" | "muted";
    /** What the note reports. Absent in sessions from before notes recorded it. */
    event?: NoteEvent;
}

export type NoteEvent =
    | { kind: "continued"; run: number; limit: number; objective: string }
    | { kind: "restarted"; reason: RestartReason; objective: string }
    | { kind: "woke"; dueAt: number; message: string }
    /** A wakeup from before the goal was set stays pending. */
    | { kind: "wakeup-kept"; dueAt: number; message: string }
    | { kind: "paused"; pause: GoalPause }
    | { kind: "stalled"; reason: string }
    | { kind: "ended" };
