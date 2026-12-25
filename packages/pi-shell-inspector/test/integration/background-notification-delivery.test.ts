/**
 * What this extension hands to the delivery of background shell notices: which shells, for which
 * branch, once, and only while its session lives.
 *
 * The timing itself, including interruptions, is Core's `MessageDelivery` and is tested there.
 */
import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";

import type { BackgroundShellNotificationDetails } from "../../src/shell/shell-notification.ts";
import { appendAssistantMessage } from "../helpers/session-log.ts";
import {
    FakeSessionLog,
    createFakeContext,
    createTempWorkDir,
    endTurn,
    registerExtension,
    removeTempWorkDir,
    type TurnBoundary,
} from "../harness.ts";

const NOTICE_TYPE = "background-shell-notification";
/** Longer than any wait of the delivery. */
const LONG_AFTER = 10_000;

/** A started session whose agent the test makes busy or idle, under mocked timers. */
async function openMockedSession(t: TestContext) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const workDir = createTempWorkDir("notice-delivery");
    const log = new FakeSessionLog({ cwd: workDir });
    log.appendMessage("prompt");
    const agent = { idle: false };
    const ctx = createFakeContext(workDir, { sessionLog: log, isIdle: () => agent.idle });
    const host = registerExtension(workDir, log);
    await host.emit("session_start", ctx);
    t.after(async () => {
        await host.emit("session_shutdown", ctx);
        removeTempWorkDir(workDir);
    });

    /** Run a job to its end without a process. */
    function end(id: string, anchorEntryId?: string): void {
        host.manager.startJob({
            id,
            command: `echo ${id}`,
            cwd: workDir,
            anchorEntryId,
            controller: new AbortController(),
        });
        host.manager.appendOutput(id, `${id}-output\n`);
        host.manager.settleJob(id, { type: "completed", exitCode: 0 });
    }

    /** Let the agent become idle and every wait pass. */
    function goIdle(): void {
        agent.idle = true;
        t.mock.timers.tick(LONG_AFTER);
    }

    return { host, ctx, log, agent, end, goIdle };
}

function jobIds(message: { details?: unknown }): string[] {
    const details = message.details as BackgroundShellNotificationDetails;
    return details.jobs.map((job) => job.shellJobId);
}

describe("pi-shell-inspector notice delivery", () => {
    it("stores the shells that ended during a turn as one entry and continues the run", async (t) => {
        const session = await openMockedSession(t);
        const expectedIds = Array.from({ length: 12 }, (_, index) => `job-${index}`);
        for (const id of expectedIds) session.end(id);
        const earlier = [{ type: "custom", customType: "another-extension" }];

        const boundary = await endTurn(session.host, session.ctx, earlier);

        assert.equal(boundary?.continue, true);
        const actualEntries: TurnBoundary["entries"] = boundary!.entries;
        assert.equal(actualEntries.length, 2, "one notice after the entries already there");
        assert.deepEqual(actualEntries[0], earlier[0]);
        const notice = actualEntries[1]!;
        assert.deepEqual(
            [notice.type, notice.customType, notice.display],
            ["custom_message", NOTICE_TYPE, true],
        );
        assert.deepEqual(jobIds(notice), expectedIds);
        for (const id of expectedIds) {
            assert.ok(String(notice.content).includes(`${id}-output`), `section of ${id}`);
        }
        assert.deepEqual(session.host.sendMessageCalls, []);
    });

    it("does not tell the agent about a shell again after it was handed over", async (t) => {
        const session = await openMockedSession(t);
        session.end("first");
        await endTurn(session.host, session.ctx);

        assert.equal(await endTurn(session.host, session.ctx), undefined);
        session.goIdle();
        assert.deepEqual(session.host.sendMessageCalls, []);

        session.agent.idle = false;
        session.end("second");
        const actual = await endTurn(session.host, session.ctx);
        assert.deepEqual(actual!.entries.map(jobIds), [["second"]]);
    });

    it("drops a waiting notice of another branch and sends those of this branch and those without an anchor", async (t) => {
        const session = await openMockedSession(t);
        const root = session.log.leafId!;
        const left = appendAssistantMessage(session.log, "branch that is left");
        session.log.setLeaf(root);
        const active = appendAssistantMessage(session.log, "active branch");
        session.end("off-branch", left);
        session.end("on-branch", active);
        session.end("unanchored");

        session.goIdle();

        const actual = session.host.sendMessageCalls.map((call) => jobIds(call.message));
        assert.deepEqual(actual, [["on-branch", "unanchored"]]);
    });

    it("sends nothing when every waiting shell belongs to another branch", async (t) => {
        const session = await openMockedSession(t);
        const root = session.log.leafId!;
        const left = appendAssistantMessage(session.log, "branch that is left");
        session.log.setLeaf(root);
        session.end("off-branch", left);

        assert.equal(await endTurn(session.host, session.ctx), undefined);
        session.goIdle();

        assert.deepEqual(session.host.sendMessageCalls, []);
    });

    it("drops what still waits at session_shutdown and stops listening to the manager", async (t) => {
        const session = await openMockedSession(t);
        session.end("waiting");

        await session.host.emit("session_shutdown", session.ctx);
        session.end("after-shutdown");
        const boundary = await endTurn(session.host, session.ctx);
        session.goIdle();

        assert.equal(boundary, undefined);
        assert.deepEqual(session.host.sendMessageCalls, []);
        assert.deepEqual(session.host.handlers("turn_end"), []);
        assert.deepEqual(session.host.handlers("before_agent_start"), []);
    });

    it("keeps one delivery when session_start fires again", async (t) => {
        const session = await openMockedSession(t);

        await session.host.emit("session_start", session.ctx);
        session.end("once");

        assert.equal(session.host.handlers("turn_end").length, 1);
        session.goIdle();
        const actual = session.host.sendMessageCalls.map((call) => jobIds(call.message));
        assert.deepEqual(actual, [["once"]]);
    });
});
