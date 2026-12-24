import assert from "node:assert/strict";
import { test } from "node:test";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import { readGoal } from "../../src/goal.ts";
import { GOAL_ENTRY } from "../../src/session-entries.ts";

test("a damaged goal entry is an error, not an older goal", () => {
    const session = SessionManager.inMemory("/tmp");
    session.appendCustomEntry(GOAL_ENTRY, { state: "active" });

    assert.throws(() => readGoal(session.getBranch()), Error);
});
