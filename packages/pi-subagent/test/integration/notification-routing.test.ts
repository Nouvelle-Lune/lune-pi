/**
 * Which ended turns the manager hands to the delivery, for which branch, and once.
 *
 * The timing itself, including interruptions, is Core's `MessageDelivery` and is tested there.
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { RUN_NOTIFICATION_TYPE } from "../../src/notify/run-notification.ts";
import {
    createFixture,
    startGated,
    treeEvent,
    waitForTurns,
    type Fixture,
    type SentMessage,
} from "../harness/fixture.ts";

/**
 * The delivery's waits are driven by mocked timers, enabled once the runs wait at the model so the
 * runs themselves keep real timers. A negative assertion then needs no sleeping.
 */
function mockDeliveryTimers(t: TestContext): () => void {
    t.mock.timers.enable({ apis: ["setTimeout"] });

    return () => t.mock.timers.tick(10_000);
}

function baseEntry(fx: Fixture): string {
    return fx.parent.appendMessage({ role: "user", content: "hello", timestamp: 1 });
}

function runIds(message: { details?: unknown }): string[] {
    return (message.details as { runs: Array<{ runId: string }> }).runs.map((run) => run.runId);
}

const sentRunIds = (sent: readonly SentMessage[]) => sent.map((entry) => runIds(entry.message));

/** Moves the parent to `entry`, as a completed `/tree` navigation does. */
function moveTo(fx: Fixture, entry: string): string | null {
    const left = fx.parent.getLeafId();
    fx.parent.branch(entry);

    return left;
}

test("reports of turns that end close together are one message, oldest first", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const first = await startGated(fx, manager, { task: "one" });
    const second = await startGated(fx, manager, { task: "two" });
    const letTimePass = mockDeliveryTimers(t);

    second.gate.open();
    await waitForTurns(manager, second.run, 1);
    first.gate.open();
    await waitForTurns(manager, first.run, 1);
    letTimePass();

    assert.deepEqual(sentRunIds(fx.pi.sent), [[second.run.id, first.run.id]]);
    const { message, options } = fx.pi.sent[0]!;
    assert.deepEqual(
        [message.customType, message.display, options],
        [RUN_NOTIFICATION_TYPE, true, { triggerTurn: true }],
    );
});

test("a report that ends while the main agent works is stored at the end of its turn, once", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const { run, gate } = await startGated(fx, manager, { task: "work" });
    const letTimePass = mockDeliveryTimers(t);

    fx.state.idle = false;
    gate.open();
    await waitForTurns(manager, run, 1);

    const boundary = fx.pi.endTurn();

    assert.equal(boundary?.continue, true);
    assert.deepEqual(
        boundary?.entries.map((entry) => [entry.type, entry.customType, runIds(entry)]),
        [["custom_message", RUN_NOTIFICATION_TYPE, [run.id]]],
    );
    assert.equal(manager.reportPending(run), false);
    assert.equal(fx.pi.endTurn(), undefined);

    fx.state.idle = true;
    letTimePass();

    assert.deepEqual(sentRunIds(fx.pi.sent), []);
});

test("a report of a run on another branch waits as pending and is delivered once on return", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const base = baseEntry(fx);
    const { run, gate } = await startGated(fx, manager, { task: "work" });
    const letTimePass = mockDeliveryTimers(t);

    gate.open();
    await waitForTurns(manager, run, 1);
    // The branch changes before the report goes out.
    moveTo(fx, base);
    letTimePass();

    assert.deepEqual(sentRunIds(fx.pi.sent), []);
    assert.equal(manager.reportPending(run), true);

    manager.afterTree(moveTo(fx, run.spawnEntryId));
    letTimePass();

    assert.deepEqual(sentRunIds(fx.pi.sent), [[run.id]]);
    assert.equal(manager.reportPending(run), false);

    manager.afterTree(moveTo(fx, base));
    manager.afterTree(moveTo(fx, run.spawnEntryId));
    letTimePass();

    assert.equal(fx.pi.sent.length, 1);
});

test("after /tree a waiting report of a run on both branches does not ask for a new run", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const { run, gate } = await startGated(fx, manager, { task: "work" });
    const letTimePass = mockDeliveryTimers(t);

    fx.state.idle = false;
    gate.open();
    await waitForTurns(manager, run, 1);
    // The user interrupts the main agent: the report is to be stored, not to start a run.
    fx.pi.emit("agent_settled", { aborted: true });
    const left = fx.parent.getLeafId();
    baseEntry(fx);
    manager.afterTree(left);
    fx.state.idle = true;
    letTimePass();

    assert.deepEqual(sentRunIds(fx.pi.sent), [[run.id]]);
    assert.deepEqual(fx.pi.sent[0]!.options, { triggerTurn: false });
});

test("Stop them: the interrupted turns wait while another branch is active and are sent on return", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const base = baseEntry(fx);
    const first = await startGated(fx, manager, { task: "one" });
    const second = await startGated(fx, manager, { task: "two" });
    const letTimePass = mockDeliveryTimers(t);

    fx.state.selectAnswer = "Stop them";
    // The main agent is not idle while the tree moves.
    fx.state.idle = false;
    await manager.beforeTree(
        treeEvent({ oldLeafId: fx.parent.getLeafId(), commonAncestorId: base }),
        fx.ctx,
    );

    assert.equal(first.run.state, "interrupted");
    assert.equal(second.run.state, "interrupted");

    manager.afterTree(moveTo(fx, base));
    fx.state.idle = true;
    letTimePass();

    assert.deepEqual(sentRunIds(fx.pi.sent), []);
    assert.equal(manager.reportPending(first.run), true);
    assert.equal(manager.reportPending(second.run), true);

    // The second run started after the first, so its branch contains both spawn entries.
    manager.afterTree(moveTo(fx, second.run.spawnEntryId));
    letTimePass();

    assert.equal(fx.pi.sent.length, 1);
    assert.deepEqual(sentRunIds(fx.pi.sent)[0]!.sort(), [first.run.id, second.run.id].sort());
    const content = String(fx.pi.sent[0]!.message.content);
    assert.equal(content.match(/stopped when the user left its branch/g)?.length, 2);
});

test("a cancelled dialog leaves the run running, and its report is sent when it ends", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const base = baseEntry(fx);
    const { run, gate } = await startGated(fx, manager, { task: "work" });
    const letTimePass = mockDeliveryTimers(t);

    fx.state.selectAnswer = undefined;

    const result = await manager.beforeTree(
        treeEvent({ oldLeafId: fx.parent.getLeafId(), commonAncestorId: base }),
        fx.ctx,
    );

    assert.deepEqual(result, { cancel: true });
    assert.equal(run.state, "running");

    gate.open();
    await waitForTurns(manager, run, 1);
    letTimePass();

    assert.deepEqual(sentRunIds(fx.pi.sent), [[run.id]]);
});

test("shutdown drops the waiting reports and removes the listeners", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const { run, gate } = await startGated(fx, manager, { task: "work" });
    const letTimePass = mockDeliveryTimers(t);

    gate.open();
    await waitForTurns(manager, run, 1);
    assert.equal(manager.reportPending(run), true, "guard: the report waits");

    await manager.shutdown();

    assert.equal(fx.pi.endTurn(), undefined);
    letTimePass();
    assert.deepEqual(sentRunIds(fx.pi.sent), []);
    assert.equal(fx.pi.handlerCount("turn_end"), 0);
    assert.equal(fx.pi.handlerCount("before_agent_start"), 0);
});
