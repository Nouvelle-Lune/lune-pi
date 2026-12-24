/** The runs of a goal, read back from the conversation that the real extension wrote. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { readHistory } from "../../src/runs.ts";
import {
    blocked,
    clock,
    complete,
    createGate,
    fail,
    Harness,
    held,
    MINUTE,
    say,
    setWakeup,
    until,
    work,
    type Gate,
} from "../harness.ts";

const history = (h: Harness, id = h.goal()!.id) =>
    readHistory(h.session.sessionManager.getBranch(), id);
const starts = (h: Harness) => history(h).runs.map((run) => run.start);
const ends = (h: Harness) =>
    history(h).runs.map(({ end }) => end?.stop?.kind ?? end?.pause?.cause ?? end?.state);

test("each run tells what started it and how it ended", async (t) => {
    const h = await Harness.create(t);
    h.script(say("one"), blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(2);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("here is the access");
    await h.settle(3);
    const due = h.pendingWakeup()!;
    h.script(fail("usage limit reached"));
    clock.advance(61 * MINUTE);
    await h.settle(4);
    h.script(setWakeup("GOAL-AGAIN"));
    await h.prompt("/goal resume");
    await h.settle(5);
    h.script(blocked());
    h.event();
    await h.settle(6);
    h.script(complete(), say("all done"));
    await h.prompt("go on");
    await h.settle(8);

    assert.deepEqual(starts(h), [
        "Started when you set the goal",
        "Went on by itself after run 1",
        "Started by your answer",
        `Started by the wakeup set for ${new Date(due.dueAt).toTimeString().slice(0, 5)}`,
        "Started by /goal resume",
        "Started by a background message",
        "Started by your answer",
    ]);
    assert.deepEqual(ends(h), [
        undefined,
        "blocked",
        "waiting",
        "failed",
        "waiting",
        "blocked",
        "finished",
    ]);
    const { runs, finishedAt } = history(h);
    assert.equal(runs[2]!.wakeup?.id, due.id);
    assert.deepEqual(runs[2]!.wakeupsSet, [due.id]);
    assert.equal(runs.at(-1)!.words, "all done", "said after the goal was met");
    assert.ok(finishedAt !== undefined);
});

test("a message typed during a run stays in it, and counts its calls", async (t) => {
    const h = await Harness.create(t);
    h.onWork = async () => {
        await h.type("and another thing");
        return "done";
    };
    h.script(work(), blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(2);

    const { runs } = history(h);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.calls, 2);
    assert.ok(runs[0]!.tokens > 0);
});

test("talk while the goal is paused or after it was met is not a run of it", async (t) => {
    const h = await Harness.create(t);
    h.script(work(), held(createGate()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 2, "the run has called a tool");
    await h.prompt("/goal pause");
    await h.settle(2, 300);
    h.script(say("about something else"));
    await h.prompt("something else");
    await h.settle(3);
    assert.equal(history(h).runs.length, 1);
    assert.notEqual(history(h).runs[0]!.words, "about something else");

    h.script(complete(), say("all done"));
    await h.prompt("/goal resume");
    await h.settle(5);
    h.script(say("unrelated"));
    await h.prompt("unrelated question");
    await h.settle(6);

    const { runs } = history(h);
    assert.equal(runs.length, 2);
    assert.equal(runs[1]!.words, "all done");
});

test("a retried model call stays in one run", async (t) => {
    const h = await Harness.create(t, {
        retry: { enabled: true, maxRetries: 1, baseDelayMs: 1 },
    });
    h.script(fail("overloaded_error"), blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(2);

    assert.equal(history(h).runs.length, 1);
    assert.deepEqual(ends(h), ["blocked"]);
});

test("a run whose first answer is still missing is listed, apart from earlier goals", async (t) => {
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    const first = h.goal()!.id;
    await h.prompt("/goal clear");
    h.script(held(createGate()));
    await h.prompt("/goal OBJ-BETA");
    await until(() => h.requests.length === 2, "the run has started");

    assert.deepEqual(starts(h), ["Started when you set the goal"]);
    assert.equal(history(h).runs[0]!.calls, 0);
    assert.equal(history(h, first).runs.length, 1);
});

/** Makes a request that stays open, even once aborted, until the gate is opened. */
const unsettled = (gate: Gate) => async () => {
    await gate.opened;
    return say("late");
};

test("a run paused before its first answer is listed, and resuming starts another", async (t) => {
    const h = await Harness.create(t);
    h.script(held(createGate()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 1, "the run has started");
    await h.prompt("/goal pause");
    await h.settle(1, 300);

    assert.deepEqual(starts(h), ["Started when you set the goal"]);
    assert.deepEqual(ends(h), ["user"]);

    h.script(blocked());
    await h.prompt("/goal resume");
    await h.settle(2);
    assert.deepEqual(starts(h), ["Started when you set the goal", "Started by /goal resume"]);
    assert.deepEqual(ends(h), ["user", "blocked"]);
});

test("a later run paused before its first answer leaves the earlier run as it was", async (t) => {
    const h = await Harness.create(t);
    h.script(say("one"), held(createGate()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 2, "the goal went on");
    const first = () => {
        const { words, calls, tokens, endedAt, end } = history(h).runs[0]!;
        return { words, calls, tokens, endedAt, end };
    };
    const expected = first();
    await h.prompt("/goal pause");
    await h.settle(2, 300);

    const actual = first();
    assert.deepEqual(actual, expected);
    assert.equal(actual.words, "one");
    assert.equal(actual.end, undefined);
    assert.deepEqual(starts(h), ["Started when you set the goal", "Went on by itself after run 1"]);
    assert.deepEqual(ends(h), [undefined, "user"]);
});

test("the late answer of a run resumed while stopping opens no run of its own", async (t) => {
    const h = await Harness.create(t);
    const gate = createGate();
    h.script(work(), unsettled(gate));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 2, "the run has answered once");
    await h.prompt("/goal pause");
    h.script(blocked());
    await h.prompt("/goal resume");
    gate.open();
    await h.settle(3, 500);

    assert.deepEqual(starts(h), ["Started when you set the goal", "Started by /goal resume"]);
    assert.deepEqual(ends(h), ["user", "blocked"]);
});

test("a background message that starts no run adds none when the goal is paused", async (t) => {
    const h = await Harness.create(t);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    h.pi.sendMessage({ customType: "test:event", content: "for later", display: true });
    await h.idle();
    assert.equal(h.messages("test:event").length, 1);
    assert.equal(history(h).runs.length, 1, "while the goal waits");

    await h.prompt("/goal pause");
    await h.settle(1);

    assert.deepEqual(starts(h), ["Started when you set the goal"]);
    assert.deepEqual(ends(h), ["waiting"]);
});
