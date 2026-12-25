/**
 * `/tree` navigation versus background shells.
 *
 * Moving the session leaf keeps the shells that started on the branch it moves to and stops the
 * others - but only once the move is done: `session_before_tree` still lets the user cancel (Esc
 * during the branch summary), so it only records the departing branch. A job belongs to a branch
 * through its anchor, the assistant message of the tool round that started it.
 *
 * These tests drive the real extension, a real pi `SessionManager` and real `sleep` processes,
 * moving the leaf in pi's order through `navigateTree()` (see `test/helpers/session-log.ts`).
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import {
    SHELL_STATUS_ENTRY,
    appendAssistantMessage,
    appendToolResult,
    navigateTree,
    type ShellStatusSnapshot,
} from "../helpers/session-log.ts";
import {
    FakeSessionLog,
    createTempWorkDir,
    openSession,
    removeTempWorkDir,
    startBackgroundBashCommand,
    type ExtensionSession,
} from "../harness.ts";

const BRANCH_LEFT = "pi session moved to another branch";

describe("pi-shell-inspector /tree navigation", () => {
    let workDir: string;
    let log: FakeSessionLog;
    let session: ExtensionSession;

    /** Session entries: root > u1 > a1 [J1] > t1 > u2 > a2 [J2]. */
    let ids: { root: string; u1: string; a1: string; t1: string; u2: string; a2: string };

    async function startJob(id: string): Promise<void> {
        await startBackgroundBashCommand(session.tool, {
            command: `sleep 30 # ${id}`,
            ctx: session.ctx,
            toolCallId: id,
        });
    }

    beforeEach(async () => {
        workDir = createTempWorkDir("tree-navigation");
        log = new FakeSessionLog({ cwd: workDir });
        session = await openSession(workDir, { sessionLog: log });

        const root = log.appendMessage("root").id;
        const u1 = log.appendMessage("first prompt").id;
        const a1 = appendAssistantMessage(log, "first round");
        await startJob("J1");
        const t1 = appendToolResult(log, "J1");
        const u2 = log.appendMessage("second prompt").id;
        const a2 = appendAssistantMessage(log, "second round");
        await startJob("J2");
        ids = { root, u1, a1, t1, u2, a2 };
    });

    afterEach(async () => {
        await session.host.emit("session_shutdown", session.ctx);
        removeTempWorkDir(workDir);
    });

    function listed(): string[] {
        return session.manager.getAllJobsList().map((job) => job.id);
    }

    it("keeps a job whose anchor is on the target branch and kills one anchored on the branch it leaves", async () => {
        const j1 = session.manager.getJob("J1")!;
        const j2 = session.manager.getJob("J2")!;

        await navigateTree(session.host, session.ctx, log, ids.a1);

        assert.equal(j1.status, "running", "J1 started on the target branch");
        assert.equal(j1.controller.signal.aborted, false);
        assert.equal(j2.status, "killed", "J2 started on the branch being left");
        assert.equal(j2.error, BRANCH_LEFT);
        assert.equal(j2.controller.signal.aborted, true);
        assert.deepEqual(listed(), ["J1"]);
    });

    it("keeps both jobs when the target is a later descendant of their anchors", async () => {
        await navigateTree(session.host, session.ctx, log, ids.a2);

        assert.deepEqual(listed(), ["J1", "J2"]);
        assert.deepEqual(
            session.manager.getAllJobsList().map((job) => job.status),
            ["running", "running"],
        );
    });

    it("kills the jobs that followed a user message when navigating to it, because the leaf becomes its parent", async () => {
        // Target u2 puts the leaf on t1: J1's round is behind it, J2's round comes after it.
        await navigateTree(session.host, session.ctx, log, ids.u2);
        assert.deepEqual(listed(), ["J1"], "only the job before the user message survives");

        // Target u1 puts the leaf on root: both rounds come after it.
        const j1 = session.manager.getJob("J1")!;
        await navigateTree(session.host, session.ctx, log, ids.u1);
        assert.deepEqual(listed(), [], "a job that followed the user message is stopped");
        assert.equal(j1.controller.signal.aborted, true);
    });

    it("kills nothing on session_before_tree and appends exactly one snapshot that keeps running jobs running", async () => {
        const entriesBefore = log.entries().length;
        const j1 = session.manager.getJob("J1")!;
        const j2 = session.manager.getJob("J2")!;

        await session.host.emit("session_before_tree", session.ctx, {
            preparation: { targetId: ids.a1, oldLeafId: log.leafId },
            signal: new AbortController().signal,
        });

        assert.deepEqual([j1.status, j2.status], ["running", "running"]);
        assert.deepEqual(
            [j1.controller.signal.aborted, j2.controller.signal.aborted],
            [false, false],
        );
        const added = log.entries().slice(entriesBefore);
        assert.equal(added.length, 1, "exactly one entry is appended");
        assert.equal(added[0]!.customType, SHELL_STATUS_ENTRY);
        const snapshot = added[0]!.data as ShellStatusSnapshot;
        const actual = snapshot.jobs.map((job) => [job.id, job.status, job.anchorEntryId]);
        assert.deepEqual(actual, [
            ["J1", "running", ids.a1],
            ["J2", "running", ids.a2],
        ]);
    });

    it("keeps every job running when the navigation is cancelled", async () => {
        await navigateTree(session.host, session.ctx, log, ids.root, { cancel: true });

        assert.deepEqual(listed(), ["J1", "J2"]);
        assert.deepEqual(
            session.manager.getAllJobsList().map((job) => job.status),
            ["running", "running"],
        );
    });

    describe("job anchors", () => {
        it("anchors a job started after a sequential tool result on the assistant message of its round", async () => {
            // Round: assistant message a2 > result of an earlier call > this call.
            appendToolResult(log, "earlier-call");
            await startJob("J3");

            assert.equal(session.manager.getJob("J3")!.anchorEntryId, ids.a2);
        });

        it("keeps a job on /tree to its round's assistant message when extensions saved entries before it started", async () => {
            log.sessionManager.appendUsage("subagent", "provider", "model", {
                input: 1,
                output: 1,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 2,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            });
            log.sessionManager.appendCustomEntry("another-extension", {});
            await startJob("J3");

            await navigateTree(session.host, session.ctx, log, ids.a2);

            assert.equal(session.manager.getJob("J3")?.status, "running");
            assert.equal(session.manager.getJob("J3")?.anchorEntryId, ids.a2);
        });

        it("anchors a job started right after the assistant message on that message", async () => {
            assert.equal(session.manager.getJob("J1")!.anchorEntryId, ids.a1);
            assert.equal(session.manager.getJob("J2")!.anchorEntryId, ids.a2);
        });
    });
});
