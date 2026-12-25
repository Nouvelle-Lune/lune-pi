/**
 * Contract of the foreground-run registry: a run stays tied to its call until the user moves it
 * into a background shell, which keeps the same process, id, start time and printed output.
 * A fake backend decides when each process prints and ends; the hint delay runs on mock timers.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import { ForegroundRuns, MovedToBackground } from "../../src/shell/foreground-runs.ts";
import { ShellManager } from "../../src/shell/shell-manager.ts";
import {
    createFakeBashOperations,
    flushPromises,
    type FakeBashOperations,
} from "../helpers/fake-bash-operations.ts";
import { readJobScreen } from "../harness.ts";

const HINT_DELAY_MS = 1_000;

interface Fixture {
    manager: ShellManager;
    backend: FakeBashOperations;
    runs: ForegroundRuns;
    listener: { calls: number };
}

function createFixture(): Fixture {
    const manager = new ShellManager();
    const backend = createFakeBashOperations();
    const runs = new ForegroundRuns({
        manager,
        moveKey: "ctrl+b",
        hintDelayMs: HINT_DELAY_MS,
        operations: backend,
    });
    const listener = { calls: 0 };
    runs.subscribe(() => {
        listener.calls++;
    });
    const fixture = { manager, backend, runs, listener };
    fixtures.push(fixture);
    return fixture;
}

/** Begin a run and start its process, the way the built-in tool does. */
function startRun(
    fixture: Fixture,
    id: string,
    options: { signal?: AbortSignal; onData?: (data: Buffer) => void } = {},
) {
    const handle = fixture.runs.begin({
        id,
        command: `cmd-${id}`,
        cwd: "/work",
        signal: options.signal,
    });
    const settled: { value?: { exitCode: number | null }; error?: unknown } = {};
    const done = handle.operations
        .exec(`cmd-${id}`, "/work", { onData: options.onData ?? (() => {}) })
        .then(
            (value) => void (settled.value = value),
            (error: unknown) => void (settled.error = error),
        );
    const exec = fixture.backend.execs.at(-1)!;
    return { handle, exec, settled, done };
}

/** Mock only `setTimeout` for a describe block: the terminal emulator needs the real one. */
function useMockHintTimers(): void {
    beforeEach(() => {
        mock.timers.enable({ apis: ["setTimeout"] });
    });
    afterEach(() => {
        mock.timers.reset();
    });
}

const fixtures: Fixture[] = [];

describe("ForegroundRuns", () => {
    // Drop pending hint timers so a test that leaves a run registered cannot hold the process.
    afterEach(() => {
        for (const fixture of fixtures.splice(0)) fixture.runs.clear();
    });

    describe("while a run stays in the foreground", () => {
        it("forwards output to the caller and resolves with the backend result", async () => {
            const fixture = createFixture();
            const received: string[] = [];
            const run = startRun(fixture, "a", { onData: (d) => received.push(d.toString()) });

            run.exec.print("hello\n");
            run.exec.exit(3);
            await run.done;

            assert.deepEqual(received, ["hello\n"]);
            assert.deepEqual(run.settled.value, { exitCode: 3 });
            assert.equal(fixture.runs.list().length, 0);
        });

        it("rejects with the backend error and unregisters the run", async () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");
            const failure = new Error("spawn failed");

            run.exec.fail(failure);
            await run.done;

            assert.equal(run.settled.error, failure);
            assert.equal(fixture.runs.list().length, 0);
        });

        it("end() releases a run that is still registered", () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");

            run.handle.end();

            assert.equal(fixture.runs.list().length, 0);
        });
    });

    describe("hint delay and listener notifications", () => {
        useMockHintTimers();

        it("lists the run oldest first and marks it long only after the hint delay", () => {
            const fixture = createFixture();
            startRun(fixture, "a");
            startRun(fixture, "b");

            const before = fixture.runs.list();
            assert.deepEqual(
                before.map((run) => [run.id, run.longRunning]),
                [
                    ["a", false],
                    ["b", false],
                ],
            );
            assert.deepEqual(fixture.runs.listLong(), []);

            mock.timers.tick(HINT_DELAY_MS);

            assert.deepEqual(
                fixture.runs.listLong().map((run) => run.id),
                ["a", "b"],
            );
        });

        it("does not notify when a short run ends before the hint delay", async () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");

            run.exec.exit(0);
            await run.done;
            mock.timers.tick(HINT_DELAY_MS * 2);

            assert.equal(fixture.listener.calls, 0);
        });

        it("notifies when a run becomes long-running and when that run ends", async () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");

            mock.timers.tick(HINT_DELAY_MS);
            assert.equal(fixture.listener.calls, 1);

            run.exec.exit(0);
            await run.done;
            assert.equal(fixture.listener.calls, 2);
        });

        it("notifies on a move, and stops notifying after unsubscribe", () => {
            const fixture = createFixture();
            let calls = 0;
            const unsubscribe = fixture.runs.subscribe(() => {
                calls++;
            });
            startRun(fixture, "a");

            assert.equal(fixture.runs.move("a"), true);
            assert.equal(calls, 1);

            unsubscribe();
            startRun(fixture, "b");
            fixture.runs.move("b");
            assert.equal(calls, 1);
        });
    });

    describe("move", () => {
        it("returns false for an unknown id", () => {
            const fixture = createFixture();

            assert.equal(fixture.runs.move("missing"), false);
        });

        it("returns false before the backend execution started", () => {
            const fixture = createFixture();
            fixture.runs.begin({ id: "a", command: "x", cwd: "/work" });

            assert.equal(fixture.runs.move("a"), false);
            assert.equal(fixture.runs.list().length, 1);
        });

        it("returns false when the manager already has a job with that id", () => {
            const fixture = createFixture();
            fixture.manager.startJob({
                id: "a",
                command: "other",
                cwd: "/work",
                controller: new AbortController(),
            });
            startRun(fixture, "a");

            assert.equal(fixture.runs.move("a"), false);
            assert.equal(fixture.runs.list().length, 1);
        });

        it("creates a job with the run's id, start time and printed output, and rejects the call", async () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");
            const startedAt = fixture.runs.list()[0]!.startedAt;
            run.exec.print("before move\n");

            const moved = fixture.runs.move("a");
            await run.done;

            assert.equal(moved, true);
            assert.ok(run.settled.error instanceof MovedToBackground);
            assert.equal((run.settled.error as MovedToBackground).jobId, "a");
            const job = fixture.manager.getJob("a");
            assert.ok(job);
            assert.equal(job.status, "running");
            assert.equal(job.command, "cmd-a");
            assert.equal(job.startedAt, startedAt);
            const screen = await readJobScreen(fixture.manager, "a");
            assert.ok(screen.join("\n").includes("before move"));
            assert.equal(fixture.runs.list().length, 0);
        });

        it("sends later output to the job instead of the caller", async () => {
            const fixture = createFixture();
            const received: string[] = [];
            const run = startRun(fixture, "a", { onData: (d) => received.push(d.toString()) });
            fixture.runs.move("a");
            await run.done;

            run.exec.print("after move\n");

            assert.deepEqual(received, []);
            const screen = await readJobScreen(fixture.manager, "a");
            assert.ok(screen.join("\n").includes("after move"));
        });

        it("joins a character split across the move into the job's output and screen", async () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");
            const bytes = Buffer.from("a你b\n");
            run.exec.write(bytes.subarray(0, 2));

            fixture.runs.move("a");
            await run.done;
            run.exec.write(bytes.subarray(2));

            assert.equal(fixture.manager.getJob("a")!.output.content, "a你b\n");
            const screen = await readJobScreen(fixture.manager, "a");
            assert.equal(screen[0]!.trimEnd(), "a你b");
        });

        it("ends output cut inside a character with one replacement, before the job settles", async () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");
            fixture.runs.move("a");
            await run.done;
            run.exec.write(Buffer.from("a你").subarray(0, 3));
            assert.equal(fixture.manager.getJob("a")!.output.content, "a");

            run.exec.exit(0);
            await flushPromises();

            const job = fixture.manager.getJob("a")!;
            assert.equal(job.status, "completed");
            assert.equal(job.output.content, "a\uFFFD");
        });

        it("does not move the same run twice", () => {
            const fixture = createFixture();
            startRun(fixture, "a");

            assert.equal(fixture.runs.move("a"), true);
            assert.equal(fixture.runs.move("a"), false);
        });

        for (const [label, finish, expected] of [
            ["exit code 0", (e: { exit(c: number): void }) => e.exit(0), "completed"],
            ["a non-zero exit code", (e: { exit(c: number): void }) => e.exit(2), "failed"],
        ] as const) {
            it(`settles the job as ${expected} on ${label}`, async () => {
                const fixture = createFixture();
                const run = startRun(fixture, "a");
                fixture.runs.move("a");
                await run.done;

                finish(run.exec);
                await flushPromises();

                assert.equal(fixture.manager.getJob("a")?.status, expected);
            });
        }

        it("settles the job as failed when the process errors without an abort", async () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");
            fixture.runs.move("a");
            await run.done;

            run.exec.fail(new Error("boom"));
            await flushPromises();

            assert.equal(fixture.manager.getJob("a")?.status, "failed");
        });

        it("settles the job as killed when the process rejects after the controller aborted", async () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");
            fixture.runs.move("a");
            await run.done;

            fixture.manager.settleJob("a", { type: "killed", error: "killed by test" });
            const aborted = run.exec.signal?.aborted;
            run.exec.fail(new Error("aborted"));
            await flushPromises();

            assert.equal(fixture.manager.getJob("a")?.status, "killed");
            assert.equal(aborted, true);
        });
    });

    describe("abort linking", () => {
        it("aborts the backend signal when the call's signal aborts before a move", () => {
            const fixture = createFixture();
            const call = new AbortController();
            const run = startRun(fixture, "a", { signal: call.signal });
            assert.notEqual(run.exec.signal, call.signal);
            assert.equal(run.exec.signal?.aborted, false);

            call.abort();

            assert.equal(run.exec.signal?.aborted, true);
        });

        it("starts aborted when the call's signal was already aborted", () => {
            const fixture = createFixture();
            const call = new AbortController();
            call.abort();

            const run = startRun(fixture, "a", { signal: call.signal });

            assert.equal(run.exec.signal?.aborted, true);
        });

        it("no longer aborts the process when the call's signal aborts after a move", () => {
            const fixture = createFixture();
            const call = new AbortController();
            const run = startRun(fixture, "a", { signal: call.signal });
            fixture.runs.move("a");

            call.abort();

            assert.equal(run.exec.signal?.aborted, false);
        });

        it("stops the process when the job is killed through the manager", () => {
            const fixture = createFixture();
            const run = startRun(fixture, "a");
            fixture.runs.move("a");

            fixture.manager.settleJob("a", { type: "killed", error: "killed by test" });

            assert.equal(run.exec.signal?.aborted, true);
        });
    });

    describe("moveAll", () => {
        it("moves every run that can move and counts them", () => {
            const fixture = createFixture();
            startRun(fixture, "a");
            startRun(fixture, "b");
            fixture.runs.begin({ id: "c", command: "x", cwd: "/work" }); // no process yet

            const moved = fixture.runs.moveAll();

            assert.equal(moved, 2);
            assert.ok(fixture.manager.getJob("a"));
            assert.ok(fixture.manager.getJob("b"));
            assert.equal(fixture.manager.getJob("c"), undefined);
        });

        it("returns 0 when nothing runs", () => {
            assert.equal(createFixture().runs.moveAll(), 0);
        });
    });

    describe("nested calls", () => {
        it("remembers and forgets nested marks", () => {
            const { runs } = createFixture();

            assert.equal(runs.isNested("n"), false);
            runs.markNested("n");
            assert.equal(runs.isNested("n"), true);
            runs.forgetNested("n");
            assert.equal(runs.isNested("n"), false);
        });
    });

    describe("clear", () => {
        useMockHintTimers();

        it("stops the hint timers and forgets nested marks", () => {
            const fixture = createFixture();
            startRun(fixture, "a");
            fixture.runs.markNested("n");

            fixture.runs.clear();
            mock.timers.tick(HINT_DELAY_MS * 2);

            assert.equal(fixture.runs.isNested("n"), false);
            assert.equal(fixture.listener.calls, 0);
            assert.deepEqual(fixture.runs.listLong(), []);
        });

        it("keeps runs tied to their calls", async () => {
            const fixture = createFixture();
            const call = new AbortController();
            const run = startRun(fixture, "a", { signal: call.signal });

            fixture.runs.clear();
            call.abort();
            run.exec.exit(0);
            await run.done;

            assert.equal(run.exec.signal?.aborted, true);
            assert.deepEqual(run.settled.value, { exitCode: 0 });
        });
    });
});
