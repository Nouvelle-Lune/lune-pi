import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { blocked, Harness, say, setWakeup, wakeup, work, type Step } from "../harness.ts";

async function stallingGoal(
    t: TestContext,
    goalSettings?: Record<string, number>,
    ...steps: Step[]
): Promise<Harness> {
    const h = await Harness.create(t, goalSettings ? { goalSettings } : {});
    h.script(...steps);
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(steps.length, 300);
    return h;
}

test("three rounds without progress stall the goal and notify once", async (t) => {
    const h = await stallingGoal(t, undefined, say("one"), say("two"), say("three"));

    assert.equal(h.goal()?.state, "active");
    assert.equal(h.goal()?.stop?.kind, "stalled");
    assert.equal(h.warnings().length, 1);
    assert.equal(h.counts().automaticRuns, 2);
});

test("a repeated identical tool result is not progress", async (t) => {
    const h = await Harness.create(t, { goalSettings: { stalledRoundLimit: 2 } });
    h.onWork = () => "same";
    h.script(work(), say("a"), work(), say("b"), work(), say("c"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(6, 300);

    assert.equal(h.goal()?.stop?.kind, "stalled");
});

test("a new tool result resets the count of rounds without progress", async (t) => {
    const h = await Harness.create(t, { goalSettings: { stalledRoundLimit: 2 } });
    const results = ["first", "first", "second", "second", "second"];
    h.onWork = () => results.shift()!;
    h.script(...Array.from({ length: 5 }, () => [work(), say("stopped")]).flat());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(10, 300);

    assert.equal(h.goal()?.stop?.kind, "stalled");
});

test("goal and wakeup calls are not progress", async (t) => {
    const h = await stallingGoal(
        t,
        { stalledRoundLimit: 2 },
        setWakeup("A", { wait: false }),
        say("a"),
        setWakeup("B", { wait: false }),
        say("b"),
    );

    assert.equal(h.goal()?.stop?.kind, "stalled");
});

test("the automatic-run limit stalls a goal that makes progress and notifies once", async (t) => {
    const h = await stallingGoal(
        t,
        { automaticRunLimit: 2 },
        work(),
        say("a"),
        work(),
        say("b"),
        work(),
        say("c"),
    );

    assert.equal(h.goal()?.stop?.kind, "stalled");
    assert.equal(h.counts().automaticRuns, 2);
    assert.equal(h.warnings().length, 1);
});

for (const [name, restart] of [
    ["a typed message", "carry on"],
    ["/goal resume", "/goal resume"],
    ["/goal edit", "/goal edit OBJ-BETA"],
] as const) {
    test(`${name} resets the loop counts`, async (t) => {
        const h = await stallingGoal(t, { stalledRoundLimit: 2 }, say("a"), say("b"));
        assert.equal(h.goal()?.stop?.kind, "stalled");

        h.script(say("c"), say("d"));
        await h.prompt(restart);
        await h.settle(4, 300);

        assert.equal(h.goal()?.stop?.kind, "stalled");
        assert.deepEqual(h.counts(), { automaticRuns: 1, stalledRounds: 2 });
    });
}

test("an automated event does not reset the loop counts", async (t) => {
    const h = await stallingGoal(t, { stalledRoundLimit: 2 }, say("a"), say("b"));
    h.script(say("c"));
    h.event();
    await h.settle(3, 300);

    assert.equal(h.goal()?.stop?.kind, "stalled");
    assert.deepEqual(h.counts(), { automaticRuns: 1, stalledRounds: 3 });
});

test("the counts survive /reload", async (t) => {
    const h = await stallingGoal(t, { stalledRoundLimit: 3 }, say("a"), say("b"), blocked());
    await h.reload();

    h.script(say("c"));
    h.event();
    await h.settle(4, 300);

    assert.equal(h.goal()?.stop?.kind, "stalled");
    assert.deepEqual(h.counts(), { automaticRuns: 2, stalledRounds: 3 });
});

test("a round that ends with a declared wait does not count as stalled", async (t) => {
    const h = await stallingGoal(t, { stalledRoundLimit: 2 }, say("a"), setWakeup("A"));
    h.script(wakeup({ action: "wait" }));
    h.event();
    await h.settle(3, 300);

    assert.equal(h.goal()?.stop?.kind, "waiting");
    assert.equal(h.counts().stalledRounds, 1);
});
