import assert from "node:assert/strict";
import { test } from "node:test";

import {
    assertOneCopy,
    assertStablePrefix,
    blocked,
    calls,
    complete,
    copies,
    createGate,
    fail,
    goalCall,
    Harness,
    held,
    say,
    setWakeup,
    until,
    withHistory,
    work,
    FILLER,
} from "../harness.ts";

const OBJECTIVE = "OBJ-ALPHA-7f3";
function storedCopies(h: Harness) {
    return h
        .messages("pi-goal:objective")
        .map((entry) => entry.details as { revision: number; objective: string; after?: string });
}

/** The copies in what Pi would send next. */
function savedContextCopies(h: Harness, objective: string): number {
    return h.session.sessionManager
        .buildSessionProjection()
        .messages.filter((m) => m.role === "custom" && m.customType === "pi-goal:objective")
        .filter((m) => JSON.stringify(m).includes(objective)).length;
}

test("a normal run carries one copy that stays in place", async (t) => {
    const h = await Harness.create(t);
    h.script(work(), say("stopped"), work(), complete(), say("final reply"));
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(5);

    assertOneCopy(h, OBJECTIVE, 0);
    assertStablePrefix(h);
    assert.equal(storedCopies(h).length, 1);
});

test("compaction in the middle of a run with a queued message keeps one copy in a stable place", async (t) => {
    const h = await Harness.create(t, {
        contextWindow: 30_000,
        compaction: { enabled: true, reserveTokens: 16_000, keepRecentTokens: 100 },
    });
    const history = "h".repeat(30_000);
    h.script(say("ok"));
    await h.prompt(history);
    await h.settle(1);
    let first = true;
    h.onWork = async () => {
        if (!first) return `small ${h.requests.length}`;
        first = false;
        await h.type("QUEUED-WHILE-WORKING");
        return "x".repeat(30_000);
    };
    h.script(work(), work(), work(), complete(), say("final reply"));
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(6);

    // One compaction, before the second request of the goal, and requests that follow it.
    assert.deepEqual(h.compactions, [2]);
    assert.ok(h.carries(2, "QUEUED-WHILE-WORKING"));
    assertOneCopy(h, OBJECTIVE, 1);
    assertStablePrefix(h);
    // That request had to carry a copy that could only be stored after it.
    assert.ok(storedCopies(h).some((copy) => copy.after !== undefined));

    h.script(say("an answer"));
    await h.reload();
    await h.prompt("a later question");
    await h.settle(7);
    assertStablePrefix(h);
});

test("the retry after a context overflow carries one copy", async (t) => {
    const h = await Harness.create(t, { compaction: { enabled: true } });
    await withHistory(h);
    h.script(
        work(),
        fail("prompt is too long: 213462 tokens > 200000 maximum"),
        work(),
        complete(),
        say("final reply"),
    );
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(6);

    assert.equal(h.compactions.length, 1);
    assert.equal(h.goal()?.state, "finished");
    assertOneCopy(h, OBJECTIVE, 1);
});

test("compaction after a run of a waiting goal stores a copy without a model call", async (t) => {
    const h = await Harness.create(t, {
        contextWindow: 30_000,
        compaction: { enabled: true, reserveTokens: 16_000, keepRecentTokens: 100 },
    });
    h.script(
        calls(["wakeup", { action: "set", delay_minutes: 60, message: "M" }], ["work"]),
        say("y".repeat(60_000)),
    );
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(2, 300);

    assert.equal(h.compactions.length, 1);
    assert.equal(h.goal()?.stop?.kind, "waiting");
    assert.equal(savedContextCopies(h, OBJECTIVE), 1);
});

test("/compact while idle stores one copy without a model call", async (t) => {
    const h = await Harness.create(t);
    await withHistory(h);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(2);
    const waiting = h.goal();
    const pending = h.pendingWakeup();

    await h.session.compact();
    await h.idle(300);

    assert.equal(h.compactions.length, 1);
    assert.equal(h.requests.length, 2);
    assert.deepEqual(h.goal(), waiting);
    assert.deepEqual(h.pendingWakeup(), pending);
    assert.equal(savedContextCopies(h, OBJECTIVE), 1);

    h.script(say("noted"), blocked());
    await h.prompt("a question");
    await h.settle(4);
    assertOneCopy(h, OBJECTIVE, 2);
    assertStablePrefix(h);
});

test("after /goal edit every request carries the new objective once", async (t) => {
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(1);

    h.script(work(), complete(), say("final reply"));
    await h.prompt("/goal edit OBJ-BETA-91c");
    await h.settle(4);

    assertOneCopy(h, "OBJ-BETA-91c", 1);
    assertStablePrefix(h);
});

test("an edit during a run reaches the next request once", async (t) => {
    const h = await Harness.create(t);
    h.script(
        async () => {
            await h.prompt("/goal edit OBJ-BETA-91c");
            return work();
        },
        complete(),
        say("final reply"),
    );
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(3);

    assertOneCopy(h, "OBJ-BETA-91c", 1);
    assertStablePrefix(h);
});

test("after an edit and then a compaction only the edited objective is injected", async (t) => {
    const h = await Harness.create(t);
    await withHistory(h);
    h.script(blocked());
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(2);
    h.script(work(), blocked());
    await h.prompt("/goal edit OBJ-BETA-91c");
    await h.settle(4);

    await h.session.compact();
    await h.idle(300);
    h.script(say("noted"), blocked());
    await h.prompt("a question");
    await h.settle(6);

    assert.equal(h.compactions.length, 1);
    assertOneCopy(h, "OBJ-BETA-91c", 4);
    assert.deepEqual(
        h.requests.slice(4).map((request) => copies(request, OBJECTIVE)),
        [0, 0],
    );
});

test("after `revise` every request carries the revised objective once", async (t) => {
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt(`/goal ${OBJECTIVE}`);
    await h.settle(1);

    h.script(
        goalCall({ action: "revise", objective: "OBJ-BETA-91c", quote: "use rust" }),
        work(),
        complete(),
        say("final reply"),
    );
    await h.prompt("please use rust");
    await h.settle(5);

    assertOneCopy(h, "OBJ-BETA-91c", 2);
    assertStablePrefix(h);
});

test("a paused goal gets no new copy after a compaction", async (t) => {
    const h = await Harness.create(t);
    await withHistory(h);
    h.script(held(createGate()));
    await h.prompt(`/goal ${OBJECTIVE}`);
    await until(() => h.requests.length === 2, "the run has started");
    await h.session.abort();
    await h.idle(300);
    h.script(say(FILLER));
    await h.prompt("unrelated question");
    await h.settle(3);

    await h.session.compact();
    await h.idle(300);
    assert.equal(savedContextCopies(h, OBJECTIVE), 0);

    h.script(complete(), say("final reply"));
    await h.prompt("/goal resume");
    await h.settle(5);
    assertOneCopy(h, OBJECTIVE, 3);
});
