import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager, type ExtensionToolContext } from "@earendil-works/pi-coding-agent";

import type { RunNotificationDetails } from "../../src/notify/run-notification.ts";
import type { RunManager } from "../../src/run/run-manager.ts";
import type { Run } from "../../src/run/run.ts";
import { RUN_ENTRY_TYPE } from "../../src/run/types.ts";
import {
    describeWorktreeChanges,
    isWorktreeUnchanged,
    readWorktreeChanges,
} from "../../src/run/worktree.ts";
import { createSubagentTools } from "../../src/tools/subagent-tools.ts";
import {
    createFixture,
    definition,
    gatedResponse,
    liveSessionOf,
    reportResponse,
    startGated,
    waitForTurns,
} from "../harness/fixture.ts";
import { createRepo, git } from "../harness/git.ts";
import { createGate, until } from "../harness/wait.ts";

function listWorktrees(repo: string): string {
    return git(repo, "worktree", "list", "--porcelain");
}

function listDir(dir: string): string[] {
    return existsSync(dir) ? readdirSync(dir) : [];
}

async function repoFixture(t: Parameters<typeof createFixture>[0]) {
    const fx = await createFixture(t);
    const repo = join(fx.root, "repo");
    const head = createRepo(repo, { "a.txt": "committed\n", "sub/b.txt": "sub file\n" });

    return { fx, repo, head };
}

test("a worktree run gets a detached checkout of HEAD without the parent's uncommitted changes", async (t) => {
    const { fx, repo, head } = await repoFixture(t);
    const manager = fx.createManager();

    writeFileSync(join(repo, "a.txt"), "edited but uncommitted\n");
    writeFileSync(join(repo, "untracked.txt"), "new\n");
    fx.faux.setResponses([reportResponse("done", "ok")]);

    const parentCtx = Object.create(fx.ctx, { cwd: { value: repo } });
    const run = await manager.start({ task: "work", isolation: "worktree" }, parentCtx);
    await waitForTurns(manager, run, 1);

    const expectedPath = join(
        fx.agentDir,
        "lune-subagents",
        "worktrees",
        fx.parent.getSessionId(),
        run.id,
    );
    const snapshot = run.snapshot!;

    assert.equal(snapshot.isolation, "worktree");
    assert.equal(snapshot.worktree?.path, expectedPath);
    assert.equal(snapshot.worktree?.baseCommit, head);
    assert.equal(snapshot.worktree?.repoRoot, repo);
    assert.equal(snapshot.cwd, expectedPath);
    assert.equal(liveSessionOf(run).session.sessionManager.getCwd(), expectedPath);
    assert.equal(git(expectedPath, "rev-parse", "HEAD"), head);
    // A detached HEAD: no named branch was created for the run.
    assert.equal(git(expectedPath, "rev-parse", "--abbrev-ref", "HEAD"), "HEAD");
    assert.equal(git(expectedPath, "status", "--porcelain"), "");
    assert.equal(readFileSync(join(expectedPath, "a.txt"), "utf8"), "committed\n");
    assert.ok(!existsSync(join(expectedPath, "untracked.txt")));
    // The parent's own files stay as they were.
    assert.equal(readFileSync(join(repo, "a.txt"), "utf8"), "edited but uncommitted\n");
    assert.equal(git(repo, "branch", "--list").replace(/^\*\s*/, ""), "main");
});

test("a parent working in a subdirectory gets the matching subdirectory of the worktree", async (t) => {
    const { fx, repo } = await repoFixture(t);
    const manager = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "ok")]);

    const parentCtx = Object.create(fx.ctx, { cwd: { value: join(repo, "sub") } });
    const run = await manager.start({ task: "work", isolation: "worktree" }, parentCtx);
    await waitForTurns(manager, run, 1);

    assert.equal(run.snapshot!.cwd, join(run.snapshot!.worktree!.path, "sub"));
    assert.equal(readFileSync(join(run.snapshot!.cwd, "b.txt"), "utf8"), "sub file\n");
});

test("isolation: an inline call's isolation beats the shared default; a definition's isolation applies to its agent", async (t) => {
    const { fx, repo } = await repoFixture(t);
    const manager = fx.createManager([
        definition({ name: "isolated", isolation: "worktree" }),
        definition({ name: "plain", isolation: "shared" }),
    ]);
    const parentCtx = Object.create(fx.ctx, { cwd: { value: repo } });

    fx.faux.setResponses([
        reportResponse("done", "ok"),
        reportResponse("done", "ok"),
        reportResponse("done", "ok"),
        reportResponse("done", "ok"),
    ]);
    const fromDefinition = await manager.start({ task: "a", agent: "isolated" }, parentCtx);
    const sharedByDefinition = await manager.start({ task: "b", agent: "plain" }, parentCtx);
    const inlineWorktree = await manager.start({ task: "c", isolation: "worktree" }, parentCtx);
    const byDefault = await manager.start({ task: "d" }, parentCtx);

    assert.deepEqual(
        [fromDefinition, sharedByDefinition, inlineWorktree, byDefault].map((run) => [
            run.snapshot?.isolation,
            run.snapshot?.sources.isolation,
        ]),
        [
            ["worktree", "definition"],
            ["shared", "definition"],
            ["worktree", "call"],
            ["shared", "default"],
        ],
    );
    assert.equal(sharedByDefinition.snapshot?.cwd, repo);
    assert.equal(sharedByDefinition.snapshot?.worktree, undefined);
    assert.equal(byDefault.snapshot?.worktree, undefined);
    assert.notEqual(
        fromDefinition.snapshot?.worktree?.path,
        inlineWorktree.snapshot?.worktree?.path,
    );
});

test("isolation: an agent with an isolation in the call is rejected and creates no worktree", async (t) => {
    const { fx, repo } = await repoFixture(t);
    const manager = fx.createManager([definition({ name: "plain", isolation: "shared" })]);
    const parentCtx = Object.create(fx.ctx, { cwd: { value: repo } });
    const before = listWorktrees(repo);

    await assert.rejects(
        manager.start({ task: "c", agent: "plain", isolation: "worktree" }, parentCtx),
        /leave out isolation\./,
    );

    assert.equal(manager.branchRuns().length, 0);
    assert.deepEqual(listWorktrees(repo), before);
});

test("without a Git repository, a worktree start fails and creates nothing; it never falls back to shared", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();

    await assert.rejects(
        manager.start({ task: "work", isolation: "worktree" }, fx.ctx),
        /needs a Git repository/,
    );

    assert.equal(manager.branchRuns().length, 0);
    assert.deepEqual(listDir(join(fx.agentDir, "lune-subagents", "worktrees")), []);
    assert.deepEqual(
        listDir(join(fx.agentDir, "lune-subagents", "sessions", fx.parent.getSessionId())),
        [],
    );
    assert.ok(!fx.parent.getEntries().some((entry) => entry.type === "custom"));
});

test("a start that fails after the worktree exists removes the worktree, the run file and its Git record", async (t) => {
    const { fx, repo } = await repoFixture(t);
    const manager = fx.createManager();
    const parentCtx = Object.create(fx.ctx, { cwd: { value: repo } });

    await assert.rejects(
        manager.start({ task: "work", isolation: "worktree", tools: ["no_such_tool"] }, parentCtx),
        /Not available in a run: no_such_tool/,
    );

    const worktrees = join(fx.agentDir, "lune-subagents", "worktrees", fx.parent.getSessionId());
    const listed = git(repo, "worktree", "list", "--porcelain");

    assert.equal(manager.branchRuns().length, 0);
    assert.deepEqual(
        listed.split("\n").filter((line) => line.startsWith("worktree ")),
        [`worktree ${repo}`],
    );
    assert.deepEqual(listDir(worktrees), []);
    assert.deepEqual(
        listDir(join(fx.agentDir, "lune-subagents", "sessions", fx.parent.getSessionId())),
        [],
    );
    assert.ok(
        !fx.parent
            .getEntries()
            .some((entry) => entry.type === "custom" && entry.customType === RUN_ENTRY_TYPE),
    );
});

test("an interrupt while the session of a worktree run opens leaves no worktree or run file", async (t) => {
    const { fx, repo } = await repoFixture(t);
    const manager = fx.createManager();
    const parentCtx = Object.create(fx.ctx, { cwd: { value: repo } });
    const session = fx.parent.getSessionId();
    const worktrees = join(fx.agentDir, "lune-subagents", "worktrees", session);
    const controller = new AbortController();
    const before = listWorktrees(repo);

    fx.faux.setResponses([reportResponse("done", "never")]);

    await assert.rejects(
        manager.start({ task: "work", isolation: "worktree" }, parentCtx, {
            signal: controller.signal,
            // Only once the worktree exists; an earlier abort would stop Git instead.
            onProgress: () => {
                if (listDir(worktrees).length > 0) {
                    controller.abort();
                }
            },
        }),
        (error: Error) => error.cause === controller.signal.reason,
    );

    assert.equal(manager.branchRuns().length, 0);
    assert.deepEqual(fx.parent.getEntries(), []);
    assert.deepEqual(listWorktrees(repo), before);
    assert.deepEqual(listDir(worktrees), []);
    assert.deepEqual(listDir(join(fx.agentDir, "lune-subagents", "sessions", session)), []);
    assert.equal(fx.faux.state.callCount, 0);
});

test("a worktree and its changes stay after stop and shutdown, and a continued run uses the same checkout", async (t) => {
    const { fx, repo } = await repoFixture(t);
    const first = fx.createManager();
    const parentCtx = Object.create(fx.ctx, { cwd: { value: repo } });

    fx.faux.setResponses([reportResponse("done", "ok")]);
    const run = await first.start({ task: "work", isolation: "worktree" }, parentCtx);
    await waitForTurns(first, run, 1);

    const path = run.snapshot!.worktree!.path;

    writeFileSync(join(path, "result.txt"), "work product\n");
    await first.shutdown();

    assert.equal(readFileSync(join(path, "result.txt"), "utf8"), "work product\n");

    const second = fx.createManager();

    second.restore();

    const restored = second.branchRun(run.id);

    fx.faux.setResponses([reportResponse("done", "again")]);
    await second.send(restored, "continue", "main-agent");
    await waitForTurns(second, restored, 2);

    assert.equal(liveSessionOf(restored).session.sessionManager.getCwd(), path);
});

test("continuing a run whose worktree is missing fails explicitly and recreates nothing", async (t) => {
    const { fx, repo } = await repoFixture(t);
    const first = fx.createManager();
    const parentCtx = Object.create(fx.ctx, { cwd: { value: repo } });

    fx.faux.setResponses([reportResponse("done", "ok")]);
    const run = await first.start({ task: "work", isolation: "worktree" }, parentCtx);
    await waitForTurns(first, run, 1);
    await first.shutdown();

    const path = run.snapshot!.worktree!.path;

    git(repo, "worktree", "remove", "--force", path);

    const second = fx.createManager();

    second.restore();

    await assert.rejects(
        second.send(second.branchRun(run.id), "continue", "main-agent"),
        /worktree is missing/,
    );
    assert.ok(!existsSync(path));
    assert.equal(second.branchRun(run.id).isLive, false);
});

// Changes, notices and removal

type RepoFixture = Awaited<ReturnType<typeof repoFixture>>;

async function worktreeRun(fx: RepoFixture["fx"], repo: string, manager: RunManager) {
    const ctx = Object.create(fx.ctx, { cwd: { value: repo } });

    fx.faux.setResponses([reportResponse("done", "ok")]);

    const run = await manager.start({ task: "work", isolation: "worktree" }, ctx);

    await waitForTurns(manager, run, 1);

    return run;
}

const changes: Record<string, (path: string) => void> = {
    "a commit": (path) => {
        writeFileSync(join(path, "a.txt"), "changed\n");
        git(path, "commit", "--quiet", "-am", "work");
    },
    "a commit that changes no file": (path) => {
        git(path, "commit", "--quiet", "--allow-empty", "-m", "note");
    },
    "another commit with the same files checked out": (path) => {
        git(path, "checkout", "--quiet", "--detach", "HEAD^");
    },
    "a changed file": (path) => writeFileSync(join(path, "a.txt"), "changed\n"),
    "an untracked file": (path) => writeFileSync(join(path, "new.txt"), "new\n"),
    "an ignored file": (path) => {
        mkdirSync(join(path, "out"), { recursive: true });
        writeFileSync(join(path, "out", "result.md"), "result\n");
    },
};

async function ignoringRepo(t: Parameters<typeof createFixture>[0]) {
    const fx = await createFixture(t);
    const repo = join(fx.root, "repo");
    createRepo(repo, { "a.txt": "one\ntwo\n", ".gitignore": "out/\n" });
    // A second commit with the same files, so a run can check out another commit that differs in none.
    git(repo, "commit", "--quiet", "--allow-empty", "-m", "second");

    return { fx, repo, head: git(repo, "rev-parse", "HEAD") };
}

async function archive(manager: RunManager, ids: string[]): Promise<string> {
    const tool = createSubagentTools({
        manager,
        definitions: [],
        models: [],
        autoOnly: false,
        catalog: { tools: [], errors: [] },
    }).find((candidate) => candidate.name === "subagent_archive")!;
    const result = await tool.execute(
        "call",
        { runIds: ids },
        undefined,
        undefined,
        {} as ExtensionToolContext,
    );

    return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

test("the changes of a worktree are counted and described", async (t) => {
    const { fx, repo } = await ignoringRepo(t);
    const manager = fx.createManager();
    const worktree = (await worktreeRun(fx, repo, manager)).snapshot!.worktree!;

    const clean = await readWorktreeChanges(worktree);

    assert.equal(describeWorktreeChanges(clean), "none");
    assert.equal(isWorktreeUnchanged(clean), true);

    writeFileSync(join(worktree.path, "a.txt"), "one\n2\n3\n");
    git(worktree.path, "commit", "--quiet", "-am", "work");
    changes["an untracked file"]!(worktree.path);
    changes["an ignored file"]!(worktree.path);

    const actual = await readWorktreeChanges(worktree);

    assert.deepEqual(actual, {
        atBase: false,
        commits: 1,
        files: 1,
        insertions: 2,
        deletions: 1,
        untracked: 1,
        ignored: 1,
    });
    assert.equal(isWorktreeUnchanged(actual), false);
    assert.notEqual(describeWorktreeChanges(actual), "none");
});

test("the notice of a worktree run gives its path, base commit and changes", async (t) => {
    const { fx, repo, head } = await ignoringRepo(t);
    const manager = fx.createManager();
    const ctx = Object.create(fx.ctx, { cwd: { value: repo } });

    fx.faux.setResponses([
        fauxAssistantMessage(fauxToolCall("write", { path: "new.txt", content: "x" }), {
            stopReason: "toolUse",
        }),
        reportResponse("done", "ok"),
    ]);

    const run = await manager.start({ task: "work", isolation: "worktree" }, ctx);

    await waitForTurns(manager, run, 1);
    assert.equal(manager.reportPending(run), true, "Git is still reading the changes");

    const [sent] = await fx.pi.waitForMessages(1);
    const content = String(sent!.message.content);
    const worktree = run.snapshot!.worktree!;
    const summary = describeWorktreeChanges(await readWorktreeChanges(worktree));

    assert.notEqual(summary, "none");
    assert.ok(content.includes(worktree.path));
    assert.ok(content.includes(head.slice(0, 12)));
    assert.ok(content.includes(summary));
});

test("a notice is still sent when Git cannot read the worktree, and it says why", async (t) => {
    const { fx, repo } = await ignoringRepo(t);
    const manager = fx.createManager();
    const ctx = Object.create(fx.ctx, { cwd: { value: repo } });
    const { run, gate } = await startGated(
        { ...fx, ctx },
        manager,
        { task: "work", isolation: "worktree" },
        reportResponse("done", "ok"),
    );

    // Without its .git file the folder is no checkout any more.
    rmSync(join(run.snapshot!.worktree!.path, ".git"));
    gate.open();
    await waitForTurns(manager, run, 1);

    const [sent] = await fx.pi.waitForMessages(1);
    const details = sent!.message.details as RunNotificationDetails;

    assert.match(String(sent!.message.content), /not a git repository/i);
    assert.equal(details.runs[0]!.runId, run.id);
    assert.match(details.runs[0]!.worktreeChanges!, /not a git repository/i);
});

test("a run's notices keep turn order when an earlier Git read is slower", async (t) => {
    const { fx, repo } = await ignoringRepo(t);
    const manager = fx.createManager();
    const run = await worktreeRun(fx, repo, manager);

    await fx.pi.waitForMessages(1);

    // A `git` in front of the real one: a changes read begun while `hold` exists waits for `release`.
    const bin = join(fx.root, "bin");
    const hold = join(fx.root, "hold");
    const release = join(fx.root, "release");
    const log = join(fx.root, "git.log");
    const real = execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const path = process.env["PATH"];

    mkdirSync(bin);
    writeFileSync(
        join(bin, "git"),
        `#!/bin/sh
case "$*" in *--no-optional-locks*) ;; *) exec '${real}' "$@" ;; esac
if [ -f '${hold}' ]; then
    echo held >> '${log}'
    while [ ! -f '${release}' ]; do sleep 0.02; done
fi
'${real}' "$@"
status=$?
echo done >> '${log}'
exit $status
`,
        { mode: 0o755 },
    );
    writeFileSync(hold, "");
    writeFileSync(log, "");
    process.env["PATH"] = `${bin}:${path}`;

    const logged = (word: string) =>
        readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line === word).length;

    try {
        fx.faux.setResponses([reportResponse("done", "second")]);
        await manager.send(run, "two", "main-agent");
        await waitForTurns(manager, run, 2);

        const second = run.lastTurn!.endedAt;

        // Turn two's four Git calls now wait; turn three's run at once.
        await until(() => logged("held") === 4, "turn two's Git calls");
        assert.equal(manager.reportPending(run), true, "pending while Git is read");
        rmSync(hold);
        fx.faux.setResponses([reportResponse("done", "third")]);
        await manager.send(run, "three", "main-agent");
        await waitForTurns(manager, run, 3);

        const third = run.lastTurn!.endedAt;

        await until(() => logged("done") >= 4, "turn three's Git calls");
        // Room for a notice that wrongly overtakes to be handed over before turn two's.
        await new Promise((resolve) => setTimeout(resolve, 100));
        writeFileSync(release, "");

        await until(() => fx.pi.sent.flatMap(noticeTurns).length === 3, "the notices of all turns");

        assert.deepEqual(fx.pi.sent.flatMap(noticeTurns).slice(1), [second, third]);
    } finally {
        writeFileSync(release, "");
        process.env["PATH"] = path;
    }
});

const noticeTurns = (sent: { message: { details?: unknown } }): string[] =>
    (sent.message.details as { runs: Array<{ endedAt: string }> }).runs.map((run) => run.endedAt);

test("subagent_archive removes an identical worktree and says which changed ones it keeps", async (t) => {
    const { fx, repo } = await ignoringRepo(t);
    const manager = fx.createManager();
    const clean = await worktreeRun(fx, repo, manager);
    const changed: Array<{ kind: string; run: Run }> = [];

    for (const [kind, change] of Object.entries(changes)) {
        const run = await worktreeRun(fx, repo, manager);

        change(run.snapshot!.worktree!.path);
        changed.push({ kind, run });
    }

    const text = await archive(manager, [clean.id, ...changed.map(({ run }) => run.id)]);

    assert.ok(!existsSync(clean.snapshot!.worktree!.path));
    assert.equal(clean.worktreeRemoved, true);
    assert.ok(!text.includes(clean.snapshot!.worktree!.path));
    assert.ok(!listWorktrees(repo).includes(clean.snapshot!.worktree!.path));

    for (const { kind, run } of changed) {
        const worktree = run.snapshot!.worktree!;

        assert.ok(existsSync(worktree.path), `the worktree with ${kind} was removed`);
        assert.equal(run.worktreeRemoved, false, kind);
        assert.ok(text.includes(worktree.path), kind);
        assert.ok(
            text.includes(describeWorktreeChanges(await readWorktreeChanges(worktree))),
            kind,
        );
    }
});

test("archiving a read-only inherited run leaves the shared worktree alone", async (t) => {
    const { fx, repo } = await ignoringRepo(t);
    const first = fx.createManager();
    const original = await worktreeRun(fx, repo, first);

    await first.shutdown();

    const forked = SessionManager.create(fx.cwd, join(fx.root, "forked"));

    for (const entry of fx.parent.getEntries()) {
        if (entry.type === "custom" && entry.customType === RUN_ENTRY_TYPE) {
            forked.appendCustomEntry(entry.customType, entry.data);
        }
    }

    const second = fx.createManager(
        [],
        Object.create(fx.ctx, { sessionManager: { value: forked } }),
    );

    second.restore();

    const inherited = second.branchRun(original.id);

    assert.equal(inherited.readOnly, true);
    second.archive([inherited], "user");
    assert.deepEqual(await second.releaseWorktrees([inherited]), []);
    assert.ok(existsSync(original.snapshot!.worktree!.path));
});

test("after a restart a message recreates a removed worktree at its base commit", async (t) => {
    const { fx, repo, head } = await ignoringRepo(t);
    const first = fx.createManager();
    const run = await worktreeRun(fx, repo, first);
    const path = run.snapshot!.worktree!.path;

    await archive(first, [run.id]);
    await first.shutdown();
    git(repo, "commit", "--quiet", "--allow-empty", "-m", "later");
    assert.ok(!existsSync(path));

    const second = fx.createManager();

    second.restore();

    const restored = second.branchRun(run.id);

    assert.equal(restored.worktreeRemoved, true);

    fx.faux.setResponses([reportResponse("done", "back")]);
    await second.send(restored, "more", "main-agent");
    await waitForTurns(second, restored, 2);

    assert.equal(git(path, "rev-parse", "HEAD"), head);
    assert.equal(git(path, "status", "--porcelain"), "");
    assert.equal(restored.worktreeRemoved, false);

    // Once recreated, a worktree that goes missing any other way is not recreated again.
    await second.shutdown();
    git(repo, "worktree", "remove", "--force", path);

    const third = fx.createManager();

    third.restore();
    await assert.rejects(
        third.send(third.branchRun(run.id), "again", "main-agent"),
        /worktree is missing/,
    );
    assert.ok(!existsSync(path));
});

test("a worktree stays while the run works in it", async (t) => {
    const { fx, repo } = await ignoringRepo(t);
    const manager = fx.createManager();
    const run = await worktreeRun(fx, repo, manager);
    const gate = createGate();

    fx.faux.setResponses([gatedResponse(gate)]);

    // The message is still on its way when the removal is asked for.
    const sending = manager.send(run, "again", "main-agent");
    const [released] = await manager.releaseWorktrees([run]);

    await sending;
    gate.open();
    await waitForTurns(manager, run, 2);

    assert.equal(released?.release.removed, false);
    assert.ok(existsSync(run.snapshot!.worktree!.path));
});

test("a worktree stays while an extension of the run may still use it", async (t) => {
    const { fx, repo } = await ignoringRepo(t);
    const file = join(fx.root, "ext.js");

    writeFileSync(
        file,
        `export default function (pi) {
    pi.on("session_shutdown", () => {});
    pi.registerTool({
        name: "ext_tool",
        label: "ext_tool",
        description: "A tool.",
        parameters: { type: "object", properties: {} },
        async execute() { return { content: [{ type: "text", text: "x" }], details: {} }; },
    });
}
`,
    );

    const manager = fx.createManagerWith({
        extensionTools: () => [{ name: "ext_tool", description: "A tool.", path: file }],
    });
    const ctx = Object.create(fx.ctx, { cwd: { value: repo } });

    fx.faux.setResponses([reportResponse("done", "ok")]);

    const run = await manager.start(
        { task: "work", isolation: "worktree", tools: ["ext_tool"] },
        ctx,
    );

    await waitForTurns(manager, run, 1);

    const [released] = await manager.releaseWorktrees([run]);

    assert.equal(released?.release.removed, false);
    assert.ok(existsSync(run.snapshot!.worktree!.path));
    assert.equal(run.isLive, true);
});
