import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
    blocked,
    clock,
    complete,
    fail,
    Harness,
    MINUTE,
    say,
    until,
    wakeup,
    type HarnessOptions,
    type Step,
} from "../harness.ts";

function restoreExitCode(t: TestContext): void {
    const previous = process.exitCode;
    process.exitCode = undefined;
    t.after(() => {
        process.exitCode = previous;
    });
}

test("in print mode /goal returns only once the goal finished, across a wakeup", async (t) => {
    restoreExitCode(t);
    const h = await Harness.create(t, { mode: "print" });
    h.script(
        wakeup({ action: "set", delay_minutes: 1, message: "GOAL-CHECK" }),
        complete(),
        say("final reply"),
    );
    let returned = false;
    const command = h.prompt("/goal OBJ-ALPHA").then(() => {
        returned = true;
    });
    await until(() => h.requests.length === 1, "the goal is waiting");
    await h.idle(300);
    assert.equal(returned, false);

    clock.advance(1.1 * MINUTE);
    await command;

    assert.equal(h.requests.length, 3);
    assert.equal(h.goal()?.state, "finished");
    assert.equal(process.exitCode, undefined);
});

const UNFINISHED: [string, HarnessOptions, Step[]][] = [
    ["blocked", {}, [blocked()]],
    ["stalled", { goalSettings: { stalledRoundLimit: 2 } }, [say("a"), say("b")]],
    ["paused", {}, [fail("usage limit reached")]],
];

for (const [name, options, steps] of UNFINISHED) {
    test(`in print mode a ${name} goal ends the command with exit code 1`, async (t) => {
        restoreExitCode(t);
        const h = await Harness.create(t, { ...options, mode: "print" });
        h.script(...steps);
        await h.prompt("/goal OBJ-ALPHA");

        assert.equal(h.requests.length, steps.length);
        assert.equal(process.exitCode, 1);
    });
}

test("in json mode /goal returns only once the goal finished", async (t) => {
    restoreExitCode(t);
    const h = await Harness.create(t, { mode: "json" });
    h.script(
        wakeup({ action: "set", delay_minutes: 1, message: "GOAL-CHECK" }),
        complete(),
        say("final reply"),
    );
    let returned = false;
    const command = h.prompt("/goal OBJ-ALPHA").then(() => {
        returned = true;
    });
    await until(() => h.requests.length === 1, "the goal is waiting");
    await h.idle(300);
    assert.equal(returned, false);

    clock.advance(1.1 * MINUTE);
    await command;

    assert.equal(h.goal()?.state, "finished");
    assert.equal(process.exitCode, undefined);
});

test("without a UI, /goal edit without text changes nothing and says what to do", async (t) => {
    restoreExitCode(t);
    const h = await Harness.create(t, { mode: "print" });
    h.editor = async () => assert.fail("there is no editor without a UI");
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    const before = h.goals();
    const stderr = t.mock.method(process.stderr, "write", () => true);

    await h.prompt("/goal edit");
    const told = stderr.mock.callCount();
    stderr.mock.restore();

    assert.equal(told, 1);
    assert.deepEqual(h.goals(), before);
    assert.equal(h.requests.length, 1);
});
