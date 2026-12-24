import assert from "node:assert/strict";
import { test } from "node:test";

import { createGoal } from "../../src/goal.ts";
import {
    ensureObjective,
    objectiveMessage,
    restorePositions,
    type Message,
} from "../../src/objective.ts";

const goal = createGoal("OBJ-ALPHA", 1);
const user = (timestamp: number): Message => ({ role: "user", content: "hi", timestamp });
const copy = (after?: string): Message => ({
    role: "custom",
    ...objectiveMessage(goal, { display: false, ...(after !== undefined && { after }) }),
    timestamp: 2,
});

test("a second copy of the current revision is removed", () => {
    const first = copy();
    const { messages: actual } = ensureObjective([user(1), first, user(3), copy()], goal, 4);

    assert.deepEqual(actual, [user(1), first, user(3)]);
});

test("a copy whose anchor was compacted away stays where it is", () => {
    const messages = [user(5), copy("user:1")];

    assert.equal(restorePositions(messages), messages);
});
