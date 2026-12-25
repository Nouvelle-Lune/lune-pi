import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
    assertOneCopy,
    blocked,
    complete,
    createGate,
    Harness,
    held,
    say,
    until,
    work,
} from "../harness.ts";

async function blockedGoal(t: TestContext): Promise<Harness> {
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    return h;
}

test("/goal with a new objective is refused while a goal is unfinished", async (t) => {
    const h = await blockedGoal(t);
    const before = h.goal();
    await h.prompt("/goal OBJ-OTHER");
    await h.settle(1);

    assert.deepEqual(h.goal(), before);
    assert.equal(h.warnings().length, 2);
});

test("/goal starts a new goal once the last one is finished or cleared", async (t) => {
    const h = await blockedGoal(t);
    const first = h.goal()?.id;
    await h.prompt("/goal clear");
    h.script(complete(), say("final reply"));
    await h.prompt("/goal OBJ-SECOND");
    await h.settle(3);

    assert.notEqual(h.goal()?.id, first);
    assert.equal(h.goal()?.objective, "OBJ-SECOND");
});

for (const [name, answer, requests] of [
    ["that ends without another request", say("an answer"), 3],
    ["that goes on with tool calls", work(), 3],
] as const) {
    test(`/goal joins a run in progress ${name}`, async (t) => {
        const h = await Harness.create(t);
        const gate = createGate();
        h.script(held(gate, answer), complete(), say("final reply"));
        const run = h.prompt("a question");
        await until(() => h.requests.length === 1, "the run has started");
        await h.prompt("/goal OBJ-ALPHA");
        gate.open();
        await run;
        await h.settle(requests, 300);

        assert.equal(h.agentStarts, name.startsWith("that goes") ? 1 : 2);
        assert.equal(h.goal()?.state, "finished");
        assertOneCopy(h, "OBJ-ALPHA", 1);
    });
}

test("/goal edit without text saves what the editor returns", async (t) => {
    const h = await blockedGoal(t);
    const prefills: string[] = [];
    h.editor = async (_title, prefill) => {
        prefills.push(prefill);
        return "OBJ-FROM-EDITOR";
    };
    h.script(blocked());
    await h.prompt("/goal edit");
    await h.settle(2);

    assert.deepEqual(prefills, ["OBJ-ALPHA"]);
    assert.equal(h.goal()?.objective, "OBJ-FROM-EDITOR");
    assert.equal(h.goal()?.revision, 2);
});

test("/goal edit saves nothing when the editor is closed without text", async (t) => {
    const h = await blockedGoal(t);
    const before = h.goals();
    await h.prompt("/goal edit");
    await h.settle(1);

    assert.deepEqual(h.goals(), before);
});

for (const [name, meanwhile] of [
    ["cleared", "/goal clear"],
    ["edited", "/goal edit OBJ-OTHER"],
] as const) {
    test(`/goal edit saves nothing when the goal was ${name} while the editor was open`, async (t) => {
        const h = await blockedGoal(t);
        h.editor = async () => {
            h.script(blocked());
            await h.prompt(meanwhile);
            return "OBJ-STALE";
        };
        await h.prompt("/goal edit");
        await h.idle(300);

        assert.ok(h.goals().every((goal) => goal.objective !== "OBJ-STALE"));
        assert.equal(h.goal()?.state, name === "cleared" ? "finished" : "active");
    });
}

test("/goal clear lets the run finish without continuing it", async (t) => {
    const h = await Harness.create(t);
    h.onWork = async () => {
        await h.prompt("/goal clear");
        return "x";
    };
    h.script(work(), say("an ordinary end"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(2, 300);

    assert.equal(h.goal()?.state, "finished");
    assert.equal(h.pauseNotices().length, 0);
});

test("/goal and /wakeup show the state without starting a run", async (t) => {
    const h = await blockedGoal(t);
    await h.prompt("/goal");
    assert.ok(h.notifications.at(-1)?.text.includes("OBJ-ALPHA"));
    await h.prompt("/wakeup");
    await h.settle(1);
});
