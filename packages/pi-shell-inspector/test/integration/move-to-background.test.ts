/**
 * Moving a running foreground `bash` call to a background shell, end to end.
 *
 * Part one drives the registered tool against a fake execution backend, so the moment of the move
 * is controlled. Part two loads the extension on the fake pi host with real short commands and
 * drives the shortcut and the tool events the way pi does.
 */
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { after, afterEach, before, describe, it } from "node:test";

import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";

import { ForegroundRuns } from "../../src/shell/foreground-runs.ts";
import { ShellManager } from "../../src/shell/shell-manager.ts";
import { defaultShellInspectorSettings } from "../../src/settings.ts";
import { BashTool, isMovedToBackground } from "../../src/tools/bash-tool.ts";
import {
    createFakeContext,
    createTempWorkDir,
    openSession,
    registerExtension,
    removeTempWorkDir,
    requireResult,
    resultText,
    runBashCommand,
    waitFor,
    waitForJobSettled,
    type BashToolResult,
    type ExtensionSession,
} from "../harness.ts";
import {
    createFakeBashOperations,
    flushPromises,
    type FakeBashOperations,
} from "../helpers/fake-bash-operations.ts";

describe("moved foreground bash call (fake backend)", () => {
    let workDir: string;
    let manager: ShellManager;
    let backend: FakeBashOperations;
    let runs: ForegroundRuns;

    before(() => {
        workDir = createTempWorkDir("move-fake");
        initTheme();
    });
    after(() => removeTempWorkDir(workDir));

    function setup() {
        manager = new ShellManager();
        backend = createFakeBashOperations();
        runs = new ForegroundRuns({
            manager,
            moveKey: defaultShellInspectorSettings().moveToBackgroundKey,
            hintDelayMs: 60_000,
            operations: backend,
        });
        return BashTool(manager, runs);
    }

    afterEach(() => runs.clear());

    /** Start a call and wait until its process exists; the call itself stays pending. */
    async function startCall(
        tool: ReturnType<typeof BashTool>,
        toolCallId: string,
        signal?: AbortSignal,
    ) {
        const call = runBashCommand(tool, {
            command: "long task",
            toolCallId,
            signal,
            ctx: createFakeContext(workDir),
        });
        await waitFor("the backend to start", () => backend.execs.length > 0);
        return { call };
    }

    it("answers with a moved result that carries the job id, the printed output and structured content", async () => {
        const tool = setup();
        const { call } = await startCall(tool, "call-moved");
        backend.execs[0]!.print("progress 1\n");

        assert.equal(runs.move("call-moved"), true);
        const result = requireResult(await call);

        assert.ok(isMovedToBackground(result.details));
        assert.equal(result.details.shellJobId, "call-moved");
        assert.equal(result.details.background, true);
        assert.ok(result.details.output?.includes("progress 1"));
        assert.deepEqual(result.structuredContent, {
            background: true,
            shell_job_id: "call-moved",
            command: "long task",
        });
        assert.equal(manager.getJob("call-moved")?.status, "running");
    });

    it("omits the output detail when nothing was printed before the move", async () => {
        const tool = setup();
        const { call } = await startCall(tool, "call-quiet");

        runs.move("call-quiet");
        const result = requireResult(await call);

        assert.ok(isMovedToBackground(result.details));
        assert.equal(result.details.output, undefined);
    });

    it("cleans the moved receipt across chunks while the background job keeps the raw stream", async () => {
        const tool = setup();
        const { call } = await startCall(tool, "call-moved-clean");
        const exec = backend.execs[0]!;
        for (const chunk of [
            "done\r",
            "\n",
            "\x1b[31mprogress 0%\x1b[0m\r\x1b[3",
            "2mprogress 100%\x1b[0m\n",
            "\x1b]0;window ti",
            "tle\x07\x1b[1m日本語 🚀\x1b[0m\n",
        ]) {
            exec.print(chunk);
        }

        assert.equal(runs.move("call-moved-clean"), true);
        const result = requireResult(await call);
        const text = resultText(result);
        const expectedOutput = "done\r\nprogress 100%\n日本語 🚀\n";

        assert.ok(
            text.includes(expectedOutput),
            `the moved receipt must carry the cleaned log, got ${JSON.stringify(text)}`,
        );
        assert.ok(
            (result.details as { output?: string }).output?.includes("日本語 🚀") ?? false,
            "the moved output detail must carry the cleaned log",
        );
        assert.ok(
            !((result.details as { output?: string }).output ?? "").includes("\x1b"),
            "the moved output detail must not carry terminal sequences",
        );
        assert.deepEqual(result.structuredContent, {
            background: true,
            shell_job_id: "call-moved-clean",
            command: "long task",
        });

        const raw = manager.getJob("call-moved-clean")!.output.content;
        assert.equal(
            raw,
            "done\r\n\x1b[31mprogress 0%\x1b[0m\r\x1b[32mprogress 100%\x1b[0m\n\x1b]0;window title\x07\x1b[1m日本語 🚀\x1b[0m\n",
            "the background job must keep the raw stream verbatim",
        );
        assert.equal(
            manager.getJobOutput("call-moved-clean"),
            raw,
            "manager.getJobOutput must keep returning the raw log",
        );
    });

    it("keeps the head and tail of a large moved log and points at the complete readable file", async () => {
        const tool = setup();
        const { call } = await startCall(tool, "call-moved-large");
        const lines = Array.from(
            { length: 2500 },
            (_, index) => `M${String(index).padStart(4, "0")} ${"x".repeat(40)}`,
        );
        const full = `${lines.join("\n")}\n`;
        backend.execs[0]!.print(full);

        assert.equal(runs.move("call-moved-large"), true);
        const result = requireResult(await call);
        const job = manager.getJob("call-moved-large")!;
        const path = job.output.fullOutputPath;
        assert.ok(path, `guard: the large moved log must spill, got ${String(path)}`);
        try {
            const text = resultText(result);
            assert.ok(text.includes("M0000 "), "the moved receipt must keep the head of the log");
            assert.ok(text.includes("M2499 "), "the moved receipt must keep the tail of the log");
            assert.ok(text.includes(path), "the moved receipt must name the complete log path");
            assert.ok(
                text.length < full.length,
                `the moved receipt must stay bounded, reported ${text.length} vs full ${full.length}`,
            );
            assert.equal(
                readFileSync(path, "utf8"),
                full,
                "the spill file must hold the complete moved log",
            );
            assert.ok(
                manager
                    .getJobOutput("call-moved-large")
                    .startsWith(`[Output truncated. Full output: ${path}]\n`),
                "manager.getJobOutput must keep its raw spill banner",
            );
        } finally {
            rmSync(path, { force: true });
        }
    });

    it("settles the moved job from the process' exit and reports it as a background shell", async () => {
        const tool = setup();
        const { call } = await startCall(tool, "call-exit");
        runs.move("call-exit");
        await call;

        backend.execs[0]!.exit(0);
        await flushPromises();

        const job = manager.getJob("call-exit");
        assert.equal(job?.status, "completed");
    });

    it("returns the ordinary result and registers nothing when the command finishes first", async () => {
        const tool = setup();
        const { call } = await startCall(tool, "call-fast");

        backend.execs[0]!.print("done\n");
        backend.execs[0]!.exit(0);
        const result = requireResult(await call);

        assert.equal(isMovedToBackground(result.details), false);
        assert.equal(manager.getJob("call-fast"), undefined);
        assert.equal(runs.list().length, 0);
    });

    it("lets the call's own abort stop the process before a move, but not after it", async () => {
        const tool = setup();
        const before = new AbortController();
        await startCall(tool, "call-abort-before", before.signal);
        const first = backend.execs[0]!;

        before.abort();
        assert.equal(first.signal?.aborted, true);
        first.exit(null);

        const after = new AbortController();
        const { call } = await startCall(tool, "call-abort-after", after.signal);
        const second = backend.execs[1]!;
        runs.move("call-abort-after");
        await call;
        after.abort();

        assert.equal(second.signal?.aborted, false);
    });

    it("runs a nested call as is: it is not registered and cannot be moved", async () => {
        const tool = setup();
        runs.markNested("call-nested");
        const call = runBashCommand(tool, {
            command: "printf nested",
            toolCallId: "call-nested",
            ctx: createFakeContext(workDir),
        });
        const result = requireResult(await call);

        assert.equal(backend.execs.length, 0, "the injected backend must not be used");
        assert.equal(runs.list().length, 0);
        assert.equal(isMovedToBackground(result.details), false);
        assert.ok(result.content.length > 0);
    });

    it("renders the output it streamed plus a note for a moved result", async () => {
        const tool = setup();
        const { call } = await startCall(tool, "call-render");
        backend.execs[0]!.print("rendered-marker\n");
        runs.move("call-render");
        const result = requireResult(await call);

        const theme = { fg: (_color: string, text: string) => text } as unknown as Theme;
        const context = {
            args: { command: "long task" },
            toolCallId: "call-render",
            invalidate: () => {},
            lastComponent: undefined,
            state: {},
            cwd: workDir,
            executionStarted: true,
            argsComplete: true,
            isPartial: false,
            expanded: true,
            showImages: false,
            isError: false,
            outputPad: 1,
            durationMs: 10,
            keyText: () => "",
            keyHint: () => "",
        } as never;
        const options = { expanded: true, isPartial: false };
        const draw = (value: unknown) =>
            tool.renderResult!(value as never, options, theme, context)
                .render(120)
                .join("\n")
                .replace(/\x1b\[[0-9;]*m/g, "");

        const moved = draw(result);
        const plainRow = draw({
            content: [{ type: "text", text: "rendered-marker" }],
            details: undefined,
        });

        assert.ok(moved.includes("rendered-marker"));
        assert.ok(
            moved.split("\n").length > plainRow.split("\n").length,
            "the moved row adds a note line below the output",
        );
    });
});

describe("move to background through the extension", () => {
    let workDir: string;
    let session: ExtensionSession;
    const abortOnTeardown: AbortController[] = [];

    before(() => {
        workDir = createTempWorkDir("move-ext");
        initTheme();
    });
    after(() => removeTempWorkDir(workDir));

    async function open() {
        session = await openSession(workDir);
    }
    afterEach(async () => {
        for (const controller of abortOnTeardown.splice(0)) controller.abort();
        await session?.host.emit("session_shutdown", session.ctx);
    });

    function shortcutHandler() {
        const shortcut = session.host.registeredShortcuts[0];
        assert.ok(shortcut, "expected a registered shortcut");
        return shortcut;
    }

    /** Start a real command that prints a marker and then idles; resolves once it printed. */
    async function startIdleCommand(toolCallId: string) {
        const controller = new AbortController();
        abortOnTeardown.push(controller);
        const updates: BashToolResult[] = [];
        const call = runBashCommand(session.tool, {
            command: "printf started; sleep 30",
            toolCallId,
            signal: controller.signal,
            ctx: session.ctx,
            onUpdate: (update) => updates.push(update),
        });
        await waitFor("the command to print", () => updates.length > 0);
        return { call, controller };
    }

    it("registers the move shortcut under the configured key", async () => {
        await open();
        const expected = defaultShellInspectorSettings().moveToBackgroundKey;

        const keys = session.host.registeredShortcuts.map((shortcut) => shortcut.key);

        assert.deepEqual(keys, [expected]);
    });

    it("registers the shortcut under a custom configured key", () => {
        const settings = {
            ...defaultShellInspectorSettings(),
            moveToBackgroundKey: "ctrl+shift+m",
        };

        const host = registerExtension(workDir, undefined, { settings });

        assert.deepEqual(
            host.registeredShortcuts.map((shortcut) => shortcut.key),
            ["ctrl+shift+m"],
        );
    });

    it("moves the running foreground call when the shortcut fires", async () => {
        await open();
        const { call } = await startIdleCommand("call-shortcut");

        await shortcutHandler().handler(session.ctx);
        const result = requireResult(await call);

        assert.ok(isMovedToBackground(result.details));
        assert.equal(result.details.shellJobId, "call-shortcut");
        assert.equal(session.manager.getJob("call-shortcut")?.status, "running");
        assert.equal(session.ui.notifyCalls.length, 0);

        // Killing the job stops the real process.
        session.manager.settleJob("call-shortcut", { type: "killed", error: "killed by test" });
        const settled = await waitForJobSettled(session.manager, "call-shortcut");
        assert.equal(settled.status, "killed");
    });

    it("notifies at info level when the shortcut fires with nothing to move", async () => {
        await open();

        await shortcutHandler().handler(session.ctx);

        assert.equal(session.ui.notifyCalls.length, 1);
        assert.equal(session.ui.notifyCalls[0]!.type, "info");
    });

    it("does not move a call that a parent tool made, until its end event forgets the mark", async () => {
        await open();
        await session.host.emit("tool_execution_start", session.ctx, {
            toolCallId: "call-nested",
            toolName: "bash",
            parentToolCallId: "parent-codemode",
        });
        const nested = await startIdleCommand("call-nested");

        await shortcutHandler().handler(session.ctx);

        assert.equal(session.ui.notifyCalls.length, 1, "nothing was movable");
        assert.equal(session.manager.getJob("call-nested"), undefined);
        nested.controller.abort();
        await nested.call;

        await session.host.emit("tool_execution_end", session.ctx, { toolCallId: "call-nested" });
        const again = await startIdleCommand("call-nested");
        await shortcutHandler().handler(session.ctx);
        const result = requireResult(await again.call);

        assert.ok(isMovedToBackground(result.details));
        session.manager.settleJob("call-nested", { type: "killed", error: "killed by test" });
    });

    it("does not mark a top-level bash call or another tool's nested call", async () => {
        await open();
        await session.host.emit("tool_execution_start", session.ctx, {
            toolCallId: "call-top",
            toolName: "bash",
        });
        await session.host.emit("tool_execution_start", session.ctx, {
            toolCallId: "call-other",
            toolName: "read",
            parentToolCallId: "parent",
        });

        const top = await startIdleCommand("call-top");
        await shortcutHandler().handler(session.ctx);
        const result = requireResult(await top.call);

        assert.ok(isMovedToBackground(result.details));
        session.manager.settleJob("call-top", { type: "killed", error: "killed by test" });
    });
});
