import assert from "node:assert/strict";
import { test } from "node:test";

import {
    blocked,
    clock,
    complete,
    copies,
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

/** The stored entries that tell the order of a stop: model replies and the package's messages. */
function told(h: Harness): string[] {
    return h.entries.flatMap((entry) => {
        if (entry.type === "message" && entry.message.role === "assistant")
            return [`reply:${entry.message.stopReason}`];
        if (entry.type !== "custom_message" || !entry.customType.startsWith("pi-goal:")) return [];
        const { event } = (entry.details ?? {}) as { event?: { kind: string } };
        return [event?.kind ?? entry.customType];
    });
}

function pauseCauses(h: Harness): string[] {
    return h.pauseNotices().map((entry) => {
        const { event } = entry.details as { event: { pause: { cause: string } } };
        return event.pause.cause;
    });
}

/** Starts a goal whose run stays open, even once aborted, until the returned gate is opened. */
async function unsettledRun(h: Harness) {
    const gate = createGate();
    h.script(async () => {
        await gate.opened;
        return say("late");
    });
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 1, "the run has started");
    return gate;
}

test("/goal pause saves the state at once and tells it after Pi's aborted message", async (t) => {
    const h = await Harness.create(t);
    const gate = await unsettledRun(h);
    await h.prompt("/goal pause");

    assert.equal(h.goal()?.state, "paused");
    assert.equal(h.pauseNotices().length, 0);
    gate.open();
    await h.settle(1, 300);

    const actual = told(h).slice(-2);
    assert.deepEqual(actual, ["reply:aborted", "paused"]);
    assert.equal(h.pauseNotices().length, 1);
});

test("Esc and /goal pause leave the same order in the session", async (t) => {
    const orders: string[][] = [];
    for (const stop of ["esc", "command"]) {
        const h = await Harness.create(t);
        h.script(held(createGate()));
        await h.prompt("/goal OBJ-ALPHA");
        await until(() => h.requests.length === 1, "the run has started");
        if (stop === "esc") await h.session.abort();
        else await h.prompt("/goal pause");
        await h.settle(1, 300);
        orders.push(told(h));
        await h.close();
    }
    assert.deepEqual(orders[1], orders[0]);
    assert.deepEqual(orders[0]?.slice(-2), ["reply:aborted", "paused"]);
});

// `told` is what the session records from the paused note on. A goal that was set or edited during
// the run has its objective stored at settle, so a start note follows it.
for (const { commands, told: expectedTold, requests, objective, state } of [
    {
        commands: ["/goal resume"],
        told: ["paused", "restarted", "reply:toolUse"],
        requests: 2,
        objective: "OBJ-ALPHA",
        state: "active",
    },
    {
        commands: ["/goal edit OBJ-BETA"],
        told: ["paused", "pi-goal:objective", "restarted", "reply:toolUse"],
        requests: 2,
        objective: "OBJ-BETA",
        state: "active",
    },
    {
        commands: ["/goal clear"],
        told: ["paused", "ended"],
        requests: 1,
        objective: "OBJ-ALPHA",
        state: "finished",
    },
    {
        commands: ["/goal clear", "/goal OBJ-BETA"],
        told: ["paused", "ended", "pi-goal:objective", "restarted", "reply:toolUse"],
        requests: 2,
        objective: "OBJ-BETA",
        state: "active",
    },
]) {
    const name = commands.join(", then ");
    test(`${name} before the paused run has settled comes after the paused note`, async (t) => {
        const h = await Harness.create(t);
        const gate = await unsettledRun(h);
        await h.prompt("/goal pause");
        // Ends the run that the goal may start.
        h.script(blocked());
        for (const command of commands) await h.prompt(command);
        gate.open();
        await h.idle(500);

        const actual = told(h);
        assert.deepEqual(actual.slice(actual.indexOf("paused")), expectedTold);
        assert.equal(h.requests.length, requests);
        assert.equal(h.goal()?.objective, objective);
        assert.equal(h.goal()?.state, state);
        assert.deepEqual(pauseCauses(h), ["user"]);
        if (requests > 1) assert.equal(copies(h.requests[1]!, objective), 1);
    });
}

test("/goal pause again after /goal resume, before the run has settled, leaves the goal paused", async (t) => {
    const h = await Harness.create(t);
    const gate = await unsettledRun(h);
    await h.prompt("/goal pause");
    await h.prompt("/goal resume");
    await h.prompt("/goal pause");
    gate.open();
    await h.idle(500);

    assert.equal(h.goal()?.state, "paused");
    assert.equal(h.goal()?.pause?.cause, "user");
    assert.equal(h.requests.length, 1);
    assert.deepEqual(pauseCauses(h), ["user", "user"]);
});

test("Esc still pauses the run that follows a /goal resume of a stopping run", async (t) => {
    const h = await Harness.create(t);
    const gate = await unsettledRun(h);
    await h.prompt("/goal pause");
    h.script(held(createGate()));
    await h.prompt("/goal resume");
    gate.open();
    await until(() => h.requests.length === 2, "the resumed run has started");
    await h.session.abort();
    await h.settle(2, 300);

    assert.equal(h.goal()?.state, "paused");
    assert.equal(h.goal()?.pause?.cause, "aborted");
    assert.deepEqual(pauseCauses(h), ["user", "aborted"]);
});
