/**
 * Lifecycle kills versus agent notifications.
 *
 * A session lifecycle can stop a running background shell without any human action: `/tree` to a
 * branch the shell does not belong to (`session_tree`) and ending a session (`session_shutdown`).
 * Those kills are bookkeeping, not results a user asked for, so the agent must not be interrupted
 * with a completion notification for them - while an explicit user kill through the inspector
 * still notifies (covered by `test/integration/inspector-kill.test.ts`).
 *
 * These tests drive the real extension and pi's own session events through `test/harness.ts`.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { FakePiHost } from "../harness.ts";
import {
    SHELL_STATUS_ENTRY,
    appendAssistantMessage,
    navigateTree,
    type ShellStatusSnapshot,
} from "../helpers/session-log.ts";
import {
    FakeSessionLog,
    createTempWorkDir,
    openSession,
    removeTempWorkDir,
    startBackgroundBashCommand,
    waitFor,
    type ExtensionSession,
    type SendMessageCall,
} from "../harness.ts";

/** The newest shell view snapshot the host persisted, if any. */
function lastSnapshot(host: FakePiHost): ShellStatusSnapshot | undefined {
    const call = [...host.appendEntryCalls]
        .reverse()
        .find((entry) => entry.customType === SHELL_STATUS_ENTRY);
    return call?.data as ShellStatusSnapshot | undefined;
}

/** Messages that asked pi to start an agent turn. */
function turnTriggers(host: FakePiHost): readonly SendMessageCall[] {
    return host.sendMessageCalls.filter((call) => call.options?.triggerTurn === true);
}

describe("pi-shell-inspector lifecycle notifications", () => {
    /** Pause long enough for a waiting notice to have been sent (the quiet time is 300ms). */
    const settleDelay = () => new Promise((resolve) => setTimeout(resolve, 450));

    /** An open session on `sessionLog` with an assistant message as its leaf. */
    async function openTreeSession(label: string): Promise<{
        session: ExtensionSession;
        workDir: string;
        log: FakeSessionLog;
        branch: string;
    }> {
        const workDir = createTempWorkDir(label);
        const log = new FakeSessionLog({ cwd: workDir });
        const root = log.appendMessage("root").id;
        const session = await openSession(workDir, { sessionLog: log });
        return { session, workDir, log, branch: root };
    }

    it("kills a running shell of the branch pi leaves on session_tree without notifying the agent", async () => {
        const { session, workDir, log, branch } = await openTreeSession("tree-kill-single");

        try {
            appendAssistantMessage(log);
            const { jobId } = await startBackgroundBashCommand(session.tool, {
                command: "sleep 30",
                ctx: session.ctx,
                toolCallId: "call-tree-kill",
            });
            const running = session.manager.getJob(jobId)!;

            await navigateTree(session.host, session.ctx, log, branch);

            assert.equal(running.controller.signal.aborted, true, "leaving the branch stops it");
            assert.equal(session.manager.getJob(jobId), undefined, "and drops the runtime job");
            await settleDelay();
            assert.deepEqual(session.host.sendMessageCalls, [], "a lifecycle kill must not notify");
            assert.deepEqual(turnTriggers(session.host), [], "nor trigger an agent turn");
        } finally {
            await session.host.emit("session_shutdown", session.ctx);
            removeTempWorkDir(workDir);
        }
    });

    it("kills every running shell of the branch pi leaves without notifying for any of them", async () => {
        const { session, workDir, log, branch } = await openTreeSession("tree-kill-many");

        try {
            appendAssistantMessage(log);
            const ids = ["call-tree-a", "call-tree-b", "call-tree-c"];
            const controllers: AbortController[] = [];
            for (const id of ids) {
                await startBackgroundBashCommand(session.tool, {
                    command: `sleep 30 # ${id}`,
                    ctx: session.ctx,
                    toolCallId: id,
                });
                controllers.push(session.manager.getJob(id)!.controller);
            }

            await navigateTree(session.host, session.ctx, log, branch);

            assert.deepEqual(
                controllers.map((controller) => controller.signal.aborted),
                [true, true, true],
            );
            assert.deepEqual(session.manager.getAllJobsList(), []);
            await settleDelay();
            assert.deepEqual(session.host.sendMessageCalls, [], "none of the kills may notify");
            assert.deepEqual(turnTriggers(session.host), []);
            // The record written while leaving the branch stays on the branch that was left.
            const snapshot = lastSnapshot(session.host);
            assert.deepEqual(
                snapshot?.jobs.map((job) => [job.id, job.status]),
                ids.map((id) => [id, "running"]),
            );
        } finally {
            await session.host.emit("session_shutdown", session.ctx);
            removeTempWorkDir(workDir);
        }
    });

    it("drops the notice of a job that the prune killed and still sends the notice of a kept job", async () => {
        const { session, workDir, log } = await openTreeSession("tree-prune-notice");

        try {
            const keptAnchor = appendAssistantMessage(log, "kept round");
            await startBackgroundBashCommand(session.tool, {
                command: "sleep 0.5; printf kept",
                ctx: session.ctx,
                toolCallId: "call-kept",
            });
            appendAssistantMessage(log, "pruned round");
            await startBackgroundBashCommand(session.tool, {
                command: "sleep 30",
                ctx: session.ctx,
                toolCallId: "call-pruned",
            });

            await navigateTree(session.host, session.ctx, log, keptAnchor);
            assert.equal(session.manager.getJob("call-pruned"), undefined);
            await waitFor("the kept notice", () => session.host.sendMessageCalls.length >= 1);
            await settleDelay();

            const ids = session.host.sendMessageCalls.map((call) =>
                JSON.stringify(call.message.details),
            );
            assert.equal(ids.length, 1, "only one notice may come out");
            assert.match(ids[0]!, /call-kept/);
            assert.doesNotMatch(ids[0]!, /call-pruned/);
        } finally {
            await session.host.emit("session_shutdown", session.ctx);
            removeTempWorkDir(workDir);
        }
    });

    it("kills a running shell on session_shutdown without notifying and without a live subscription", async () => {
        const workDir = createTempWorkDir("shutdown-kill");
        const session = await openSession(workDir);

        try {
            const { jobId } = await startBackgroundBashCommand(session.tool, {
                command: "sleep 30",
                ctx: session.ctx,
                toolCallId: "call-shutdown-kill",
            });
            const running = session.manager.getJob(jobId)!;

            await session.host.emit("session_shutdown", session.ctx);

            assert.equal(running.controller.signal.aborted, true, "shutdown must stop the shell");
            assert.equal(
                session.manager.getJob(jobId),
                undefined,
                "shutdown drops the runtime job",
            );
            assert.deepEqual(
                session.host.sendMessageCalls,
                [],
                "shutdown must not notify for the shells it kills",
            );
            assert.deepEqual(
                turnTriggers(session.host),
                [],
                "shutdown must not trigger an agent turn",
            );

            const snapshot = lastSnapshot(session.host);
            assert.equal(
                snapshot?.jobs.find((job) => job.id === jobId)?.status,
                "killed",
                "shutdown must persist the shell as killed",
            );

            // The notification subscription was removed before the clear: a later manager mutation
            // cannot reach the ended session.
            session.manager.startJob({
                id: "after-shutdown",
                command: "echo late",
                cwd: workDir,
                controller: new AbortController(),
            });
            session.manager.settleJob("after-shutdown", { type: "completed", exitCode: 0 });

            assert.deepEqual(
                session.host.sendMessageCalls,
                [],
                "the ended session must not be notified again",
            );
            assert.deepEqual(
                turnTriggers(session.host),
                [],
                "the ended session must not trigger an agent turn again",
            );
        } finally {
            removeTempWorkDir(workDir);
        }
    });
});
