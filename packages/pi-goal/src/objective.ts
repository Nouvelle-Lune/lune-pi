/**
 * Keeps exactly one copy of the current objective in every model request.
 *
 * The saved copy is an ordinary session message, so it survives restarts and stays where it is.
 * A gap opens when Pi compacts in the middle of a run: the next request goes out before anything
 * can be stored. That request gets the objective at its end, and the copy stored afterwards lands
 * behind the reply. Moving that copy back to where it was first sent keeps the prompt prefix the
 * same from one request to the next, so the provider's cache stays valid.
 */
import { createHash } from "node:crypto";

import type { ContextEvent } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";

import type { Goal } from "./goal.ts";
import { objectiveText } from "./prompts.ts";

export type Message = ContextEvent["messages"][number];

export const OBJECTIVE_MESSAGE = "pi-goal:objective";

const detailsSchema = Type.Object({
    goalId: Type.String(),
    revision: Type.Integer(),
    objective: Type.String(),
    /** The objective this revision replaced. */
    previous: Type.Optional(Type.String()),
    /** Key of the message that the first request with this copy placed it after. */
    after: Type.Optional(Type.String()),
    /** The agent made this revision with a call, which shows the change by itself. */
    toldByCall: Type.Optional(Type.Boolean()),
});

export type ObjectiveDetails = Static<typeof detailsSchema>;

export interface ObjectiveOptions {
    /** Shows the message in the transcript. A copy restored after a compaction stays hidden. */
    display: boolean;
    previous?: string;
    after?: string;
    toldByCall?: boolean;
}

export function objectiveMessage(goal: Goal, options: ObjectiveOptions) {
    const details: ObjectiveDetails = {
        goalId: goal.id,
        revision: goal.revision,
        objective: goal.objective,
        ...(options.previous !== undefined && { previous: options.previous }),
        ...(options.after !== undefined && { after: options.after }),
        ...(options.toldByCall && { toldByCall: true }),
    };
    return {
        customType: OBJECTIVE_MESSAGE,
        content: objectiveText(goal),
        display: options.display,
        details,
    };
}

export function readObjectiveDetails(details: unknown): ObjectiveDetails | undefined {
    return Value.Check(detailsSchema, details) ? details : undefined;
}

export function hasObjective(messages: readonly Message[], goal: Goal): boolean {
    return messages.some((message) => isCopyOf(message, goal));
}

/** Puts every stored copy back where a request first carried it. Returns the input if none moved. */
export function restorePositions(messages: Message[]): Message[] {
    let result = messages;
    for (const message of messages) {
        const after = copyDetails(message)?.after;
        if (after === undefined) continue;
        const from = result.indexOf(message);
        const anchor = result.slice(0, from).findLastIndex((other) => messageKey(other) === after);
        // Without the anchor, a later compaction removed that part, so the copy stays where it is.
        if (anchor === -1 || anchor === from - 1) continue;
        result = result.toSpliced(from, 1).toSpliced(anchor + 1, 0, message);
    }
    return result;
}

/**
 * The messages with exactly one copy of the current objective. Returns the input if it has one.
 *
 * `added` is set when there was none. Its `after` belongs in the copy that is stored later.
 */
export function ensureObjective(
    messages: Message[],
    goal: Goal,
    now: number,
): { messages: Message[]; added?: { after: string | undefined } } {
    const copies = messages.filter((message) => isCopyOf(message, goal));
    if (copies.length === 1) return { messages };
    if (copies.length > 1) {
        const extra = new Set(copies.slice(1));
        return { messages: messages.filter((message) => !extra.has(message)) };
    }
    const last = messages.at(-1);
    const copy: Message = {
        role: "custom",
        ...objectiveMessage(goal, { display: false }),
        timestamp: now,
    };
    return {
        messages: [...messages, copy],
        added: { after: last ? messageKey(last) : undefined },
    };
}

function isCopyOf(message: Message, goal: Goal): boolean {
    const details = copyDetails(message);
    return details?.goalId === goal.id && details.revision === goal.revision;
}

function copyDetails(message: Message): ObjectiveDetails | undefined {
    if (message.role !== "custom" || message.customType !== OBJECTIVE_MESSAGE) return undefined;
    return readObjectiveDetails(message.details);
}

/** Pi gives a custom message a new timestamp when it saves it, so its content identifies it. */
function messageKey(message: Message): string {
    if (message.role === "toolResult") return `toolResult:${message.toolCallId}`;
    if (message.role === "custom") {
        const digest = createHash("sha256").update(JSON.stringify(message.content));
        return `custom:${message.customType}:${digest.digest("base64")}`;
    }
    return `${message.role}:${message.timestamp}`;
}
