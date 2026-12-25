import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";

import { SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";

import { RUN_ENTRY_TYPE, TURN_ENTRY_TYPE } from "../../src/run/types.ts";
import {
    createFixture,
    definition,
    gatedResponse,
    liveSessionOf,
    readJsonl,
    reportResponse,
    startGated,
    textResponse,
    waitForTurns,
} from "../harness/fixture.ts";
import { createGate, within } from "../harness/wait.ts";

test("a new manager over the same parent session restores runs, their state from the run file", async (t) => {
    const fx = await createFixture(t);
    const first = fx.createManager([definition({ name: "reviewer", body: "Be brief." })]);

    fx.faux.setResponses([
        reportResponse("needs_input", "Stuck.", { question: "Which file?" }),
        reportResponse("done", "fine"),
    ]);
    const asked = await first.start({ task: "one", agent: "reviewer" }, fx.ctx);
    const finished = await first.start({ task: "two" }, fx.ctx);
    await waitForTurns(first, asked, 1);
    await waitForTurns(first, finished, 1);
    await first.shutdown();

    const second = fx.createManager();

    second.restore();

    const restored = second.branchRuns();
    const byId = new Map(restored.map((run) => [run.id, run]));
    const askedAgain = byId.get(asked.id)!;
    const finishedAgain = byId.get(finished.id)!;

    assert.deepEqual(restored.map((run) => run.id).sort(), [asked.id, finished.id].sort());
    assert.equal(askedAgain.isLive, false);
    assert.equal(askedAgain.readOnly, false);
    assert.equal(askedAgain.name, "reviewer");
    assert.equal(askedAgain.state, "idle");
    assert.equal(askedAgain.needsInput, true);
    assert.equal(askedAgain.lastTurn?.report?.question, "Which file?");
    assert.deepEqual(askedAgain.snapshot?.definition?.body, "Be brief.");
    assert.equal(finishedAgain.lastTurn?.report?.summary, "fine");
    assert.equal(finishedAgain.turns, 1);
    assert.ok(finishedAgain.usage.total > 0);
});

test("a restored idle run accepts send and reopens its session", async (t) => {
    const fx = await createFixture(t);
    const first = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "first")]);
    const original = await first.start({ task: "one" }, fx.ctx);
    await waitForTurns(first, original, 1);
    await first.shutdown();

    const second = fx.createManager();

    second.restore();

    const run = second.branchRun(original.id);

    fx.faux.setResponses([reportResponse("done", "after restart")]);
    const outcome = await second.send(run, "continue", "main-agent");
    await waitForTurns(second, run, 2);

    assert.equal(outcome, "started");
    assert.equal(run.isLive, true);
    assert.equal(run.lastTurn?.report?.summary, "after restart");
    assert.deepEqual(
        liveSessionOf(run)
            .session.messages.filter((message) => message.role === "user")
            .map((message) =>
                typeof message.content === "string"
                    ? message.content
                    : message.content
                          .map((part) => (part.type === "text" ? part.text : ""))
                          .join(""),
            ),
        ["one", "continue"],
    );
});

test("a run stopped by the parent's shutdown is restored as interrupted", async (t) => {
    const fx = await createFixture(t);
    const first = fx.createManager();
    const { run } = await startGated(fx, first, { task: "slow" });

    await first.shutdown();

    assert.equal(run.state, "interrupted");

    const second = fx.createManager();

    second.restore();

    const restored = second.branchRun(run.id);

    assert.equal(restored.state, "interrupted");
    assert.equal(restored.lastTurn?.stoppedBy, "shutdown");
});

test("runs inherited through /fork or /clone are read-only and cannot be continued", async (t) => {
    const fx = await createFixture(t);
    const first = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "original work")]);
    const original = await first.start({ task: "one" }, fx.ctx);
    await waitForTurns(first, original, 1);
    await first.shutdown();

    // A forked session carries the parent's entries but has an ID of its own.
    const forked = SessionManager.create(fx.cwd, `${fx.root}/forked-sessions`);

    for (const entry of fx.parent.getEntries()) {
        if (entry.type === "custom" && entry.customType === RUN_ENTRY_TYPE) {
            forked.appendCustomEntry(entry.customType, entry.data);
        }
    }

    const forkCtx = Object.create(fx.ctx, {
        sessionManager: { value: forked },
    }) as ExtensionContext;
    const second = fx.createManager([], forkCtx);

    second.restore();

    const inherited = second.branchRun(original.id);

    assert.notEqual(forked.getSessionId(), fx.parent.getSessionId());
    assert.equal(inherited.readOnly, true);
    assert.equal(inherited.parentSessionId, fx.parent.getSessionId());
    assert.equal(inherited.lastTurn?.report?.summary, "original work");
    await assert.rejects(second.send(inherited, "go on", "user"), /read-only/);
    assert.equal(inherited.isLive, false);
});

test("an inline run started after a restore does not reuse an inherited run's name", async (t) => {
    const fx = await createFixture(t);
    const first = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "ok"), reportResponse("done", "ok")]);
    await first.start({ task: "a" }, fx.ctx);
    await first.start({ task: "b" }, fx.ctx);
    await first.shutdown();

    const second = fx.createManager();

    second.restore();
    fx.faux.setResponses([reportResponse("done", "ok")]);

    const next = await second.start({ task: "c" }, fx.ctx);

    assert.equal(next.name, "run-3");
});

test("shutdown interrupts running runs, closes every session and sends no notification", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "idle one")]);
    const idle = await manager.start({ task: "quick" }, fx.ctx);
    await waitForTurns(manager, idle, 1);
    // Spy on the idle run's extension shutdown: the built-ins must close their connections.
    const emitted: string[] = [];
    const runner = liveSessionOf(idle).session.extensionRunner;
    const emit = runner.emit.bind(runner);

    runner.emit = (async (event: { type: string }) => {
        emitted.push(event.type);

        return emit(event as never);
    }) as typeof runner.emit;

    const { run: running } = await startGated(fx, manager, { task: "slow" });
    const sentBefore = fx.pi.sent.length;

    await manager.shutdown();

    assert.equal(running.state, "interrupted");
    assert.equal(running.lastTurn?.stoppedBy, "shutdown");
    assert.equal(idle.isLive, false);
    assert.equal(running.isLive, false);
    assert.ok(emitted.includes("session_shutdown"), "the idle run's built-ins were not shut down");

    const recorded = readJsonl(running.file).filter(
        (line) => line["customType"] === "lune-subagent-turn",
    );

    assert.equal(recorded.length, 1);
    assert.equal((recorded[0]!["data"] as { state: string }).state, "interrupted");

    // Nothing is delivered once the shutdown began, queued notifications included.
    assert.equal(fx.pi.sent.length, sentBefore);
    await assert.rejects(manager.start({ task: "late" }, fx.ctx), /shutting down/);
});

/** A settled run and a counter of the model requests made after its first turn. */
async function settledRun(t: TestContext) {
    const fx = await createFixture(t);
    const manager = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "one")]);

    const run = await manager.start({ task: "first" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    const requests = { count: 0 };
    const late = () => {
        requests.count += 1;

        return reportResponse("done", "late");
    };

    fx.faux.setResponses([late, late, late]);

    return { manager, run, requests };
}

for (const { name, closed, texts } of [
    { name: "a send that reopens a closed run", closed: true, texts: ["again"] },
    { name: "a send to a loaded run", closed: false, texts: ["again"] },
    { name: "sends queued behind each other", closed: true, texts: ["x", "y"] },
]) {
    test(`${name} is refused by a shutdown and reaches no model`, async (t) => {
        const { manager, run, requests } = await settledRun(t);

        if (closed) {
            await run.close();
        }

        const sends = texts.map((text) =>
            assert.rejects(manager.send(run, text, "user"), /shutting down/),
        );

        await manager.shutdown();
        await within(Promise.all(sends), "the sends to be refused");

        assert.equal(requests.count, 0);
        assert.equal(run.isLive, false);
        assert.equal(run.turns, 1);
        assert.notEqual(run.state, "running");
    });
}

/** What a crash leaves: the turn's messages without the record of its end, which is written last. */
function dropLastTurnRecord(file: string): void {
    const lines = readFileSync(file, "utf8").trimEnd().split("\n");
    const last = JSON.parse(lines.at(-1)!) as { customType?: string };

    assert.equal(last.customType, TURN_ENTRY_TYPE);
    writeFileSync(file, `${lines.slice(0, -1).join("\n")}\n`);
}

for (const { status, extra } of [
    { status: "needs_input", extra: { question: "Which file?" } },
    { status: "blocked", extra: { reason: "No access." } },
] as const) {
    test(`a turn cut off by a crash replaces the ${status} report of the turn before it`, async (t) => {
        const fx = await createFixture(t);
        const manager = fx.createManager();

        fx.faux.setResponses([reportResponse(status, "first", extra)]);
        const run = await manager.start({ task: "work" }, fx.ctx);
        await waitForTurns(manager, run, 1);

        const gate = createGate();
        const reached = createGate();

        fx.faux.setResponses([
            gatedResponse(gate, reached.open, textResponse("Looking.")),
            textResponse("Reading it now."),
        ]);
        await manager.send(run, "a.txt", "user");
        await within(reached.opened, "the answer to reach the model");
        await manager.send(run, "also check b.txt", "main-agent");
        gate.open();
        await waitForTurns(manager, run, 2);
        await manager.shutdown();
        dropLastTurnRecord(run.file);

        const second = fx.createManager();

        second.restore();

        const restored = second.branchRun(run.id);

        assert.equal(restored.state, "interrupted");
        assert.equal(restored.turns, 1);
        assert.equal(restored.needsInput, false);
        assert.equal(restored.needsAttention, false);
        assert.equal(restored.lastTurn?.state, "interrupted");
        assert.equal(restored.lastTurn?.stoppedBy, "shutdown");
        assert.equal(restored.lastTurn?.report?.status, undefined);
        assert.equal(restored.lastTurn?.earlierReports, undefined);
        assert.equal(restored.lastTurn?.unreportedMessage, "Reading it now.");
        assert.equal(restored.lastTurn?.userWrote, true);
        assert.deepEqual(restored.lastTurn?.userMessages, ["a.txt"]);

        fx.faux.setResponses([reportResponse("done", "resumed")]);
        await second.send(restored, "go on", "main-agent");
        await waitForTurns(second, restored, 2);

        assert.equal(restored.state, "idle");
        assert.equal(restored.lastTurn?.report?.summary, "resumed");
    });
}

test("a report made in a turn that a crash cut off is that turn's report", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();

    fx.faux.setResponses([reportResponse("needs_input", "first", { question: "Which file?" })]);
    const run = await manager.start({ task: "work" }, fx.ctx);
    await waitForTurns(manager, run, 1);

    fx.faux.setResponses([reportResponse("done", "second")]);
    await manager.send(run, "a.txt", "main-agent");
    await waitForTurns(manager, run, 2);
    await manager.shutdown();
    dropLastTurnRecord(run.file);

    const second = fx.createManager();

    second.restore();

    const restored = second.branchRun(run.id);

    assert.equal(restored.state, "interrupted");
    assert.equal(restored.turns, 1);
    assert.equal(restored.needsInput, false);
    assert.deepEqual(restored.lastTurn?.report, { status: "done", summary: "second" });
    assert.equal(restored.lastTurn?.unreportedMessage, undefined);
    assert.equal(restored.lastTurn?.userWrote, false);
});
