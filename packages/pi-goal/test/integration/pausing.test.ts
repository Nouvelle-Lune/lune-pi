import assert from "node:assert/strict";
import { test } from "node:test";

import {
    clock,
    complete,
    createGate,
    fail,
    goalCall,
    Harness,
    held,
    MINUTE,
    say,
    setWakeup,
    until,
} from "../harness.ts";

/** After a pause only the user's `/goal resume` or `/goal edit` may move the goal. */
async function assertStaysPaused(h: Harness, restart: string): Promise<void> {
    const paused = h.goal();
    assert.equal(paused?.state, "paused");
    let count = h.requests.length;

    h.script(say("an answer"));
    await h.prompt("please use rust");
    await h.settle(++count);

    h.script(say("noted"));
    h.event("subagent report");
    await h.settle(++count);

    h.script(
        goalCall({ action: "complete", evidence: ["requirement: met"] }),
        goalCall({ action: "blocked", need: "access" }),
        goalCall({ action: "revise", objective: "OBJ-OTHER", quote: "use rust" }),
        setWakeup("STANDALONE-CHECK"),
    );
    await h.prompt("go on: use rust");
    count += 4;
    await h.settle(count);
    assert.deepEqual(h.refused("goal"), [true, true, true]);

    h.script(say("woken"));
    clock.advance(61 * MINUTE);
    await h.settle(++count);
    assert.ok(h.carries(count - 1, "STANDALONE-CHECK"));

    assert.deepEqual(h.goal(), paused);
    assert.equal(h.pauseNotices().length, 1);

    h.script(complete(), say("final reply"));
    await h.prompt(restart);
    await h.settle(count + 2);
    assert.equal(h.goal()?.state, "finished");
}

test("Esc pauses the goal and only /goal resume restarts it", async (t) => {
    const h = await Harness.create(t);
    h.script(held(createGate()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 1, "the run has started");
    await h.session.abort();
    await h.settle(1, 300);
    assert.equal(h.goal()?.pause?.cause, "aborted");

    await assertStaysPaused(h, "/goal resume");
});

test("/goal pause stops the run and only /goal edit restarts it", async (t) => {
    const h = await Harness.create(t);
    h.script(held(createGate()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 1, "the run has started");
    await h.prompt("/goal pause");
    await h.settle(1, 300);
    assert.equal(h.goal()?.pause?.cause, "user");

    await assertStaysPaused(h, "/goal edit OBJ-BETA");
    assert.equal(h.goal()?.objective, "OBJ-BETA");
});

test("/goal pause while waiting pauses without starting a run", async (t) => {
    const h = await Harness.create(t);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    await h.prompt("/goal pause");
    await h.settle(1);

    assert.equal(h.goal()?.pause?.cause, "user");
    assert.deepEqual(h.outcomes(), ["cancelled"]);
    assert.equal(h.pauseNotices().length, 1);
    clock.advance(61 * MINUTE);
    await h.idle(300);
    assert.equal(h.requests.length, 1);
});

test("a failed run pauses the goal, shows Pi's error and cancels the goal's wakeup", async (t) => {
    const h = await Harness.create(t);
    h.script(setWakeup("GOAL-CHECK", { wait: false }), fail("PROVIDER-SAYS-usage limit reached"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(2, 300);

    assert.equal(h.goal()?.state, "paused");
    assert.equal(h.goal()?.pause?.cause, "failed");
    assert.match(h.goal()?.pause?.detail ?? "", /PROVIDER-SAYS/);
    assert.ok(h.notifications.some((n) => n.text.includes("PROVIDER-SAYS")));
    assert.equal(h.pauseNotices().length, 1);
    assert.deepEqual(h.outcomes(), ["cancelled"]);

    await h.prompt("/goal");
    assert.ok(h.notifications.at(-1)?.text.includes("PROVIDER-SAYS"));
    clock.advance(61 * MINUTE);
    await h.idle(300);
    assert.equal(h.requests.length, 2);
});

test("a failed run that the user started also pauses a waiting goal", async (t) => {
    const h = await Harness.create(t);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    h.script(fail("PROVIDER-SAYS-usage limit reached"));
    await h.prompt("how is it going?");
    await h.settle(2, 300);

    assert.equal(h.goal()?.pause?.cause, "failed");
    assert.deepEqual(h.outcomes(), ["cancelled"]);
});

test("Pi's own retries run first and do not pause the goal", async (t) => {
    const h = await Harness.create(t, {
        retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 },
    });
    h.script(fail("overloaded_error"), complete(), say("final reply"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);

    assert.equal(h.goal()?.state, "finished");
    assert.equal(h.pauseNotices().length, 0);
});

test("the goal pauses once when Pi's retries are used up", async (t) => {
    const h = await Harness.create(t, {
        retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 },
    });
    h.script(fail("overloaded_error"), fail("overloaded_error"), fail("overloaded_error"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3, 300);

    assert.equal(h.goal()?.pause?.cause, "failed");
    assert.equal(h.pauseNotices().length, 1);
});

test("a continuation that Pi does not run pauses the goal once and tells the user", async (t) => {
    const h = await Harness.create(t);
    // A later extension takes back the continuation that the goal asked for.
    h.pi.on("agent_before_settle", () => ({ continue: false }));
    h.script(say("stopped"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1, 300);

    assert.equal(h.goal()?.state, "paused");
    assert.equal(h.goal()?.pause?.cause, "refused");
    assert.equal(h.pauseNotices().length, 1);
    assert.equal(h.notifications.filter((n) => n.level === "error").length, 1);
});

test("a start that Pi refuses pauses the goal once, after the launch limit", async (t) => {
    const h = await Harness.create(t);
    const send = h.session.sendCustomMessage.bind(h.session);
    let refused = 0;
    h.session.sendCustomMessage = async (message, options) => {
        if (!options?.triggerTurn) return send(message, options);
        refused++;
        throw new Error("refused by the test");
    };
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => refused === 1, "Pi refused the start");
    assert.equal(h.goal()?.state, "active");

    clock.advance(MINUTE);
    await until(() => h.goal()?.state === "paused", "the goal is paused");
    clock.advance(MINUTE);
    await h.idle(500);

    assert.equal(h.goal()?.pause?.cause, "refused");
    assert.equal(h.pauseNotices().length, 1);
    assert.equal(h.notifications.filter((n) => n.level === "error").length, 1);
    assert.equal(refused, 1);
    assert.equal(h.requests.length, 0);
    assert.equal(h.errors.splice(0).length, 1, "Pi's report of the refused start");
});
