import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

/** Custom entries hold state that Pi saves with the session and never sends to the model. */
export const GOAL_ENTRY = "pi-goal:goal";
export const WAKEUP_ENTRY = "pi-goal:wakeup";
export const LOOP_ENTRY = "pi-goal:loop";

/**
 * Data of every entry of one type, in order.
 *
 * @throws Error when an entry does not match: guessing at a damaged goal could restart work that
 *     the user stopped.
 */
export function readEntries<T extends TSchema>(
    entries: readonly SessionEntry[],
    customType: string,
    schema: T,
): Static<T>[] {
    return entries.flatMap((entry) => {
        if (entry.type !== "custom" || entry.customType !== customType) return [];
        if (!Value.Check(schema, entry.data)) {
            throw new Error(`Session entry ${entry.id} (${customType}) cannot be read`);
        }
        return [entry.data as Static<T>];
    });
}
