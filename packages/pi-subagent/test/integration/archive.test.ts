import assert from "node:assert/strict";
import { test } from "node:test";

import { ARCHIVE_ENTRY_TYPE } from "../../src/run/types.ts";
import {
    createFixture,
    reportResponse,
    startGated,
    waitForTurns,
    type Fixture,
} from "../harness/fixture.ts";

const archiveData = (fx: Fixture) =>
    fx.parent
        .getEntries()
        .flatMap((entry) =>
            entry.type === "custom" && entry.customType === ARCHIVE_ENTRY_TYPE ? [entry.data] : [],
        );

for (const from of ["main-agent", "user"] as const) {
    test(`a message from the ${from} restores an archived run and starts its new turn`, async (t) => {
        const fx = await createFixture(t);
        const manager = fx.createManager();

        fx.faux.setResponses([reportResponse("done", "first")]);
        const run = await manager.start({ task: "first task" }, fx.ctx);
        await waitForTurns(manager, run, 1);
        await fx.pi.waitForMessages(1);

        manager.archive([run], "user");
        assert.equal(manager.archivedBy(run), "user");

        fx.faux.setResponses([reportResponse("done", "second")]);
        const outcome = await manager.send(run, "again", from);
        await waitForTurns(manager, run, 2);

        assert.equal(outcome, "started");
        assert.equal(manager.archivedBy(run), undefined);
        assert.deepEqual(archiveData(fx), [
            { runIds: [run.id], archived: true, by: "user" },
            { runIds: [run.id], archived: false, by: from },
        ]);
    });
}

test("a message to a run that is not archived writes no archive entry", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "first")]);
    const run = await manager.start({ task: "first task" }, fx.ctx);
    await waitForTurns(manager, run, 1);

    fx.faux.setResponses([reportResponse("done", "second")]);
    await manager.send(run, "again", "main-agent");
    await waitForTurns(manager, run, 2);

    assert.deepEqual(archiveData(fx), []);
});

test("reportPending is true while the ended turn's notice waits, and false once it was handed to Pi", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const { run, gate } = await startGated(fx, manager, { task: "work" });

    assert.equal(manager.reportPending(run), false, "a run without an ended turn owes nothing");

    gate.open();
    await waitForTurns(manager, run, 1);

    // Waiting for the quiet delay.
    assert.equal(manager.reportPending(run), true);

    await fx.pi.waitForMessages(1);

    assert.equal(manager.reportPending(run), false);
});

test("reportPending is true while the notice waits for another branch and false after it was delivered", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const base = fx.parent.appendMessage({ role: "user", content: "hello", timestamp: 1 });
    const { run, gate } = await startGated(fx, manager, { task: "work" });

    fx.parent.branch(base);
    gate.open();
    await waitForTurns(manager, run, 1);

    assert.equal(manager.reportPending(run), true);

    const left = fx.parent.getLeafId();
    fx.parent.branch(run.spawnEntryId);
    manager.afterTree(left);
    await fx.pi.waitForMessages(1);

    assert.equal(manager.reportPending(run), false);
});
