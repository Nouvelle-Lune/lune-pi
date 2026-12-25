import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { blocked, clock, complete, Harness, MINUTE, say, setWakeup } from "../harness.ts";

async function reopen(t: TestContext, h: Harness, whileClosedMs = 0): Promise<Harness> {
    const sessionFile = h.sessionFile;
    await h.close();
    clock.jump(whileClosedMs);
    const reopened = await Harness.create(t, { dir: h.dir, sessionFile });
    await reopened.idle(300);
    return reopened;
}

/** A waiting goal with its own wakeup, in a session file. */
async function waitingGoal(t: TestContext): Promise<Harness> {
    const h = await Harness.create(t, { persisted: true });
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    return h;
}

/** A standalone wakeup that the agent set in an ordinary turn. */
async function standaloneWakeup(t: TestContext): Promise<Harness> {
    const h = await Harness.create(t, { persisted: true });
    h.script(setWakeup("STANDALONE-CHECK"));
    await h.prompt("remind me later");
    await h.settle(1);
    assert.equal(h.pendingWakeup()?.goalId, undefined);
    return h;
}

test("reopening the session pauses the goal and cancels its wakeup", async (t) => {
    const first = await waitingGoal(t);
    const h = await reopen(t, first);

    assert.equal(h.goal()?.pause?.cause, "reopened");
    assert.equal(h.pendingWakeup(), undefined);
    assert.deepEqual(h.outcomes(), ["cancelled"]);
    clock.advance(61 * MINUTE);
    await h.idle(300);
    assert.equal(h.requests.length, 0);

    h.script(complete(), say("final reply"));
    await h.prompt("/goal resume");
    await h.settle(2);
    assert.equal(h.goal()?.state, "finished");
});

test("reopening keeps a standalone wakeup that is still ahead and delivers it once", async (t) => {
    const first = await standaloneWakeup(t);
    const id = first.pendingWakeup()?.id;
    const h = await reopen(t, first, 10 * MINUTE);
    assert.equal(h.pendingWakeup()?.id, id);
    assert.equal(h.requests.length, 0);

    h.script(say("woken"));
    clock.advance(51 * MINUTE);
    await h.settle(1);
    assert.ok(h.carries(0, "STANDALONE-CHECK"));
    assert.deepEqual(h.outcomes(), ["delivered"]);
});

test("reopening after the due time marks a standalone wakeup missed and tells the user", async (t) => {
    const first = await standaloneWakeup(t);
    const h = await reopen(t, first, 120 * MINUTE);

    assert.deepEqual(h.outcomes(), ["missed"]);
    assert.ok(h.warnings().some((text) => text.includes("STANDALONE-CHECK")));
    assert.equal(h.requests.length, 0);
});

test("a fork pauses the goal and carries no wakeup; the original keeps the standalone one", async (t) => {
    const h = await standaloneWakeup(t);
    const id = h.pendingWakeup()?.id;
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(2);
    const original = h.sessionFile;

    await h.fork(h.session.sessionManager.getLeafId()!);
    assert.notEqual(h.sessionFile, original);
    assert.equal(h.goal()?.pause?.cause, "forked");
    assert.equal(h.pendingWakeup(), undefined);
    const count = h.requests.length;
    clock.advance(61 * MINUTE);
    await h.idle(300);
    assert.equal(h.requests.length, count);
    clock.jump(-61 * MINUTE);

    await h.switchSession(original);
    assert.equal(h.pendingWakeup()?.id, id);
});

test("a goal wakeup is not carried into a fork", async (t) => {
    const h = await waitingGoal(t);
    await h.fork(h.session.sessionManager.getLeafId()!);

    assert.equal(h.goal()?.pause?.cause, "forked");
    assert.equal(h.pendingWakeup(), undefined);
    clock.advance(61 * MINUTE);
    await h.idle(300);
    assert.equal(h.requests.length, 1);
});

function firstAssistantEntry(h: Harness): string {
    const entry = h.session.sessionManager
        .getBranch()
        .find((e) => e.type === "message" && e.message.role === "assistant");
    assert.ok(entry);
    return entry.id;
}

test("moving in the tree pauses the goal and cancels its wakeup", async (t) => {
    const h = await waitingGoal(t);
    await h.navigate(firstAssistantEntry(h));

    assert.equal(h.goal()?.state, "paused");
    assert.equal(h.goal()?.pause?.cause, "moved");
    assert.deepEqual(h.outcomes(), ["cancelled"]);
    clock.advance(61 * MINUTE);
    await h.idle(300);
    assert.equal(h.requests.length, 1);
});

test("moving in the tree keeps a standalone wakeup", async (t) => {
    const h = await standaloneWakeup(t);
    const id = h.pendingWakeup()?.id;
    await h.navigate(firstAssistantEntry(h));
    assert.equal(h.pendingWakeup()?.id, id);

    h.script(say("woken"));
    clock.advance(61 * MINUTE);
    await h.settle(2);
    assert.deepEqual(h.outcomes(), ["delivered"]);
});

for (const end of ["delivered", "cancelled"] as const) {
    test(`moving back to before a wakeup was ${end} does not bring it back`, async (t) => {
        const h = await standaloneWakeup(t);
        const whilePending = h.session.sessionManager.getLeafId()!;
        if (end === "delivered") {
            h.script(say("woken"));
            clock.advance(61 * MINUTE);
            await h.settle(2);
        } else {
            await h.prompt("/wakeup cancel");
        }
        assert.deepEqual(h.outcomes(), [end]);
        const count = h.requests.length;

        await h.navigate(whilePending);
        assert.equal(h.pendingWakeup(), undefined);
        clock.advance(120 * MINUTE);
        await h.idle(300);
        assert.equal(h.requests.length, count);
    });
}

test("/reload keeps a waiting goal and its wakeup, which is delivered once", async (t) => {
    const h = await waitingGoal(t);
    const before = h.goal();
    const id = h.pendingWakeup()?.id;
    await h.reload();
    await h.idle(300);

    assert.deepEqual(h.goal(), before);
    assert.equal(h.pendingWakeup()?.id, id);
    assert.equal(h.requests.length, 1);

    h.script(complete(), say("final reply"));
    clock.advance(61 * MINUTE);
    await h.settle(3, 300);
    assert.ok(h.carries(1, "GOAL-CHECK"));
    assert.deepEqual(h.outcomes(), ["delivered"]);
});

test("a wakeup that is overdue at /reload is delivered exactly once", async (t) => {
    const h = await waitingGoal(t);
    h.script(complete(), say("final reply"));
    clock.jump(61 * MINUTE);
    await h.session.reload();
    await h.settle(3, 300);
    clock.advance(61 * MINUTE);
    await h.idle(300);

    assert.equal(h.requests.length, 3);
    assert.deepEqual(h.outcomes(), ["delivered"]);
});

test("/reload keeps a standalone wakeup", async (t) => {
    const h = await standaloneWakeup(t);
    const id = h.pendingWakeup()?.id;
    await h.reload();
    assert.equal(h.pendingWakeup()?.id, id);

    h.script(say("woken"));
    clock.advance(61 * MINUTE);
    await h.settle(2, 300);
    assert.deepEqual(h.outcomes(), ["delivered"]);
});
