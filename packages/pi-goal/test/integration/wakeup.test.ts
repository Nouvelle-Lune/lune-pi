import assert from "node:assert/strict";
import { test } from "node:test";

import {
    blocked,
    calls,
    clock,
    complete,
    createGate,
    goalCall,
    Harness,
    MINUTE,
    say,
    sleep,
    until,
    wakeup,
    withHistory,
    work,
} from "../harness.ts";

const setIn = (minutes: number, message: string, extra: Record<string, unknown> = {}) =>
    wakeup({ action: "set", delay_minutes: minutes, message, ...extra });

async function start(h: Harness, ...steps: Parameters<Harness["script"]>): Promise<void> {
    h.script(...steps);
    await h.prompt("/goal OBJ-ALPHA");
}

/** Sets a standalone wakeup in an ordinary turn. */
async function standalone(h: Harness): Promise<void> {
    const before = h.requests.length;
    h.script(setIn(60, "STANDALONE-CHECK"));
    await h.prompt("remind me later");
    await h.settle(before + 1);
}

/** Starts `/compact` and returns once it is in progress, held open. */
async function heldCompaction(h: Harness) {
    const gate = createGate();
    h.compactionGate = gate;
    const done = h.session.compact();
    await until(() => h.compactionStarted > 0, "/compact is in progress");
    return async () => {
        gate.open();
        await done;
    };
}

test("a wakeup that is due while idle is delivered once", async (t) => {
    const h = await Harness.create(t);
    await start(h, setIn(1, "GOAL-CHECK"));
    await h.settle(1);

    h.script(blocked());
    clock.advance(1.1 * MINUTE);
    await h.settle(2, 300);
    clock.advance(60 * MINUTE);
    await h.idle(300);

    assert.equal(h.requests.length, 2);
    assert.ok(h.carries(1, "GOAL-CHECK"));
    assert.deepEqual(h.outcomes(), ["delivered"]);
    assert.equal(h.counts().automaticRuns, 1);
});

test("a wakeup that comes due during a run is not queued into it and arrives once at its end", async (t) => {
    const h = await Harness.create(t);
    h.onWork = async () => {
        clock.advance(2 * MINUTE);
        await sleep(500);
        return "x";
    };
    await start(h, setIn(1, "DUE-CHECK", { wait: false }), work(), say("stopping"), blocked());
    await h.settle(4, 300);

    assert.equal(h.carries(2, "DUE-CHECK"), false);
    assert.equal(h.carries(3, "DUE-CHECK"), true);
    assert.deepEqual(h.outcomes(), ["delivered"]);
    assert.equal(h.agentStarts, 2);
});

test("a wakeup that comes due during /compact is held and then delivered once", async (t) => {
    const h = await Harness.create(t);
    await withHistory(h);
    await start(h, setIn(1, "GOAL-CHECK"));
    await h.settle(2);
    const finish = await heldCompaction(h);

    h.script(blocked());
    clock.advance(2 * MINUTE);
    await sleep(500);
    assert.equal(h.requests.length, 2);
    assert.deepEqual(h.outcomes(), []);

    await finish();
    await h.settle(3, 400);
    assert.equal(h.requests[2]!.compacting, false);
    assert.ok(h.carries(2, "GOAL-CHECK"));
    assert.deepEqual(h.outcomes(), ["delivered"]);
});

for (const [command, outcome] of [
    ["/wakeup cancel", "cancelled"],
    ["/goal pause", "cancelled"],
    ["/goal clear", "cancelled"],
] as const) {
    test(`a due wakeup cancelled by ${command} during /compact is never delivered`, async (t) => {
        const h = await Harness.create(t);
        await withHistory(h);
        await start(h, setIn(1, "GOAL-CHECK"));
        await h.settle(2);
        const finish = await heldCompaction(h);

        clock.advance(2 * MINUTE);
        await sleep(300);
        await h.prompt(command);
        await finish();
        await h.idle(500);

        assert.equal(h.requests.length, 2);
        assert.deepEqual(h.outcomes(), [outcome]);
    });
}

test("a due wakeup replaced during /compact is never delivered", async (t) => {
    const h = await Harness.create(t);
    await withHistory(h);
    await start(h, setIn(1, "OLD-CHECK"));
    await h.settle(2);
    const finish = await heldCompaction(h);

    clock.advance(2 * MINUTE);
    await sleep(100);
    // A background result starts a run while `/compact` is still working.
    h.script(setIn(30, "NEW-CHECK"));
    h.event();
    await until(() => h.outcomes().includes("replaced"), "the wakeup was replaced");
    await finish();
    await h.idle(500);
    assert.equal(h.requests.length, 3);

    h.script(blocked());
    clock.advance(31 * MINUTE);
    await h.settle(4, 300);
    assert.ok(h.carries(3, "NEW-CHECK"));
    assert.deepEqual(h.outcomes(), ["replaced", "delivered"]);
});

for (const [name, change] of [
    ["replaced", setIn(30, "NEW-CHECK")],
    ["cancelled", wakeup({ action: "cancel" })],
] as const) {
    test(`a wakeup ${name} after its timer became due during a run never arrives`, async (t) => {
        const h = await Harness.create(t);
        h.onWork = async () => {
            clock.advance(2 * MINUTE);
            await sleep(400);
            return "x";
        };
        const after = name === "replaced" ? [] : [blocked()];
        await start(h, setIn(1, "OLD-CHECK", { wait: false }), work(), change, ...after);
        await h.settle(name === "replaced" ? 3 : 4, 400);

        assert.deepEqual(h.outcomes(), [name]);
        const delivered = h.messages("pi-goal:note").map((entry) => JSON.stringify(entry));
        assert.equal(delivered.filter((text) => text.includes("OLD-CHECK")).length, 0);
    });
}

for (const [name, end] of [
    ["finishing", async (h: Harness) => h.script(complete(), say("final reply"))],
    ["clearing", async (h: Harness) => h.prompt("/goal clear")],
    ["pausing", async (h: Harness) => h.prompt("/goal pause")],
] as const) {
    test(`${name} a goal cancels its wakeup`, async (t) => {
        const h = await Harness.create(t);
        await start(h, setIn(60, "GOAL-CHECK"));
        await h.settle(1);
        await end(h);
        if (name === "finishing") await h.prompt("is it done?");
        await h.idle(300);
        const count = h.requests.length;

        assert.deepEqual(h.outcomes(), ["cancelled"]);
        clock.advance(61 * MINUTE);
        await h.idle(300);
        assert.equal(h.requests.length, count);
        if (name === "finishing") {
            // What an agent action cancels is named in the tool result.
            assert.ok(h.toolResults("goal")[0]!.text.includes("GOAL-CHECK"));
        }
    });

    test(`${name} a goal leaves a standalone wakeup`, async (t) => {
        const h = await Harness.create(t);
        await standalone(h);
        const id = h.pendingWakeup()?.id;
        await start(h, blocked());
        await h.settle(2);
        await end(h);
        if (name === "finishing") await h.prompt("is it done?");
        await h.idle(300);
        assert.equal(h.pendingWakeup()?.id, id);
        assert.deepEqual(h.outcomes(), []);

        const count = h.requests.length;
        h.script(say("woken"));
        clock.advance(61 * MINUTE);
        await h.settle(count + 1, 300);
        assert.ok(h.carries(count, "STANDALONE-CHECK"));
    });
}

test("a standalone wakeup does not silence a new goal, which can wait for it", async (t) => {
    const h = await Harness.create(t);
    await standalone(h);
    const id = h.pendingWakeup()?.id;
    await start(h, say("stopped"), wakeup({ action: "wait" }));
    await h.settle(3, 300);

    assert.equal(h.counts().automaticRuns, 1);
    assert.equal(h.goal()?.stop?.kind, "waiting");
    assert.equal(h.pendingWakeup()?.id, id);
    assert.equal(h.pendingWakeup()?.goalId, undefined);
});

test("a goal replaces a standalone wakeup only with `replace: true`", async (t) => {
    const h = await Harness.create(t);
    await standalone(h);
    const id = h.pendingWakeup()?.id;
    await start(h, setIn(30, "GOAL-CHECK"), setIn(30, "GOAL-CHECK", { replace: true }));
    await h.settle(3, 300);

    assert.deepEqual(h.refused("wakeup"), [false, true, false]);
    const [, refusal, accepted] = h.toolResults("wakeup");
    assert.ok(refusal!.text.includes("STANDALONE-CHECK"));
    assert.ok(accepted!.text.includes("STANDALONE-CHECK"));
    assert.deepEqual(h.outcomes(), ["replaced"]);
    assert.notEqual(h.pendingWakeup()?.id, id);
    assert.equal(h.pendingWakeup()?.goalId, h.goal()?.id);
});

test("an agent's cancel returns what was cancelled, and there is nothing to wait for after it", async (t) => {
    const h = await Harness.create(t);
    await start(
        h,
        setIn(60, "GOAL-CHECK", { wait: false }),
        wakeup({ action: "cancel" }),
        calls(["wakeup", { action: "cancel" }], ["wakeup", { action: "wait" }]),
        blocked(),
    );
    await h.settle(4);

    assert.deepEqual(h.refused("wakeup"), [false, false, true, true]);
    assert.ok(h.toolResults("wakeup")[1]!.text.includes("GOAL-CHECK"));
    assert.deepEqual(h.outcomes(), ["cancelled"]);
});

for (const [name, settings, refused, accepted] of [
    ["the default limits", undefined, [0.5, 1441], [1, 1440]],
    ["the limits from settings", { minDelayMinutes: 2, maxDelayMinutes: 10 }, [1, 11], [2, 10]],
] as const) {
    test(`the delay must be within ${name}`, async (t) => {
        const h = await Harness.create(t, settings ? { goalSettings: settings } : {});
        await start(
            h,
            ...[...refused, ...accepted].map((delay) => setIn(delay, "M", { wait: false })),
            blocked(),
        );
        await h.settle(5);

        assert.deepEqual(h.refused("wakeup"), [true, true, false, false]);
        assert.deepEqual(h.outcomes(), ["replaced"]);
    });
}

test("at the automatic-run limit a new wakeup is refused and an accepted one still arrives", async (t) => {
    const h = await Harness.create(t, { goalSettings: { automaticRunLimit: 1 } });
    await start(
        h,
        setIn(1, "ACCEPTED-CHECK", { wait: false }),
        say("stopped"),
        setIn(30, "REFUSED-CHECK"),
        wakeup({ action: "wait" }),
    );
    await h.settle(4);
    assert.deepEqual(h.refused("wakeup"), [false, true, false]);

    h.script(say("woken"));
    clock.advance(1.1 * MINUTE);
    await h.settle(5, 300);

    assert.ok(h.carries(4, "ACCEPTED-CHECK"));
    assert.equal(h.goal()?.stop?.kind, "stalled");
});

test("without a goal, print mode refuses a wakeup that could never arrive", async (t) => {
    const h = await Harness.create(t, { mode: "print" });
    h.script(setIn(1, "M"), say("ok"));
    await h.prompt("remind me");
    await h.settle(2);

    assert.deepEqual(h.refused("wakeup"), [true]);
    assert.deepEqual(h.wakeups(), []);
});

for (const mode of ["print", "json"] as const) {
    test(`without a goal, ${mode} mode refuses both set and wait explaining process exit`, async (t) => {
        const h = await Harness.create(t, { mode });
        h.script(setIn(1, "M"), wakeup({ action: "wait" }), say("ok"));
        await h.prompt("remind me");
        await h.settle(3);

        assert.deepEqual(h.refused("wakeup"), [true, true]);
        assert.deepEqual(h.wakeups(), []);
        for (const result of h.toolResults("wakeup")) {
            assert.match(result.text, /process exit/i);
            assert.match(result.text, /without an active goal/i);
        }
    });
}

test("refusing wait with no pending wakeup tells the agent to use set", async (t) => {
    const h = await Harness.create(t);
    await start(h, wakeup({ action: "wait" }), blocked());
    await h.settle(2);

    assert.deepEqual(h.refused("wakeup"), [true]);
    const [refusal] = h.toolResults("wakeup");
    assert.match(refusal!.text, /action: "set"/);
    assert.match(refusal!.text, /delay_minutes/);
    assert.match(refusal!.text, /message/);
});

test("unknown arguments including aliases and null extras are rejected by goal and wakeup schemas", async (t) => {
    const h = await Harness.create(t);
    await start(
        h,
        goalCall({ action: "complete", evidence: ["e"], reason: "done" }),
        goalCall({ action: "blocked", need: "n", extra: null }),
        wakeup({ action: "set", delayMinutes: 5, message: "m" }),
        wakeup({ action: "set", delay_minutes: 5, message: "m", extra: null }),
        wakeup({ action: "wait", timeout: 10 }),
        wakeup({ action: "wait", timeout: null }),
        blocked(),
    );
    await h.settle(7);

    assert.deepEqual(h.refused("goal"), [true, true, false]);
    assert.deepEqual(h.refused("wakeup"), [true, true, true, true]);
    assert.equal(h.goal()?.state, "active");
    assert.equal(h.pendingWakeup(), undefined);
});

test("strict-provider null optionals succeed cleanly for goal and wakeup actions", async (t) => {
    const h = await Harness.create(t);
    h.script(
        wakeup({
            action: "set",
            delay_minutes: 5,
            message: "CHECK",
            wait: null,
            replace: null,
        }),
    );
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    assert.equal(h.goal()?.stop?.kind, "waiting");

    h.script(
        wakeup({
            action: "wait",
            delay_minutes: null,
            message: null,
            wait: null,
            replace: null,
        }),
    );
    h.event();
    await h.settle(2);
    assert.equal(h.goal()?.stop?.kind, "waiting");

    h.script(
        goalCall({
            action: "blocked",
            need: "access",
            evidence: null,
            objective: null,
            quote: null,
        }),
    );
    await h.prompt("need status");
    await h.settle(3);
    assert.deepEqual(h.goal()?.stop, { kind: "blocked", need: "access" });

    h.script(
        goalCall({
            action: "revise",
            objective: "OBJ-BETA",
            quote: "please switch to OBJ-BETA",
            evidence: null,
            need: null,
        }),
        goalCall({
            action: "complete",
            evidence: ["requirement: met"],
            need: null,
            objective: null,
            quote: null,
        }),
        say("final reply"),
    );
    await h.prompt("please switch to OBJ-BETA");
    await h.settle(6);

    assert.deepEqual(h.refused("wakeup"), [false, false]);
    assert.deepEqual(h.refused("goal"), [false, false, false]);
    assert.equal(h.goal()?.objective, "OBJ-BETA");
    assert.equal(h.goal()?.state, "finished");
});

test("the goal tool refuses every action when there is no goal", async (t) => {
    const h = await Harness.create(t);
    h.script(
        goalCall({ action: "complete", evidence: ["e"] }),
        goalCall({ action: "blocked", need: "n" }),
        goalCall({ action: "revise", objective: "o", quote: "please" }),
        say("ok"),
    );
    await h.prompt("please");
    await h.settle(4);

    assert.deepEqual(h.refused("goal"), [true, true, true]);
    assert.deepEqual(h.goals(), []);
});

test("a wakeup that comes due right after a typed message is held, then delivered once", async (t) => {
    const h = await Harness.create(t);
    await start(h, setIn(1, "GOAL-CHECK"));
    await h.settle(1);
    // The message never becomes a run, so only the hold keeps the wakeup back.
    h.pi.on("input", () => ({ action: "handled" }));
    clock.jump(MINUTE - 1_000);
    await h.prompt("typed by the user");

    h.script(blocked());
    clock.advance(1_500);
    await sleep(500);
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.outcomes(), []);

    clock.advance(2_000);
    await h.settle(2, 500);
    assert.ok(h.carries(1, "GOAL-CHECK"));
    assert.deepEqual(h.outcomes(), ["delivered"]);
});

test("a timer that fires before the due time is set again and delivers nothing early", async (t) => {
    const h = await Harness.create(t);
    await start(h, setIn(2, "GOAL-CHECK"));
    await h.settle(1);

    // The timer sleeps at most 30 seconds at a time.
    for (let slice = 0; slice < 3; slice++) clock.advance(30_000);
    await h.idle(500);
    assert.equal(h.requests.length, 1);
    assert.deepEqual(h.outcomes(), []);

    h.script(blocked());
    clock.advance(30_000);
    await h.settle(2, 300);
    assert.deepEqual(h.outcomes(), ["delivered"]);
});

test("a wakeup that became due while the computer slept is delivered once, late", async (t) => {
    const h = await Harness.create(t);
    await start(h, setIn(60, "GOAL-CHECK"));
    await h.settle(1);

    h.script(blocked());
    clock.jump(8 * 60 * MINUTE);
    // Only the running slice of the timer has to elapse, not the rest of the hour.
    clock.advance(30_000);
    await h.settle(2, 300);
    clock.advance(60 * MINUTE);
    await h.idle(300);

    assert.equal(h.requests.length, 2);
    assert.ok(h.carries(1, "GOAL-CHECK"));
    assert.deepEqual(h.outcomes(), ["delivered"]);
});
