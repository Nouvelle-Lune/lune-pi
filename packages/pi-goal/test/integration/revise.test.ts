import assert from "node:assert/strict";
import { test } from "node:test";

import { blocked, goalCall, Harness, say, setWakeup } from "../harness.ts";

const revise = (quote: string, objective = "OBJ-BETA") =>
    goalCall({ action: "revise", objective, quote });

async function blockedGoal(h: Harness): Promise<void> {
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
}

test("a wrong quote is refused and a quote that differs only in spacing is accepted once", async (t) => {
    const h = await Harness.create(t);
    await blockedGoal(h);
    h.script(
        revise("use go"),
        revise("please   use\nrust"),
        revise("please use rust", "OBJ-GAMMA"),
        blocked(),
    );
    await h.prompt("please  use rust, thanks");
    await h.settle(5);

    assert.deepEqual(h.refused("goal"), [false, true, false, true, false]);
    assert.equal(h.goal()?.objective, "OBJ-BETA");
    assert.equal(h.goal()?.revision, 2);
    // The user is shown the old and the new text.
    const shown = h.messages("pi-goal:objective").at(-1)?.details as {
        objective: string;
        previous?: string;
    };
    assert.deepEqual([shown.previous, shown.objective], ["OBJ-ALPHA", "OBJ-BETA"]);
});

test("a quote from before the goal was set is refused", async (t) => {
    const h = await Harness.create(t);
    h.script(say("sure"));
    await h.prompt("make it blue");
    await h.settle(1);
    h.script(revise("make it blue"), blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);

    assert.deepEqual(h.refused("goal"), [true, false]);
    assert.equal(h.goal()?.revision, 1);
});

test("a quote from a message typed before the last edit is refused", async (t) => {
    const h = await Harness.create(t);
    await blockedGoal(h);
    h.script(blocked());
    await h.prompt("switch to rust");
    await h.settle(2);

    h.script(revise("switch to rust"), blocked());
    await h.prompt("/goal edit OBJ-EDITED");
    await h.settle(4);

    assert.equal(h.refused("goal").at(-2), true);
    assert.equal(h.goal()?.objective, "OBJ-EDITED");
});

test("text that an extension sent through sendUserMessage cannot be quoted", async (t) => {
    const h = await Harness.create(t);
    await blockedGoal(h);
    h.script(revise("switch to zig"), blocked());
    h.pi.sendUserMessage("switch to zig");
    await h.settle(3);

    assert.ok(h.carries(1, "switch to zig"));
    assert.deepEqual(h.refused("goal"), [false, true, false]);
    assert.equal(h.goal()?.revision, 1);
});

test("a revision keeps the goal ID, the automatic-run count and the wakeup", async (t) => {
    const h = await Harness.create(t);
    await blockedGoal(h);
    h.script(
        setWakeup("GOAL-CHECK", { wait: false }),
        say("stopped"),
        revise("use rust"),
        blocked(),
    );
    await h.prompt("use rust");
    await h.settle(5);
    const original = h.goals()[0]!;

    assert.equal(h.goal()?.revision, 2);
    assert.equal(h.goal()?.id, original.id);
    assert.equal(h.counts().automaticRuns, 1);
    assert.equal(h.pendingWakeup()?.goalId, original.id);
    assert.deepEqual(h.outcomes(), []);
});
