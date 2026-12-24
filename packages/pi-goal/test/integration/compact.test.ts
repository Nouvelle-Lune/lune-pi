import assert from "node:assert/strict";
import { test } from "node:test";

import {
    blocked,
    complete,
    createGate,
    Harness,
    held,
    say,
    sleep,
    until,
    withHistory,
} from "../harness.ts";

async function runningGoal(h: Harness, requests: number): Promise<void> {
    h.script(held(createGate()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === requests, "the run has started");
}

function assertNeverDuringCompaction(h: Harness): void {
    assert.deepEqual(
        h.requests.filter((request) => request.compacting),
        [],
    );
}

test("/compact during a run keeps the goal active and continues it once", async (t) => {
    const h = await Harness.create(t);
    await withHistory(h);
    await runningGoal(h, 2);

    h.script(blocked());
    await h.session.compact();
    await h.settle(3, 400);

    assert.equal(h.compactions.length, 1);
    assert.ok(h.goals().every((goal) => goal.state === "active"));
    assert.equal(h.pauseNotices().length, 0);
    assertNeverDuringCompaction(h);
});

test("/compact with nothing to compact during a run still continues the goal once", async (t) => {
    const h = await Harness.create(t, { compaction: { keepRecentTokens: 100_000 } });
    await runningGoal(h, 1);

    h.script(complete(), say("final reply"));
    await assert.rejects(h.session.compact());
    await h.settle(3, 400);

    assert.equal(h.goal()?.state, "finished");
    assert.equal(h.pauseNotices().length, 0);
});

test("cancelling the /compact that interrupted a run pauses the goal", async (t) => {
    const h = await Harness.create(t);
    await withHistory(h);
    await runningGoal(h, 2);
    h.compactionGate = createGate();
    const compaction = assert.rejects(h.session.compact());
    await until(() => h.compactionStarted > 0, "/compact is in progress");
    await sleep(300);
    assert.equal(h.goal()?.state, "active");

    h.session.abortCompaction();
    await compaction;
    await h.idle(400);

    assert.equal(h.goal()?.pause?.cause, "aborted");
    assert.equal(h.pauseNotices().length, 1);
    assert.equal(h.requests.length, 2);
});

for (const [name, command, prepare] of [
    ["a new goal", "/goal OBJ-ALPHA", false],
    ["/goal resume", "/goal resume", true],
] as const) {
    test(`${name} during /compact changes state at once and starts a run afterwards`, async (t) => {
        const h = await Harness.create(t);
        await withHistory(h);
        if (prepare) {
            h.script(blocked());
            await h.prompt("/goal OBJ-ALPHA");
            await h.settle(2);
            await h.prompt("/goal pause");
        }
        const count = h.requests.length;
        const gate = createGate();
        h.compactionGate = gate;
        const compaction = h.session.compact();
        await until(() => h.compactionStarted > 0, "/compact is in progress");

        h.script(blocked());
        await h.prompt(command);
        assert.equal(h.goal()?.state, "active");
        await sleep(500);
        assert.equal(h.requests.length, count);

        gate.open();
        await compaction;
        await h.settle(count + 1, 400);
        assertNeverDuringCompaction(h);
    });
}
