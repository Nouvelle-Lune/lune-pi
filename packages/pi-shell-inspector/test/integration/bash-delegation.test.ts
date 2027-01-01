/**
 * Foreground delegation contract of the registered `bash` tool.
 *
 * Without `mode: "background"` (and with the explicit `mode: "foreground"`) the wrapper is a pure
 * observer: it hands every call through to pi's built-in bash implementation unchanged and records
 * nothing. These tests drive real commands through the registered tool and assert what the caller
 * receives - the result object, the streamed `onUpdate` snapshots and the thrown errors - plus the
 * working directory the command really runs in and the absence of any shell job or dock reaction.
 * Background execution is covered by `test/integration/background-bash.test.ts`, the session
 * lifecycle around both paths by `test/integration/extension-lifecycle.test.ts`.
 */
import assert from "node:assert/strict";
import { readFileSync, realpathSync, rmSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import {
    createBuiltInBash,
    createFakeContext,
    createTempWorkDir,
    openSession,
    removeTempWorkDir,
    requireError,
    requireResult,
    resultText,
    runBashCommand,
    type BashToolResult,
    type ExtensionSession,
} from "../harness.ts";

/**
 * Delegated and reference calls are separate executions, so their measured wall time is volatile.
 * Validate that field on each side instead of requiring cross-call equality, and compare the rest
 * of the result exactly.
 */
function comparableResult(result: BashToolResult, label: string) {
    const structuredContent = result.structuredContent;

    assert.ok(
        structuredContent !== null &&
            typeof structuredContent === "object" &&
            !Array.isArray(structuredContent),
        `${label} must carry structured content`,
    );

    const { wall_time_seconds: wallTimeSeconds, ...stableStructuredContent } =
        structuredContent as Record<string, unknown>;

    assert.ok(
        typeof wallTimeSeconds === "number" &&
            Number.isFinite(wallTimeSeconds) &&
            wallTimeSeconds >= 0,
        `${label} wall_time_seconds must be a finite non-negative number, got ${String(wallTimeSeconds)}`,
    );

    return { ...result, structuredContent: stableStructuredContent };
}

describe("pi-shell-inspector bash delegation", () => {
    let workDir: string;
    let session: ExtensionSession;

    before(async () => {
        workDir = createTempWorkDir("delegation");
        session = await openSession(workDir);
    });

    after(async () => {
        await session.host.emit("session_shutdown", session.ctx);
        removeTempWorkDir(workDir);
    });

    it("returns the built-in result unchanged except for the separately measured wall time", async () => {
        // Contract: with the mode omitted the call is delegated unchanged, so the result object
        // (content blocks and details) equals the result of the same command run through
        // createBashTool(cwd) directly. Wall time is measured separately per execution.
        const command = "printf 'alpha\\nbeta\\n'";
        const delegated = await runBashCommand(session.tool, {
            command,
            ctx: session.ctx,
            toolCallId: "call-passthrough",
        });
        const reference = await runBashCommand(createBuiltInBash(workDir), { command, ctx: null });

        assert.equal(
            reference.failed,
            false,
            `the reference call must succeed: ${reference.error?.message ?? ""}`,
        );
        const expected = comparableResult(requireResult(reference), "reference");
        const actual = comparableResult(requireResult(delegated), "delegated");
        assert.deepEqual(
            actual,
            expected,
            "the delegated result must equal a direct built-in call apart from elapsed wall time",
        );
        assert.equal(
            resultText(requireResult(delegated)),
            "alpha\nbeta\n",
            "the result body must be the command's output",
        );
        assert.equal(
            requireResult(delegated).details,
            undefined,
            "an untruncated result carries no details",
        );
    });

    for (const [ms, expected] of [
        [29_900, "sample"],
        [30_000, "sample\n\n[Elapsed: 30 seconds]"],
    ] as const) {
        it(`at ${ms} ms the foreground time belongs only in the model request if long enough`, async (t) => {
            let now = 0;
            t.mock.method(performance, "now", () => now);
            const result = requireResult(
                await runBashCommand(session.tool, {
                    command: "printf sample",
                    ctx: session.ctx,
                    onUpdate: (update) => {
                        if (resultText(update) === "sample") now = ms;
                    },
                }),
            );
            assert.equal(resultText(result), "sample");
            assert.deepEqual(result.structuredContent, {
                output: "sample",
                exit_code: 0,
                truncated: false,
                wall_time_seconds: ms / 1000,
            });
            const message = structuredClone({ role: "toolResult", toolName: "bash", ...result });
            await session.host.emit("context", session.ctx, { messages: [message] });
            assert.equal(resultText(message), expected);
        });
    }

    it("delegates unchanged when the caller spells out the foreground mode", async () => {
        // Contract: "foreground" is the same path as the omitted mode, and the extra param never
        // reaches the built-in command (the built-in tool reads only command and timeout).
        const command = "printf 'explicit\\n'";
        const explicit = await runBashCommand(session.tool, {
            command,
            mode: "foreground",
            ctx: session.ctx,
            toolCallId: "call-explicit-foreground",
        });
        const reference = await runBashCommand(createBuiltInBash(workDir), { command, ctx: null });

        const expected = comparableResult(requireResult(reference), "reference");
        const actual = comparableResult(requireResult(explicit), "explicit foreground");
        assert.deepEqual(
            actual,
            expected,
            "the explicit foreground mode must behave like the omitted one apart from elapsed wall time",
        );
        assert.equal(
            resultText(requireResult(explicit)),
            "explicit\n",
            "the result body must stay the built-in output",
        );
    });

    it("runs the command in ctx.cwd", async () => {
        // Contract: every foreground call creates the built-in tool for ctx.cwd, so execution
        // follows the directory pi reports for the call even though the definition was loaded
        // elsewhere.
        const otherDir = createTempWorkDir("delegation-other");
        try {
            const inContext = await runBashCommand(session.tool, {
                command: "pwd -P",
                ctx: createFakeContext(otherDir),
                toolCallId: "call-cwd-context",
            });
            assert.equal(
                resultText(requireResult(inContext)).trim(),
                realpathSync(otherDir),
                "the command must run in ctx.cwd",
            );

            const inWorkDir = await runBashCommand(session.tool, {
                command: "pwd -P",
                ctx: session.ctx,
                toolCallId: "call-cwd-session",
            });
            assert.equal(
                resultText(requireResult(inWorkDir)).trim(),
                realpathSync(workDir),
                "the session context cwd must win over the load-time directory",
            );
        } finally {
            removeTempWorkDir(otherDir);
        }
    });

    it("applies params.timeout so a command that outlives it fails with the fact and recovery guidance", async () => {
        // Contract: params.timeout is forwarded to the built-in tool, which kills the command and
        // reports "Command timed out after N seconds" instead of waiting for it. The timeout fact
        // stays at the start and recovery guidance says to retry with a timeout in seconds.
        const run = await runBashCommand(session.tool, {
            command: "sleep 5",
            timeout: 1,
            ctx: session.ctx,
            toolCallId: "call-timeout",
        });
        const error = requireError(run);
        const fact = "Command timed out after 1 seconds";

        assert.ok(
            error.message.startsWith(fact),
            `the timeout fact must stay at the start, got ${JSON.stringify(error.message)}`,
        );
        const recovery = error.message.slice(fact.length).trim();
        assert.ok(recovery.length > 0, "a timeout error must attach recovery guidance");
        assert.match(
            recovery,
            /retry|rerun|re-run/i,
            `recovery must mention retrying: ${recovery}`,
        );
        assert.match(
            recovery,
            /timeout/i,
            `recovery must mention the timeout setting: ${recovery}`,
        );
        assert.match(recovery, /seconds?/i, `recovery must mention seconds: ${recovery}`);
        assert.ok(
            run.durationMs < 4000,
            `the timeout must cut the 5s sleep short, took ${run.durationMs}ms`,
        );
    });

    it("returns a spilled timeout as an error result with fullOutputPath details", async () => {
        const lineCount = 1200;
        const command = `node -e 'for (let i = 0; i < ${lineCount}; i++) console.log("timeout line " + String(i).padStart(4, "0") + " " + "y".repeat(80)); setTimeout(() => {}, 5000)'`;
        const run = await runBashCommand(session.tool, {
            command,
            timeout: 1,
            ctx: session.ctx,
            toolCallId: "call-timeout-spilled",
        });
        const result = requireResult(run);
        const text = resultText(result);
        const path = result.details?.fullOutputPath;
        assert.ok(
            path,
            `expected details.fullOutputPath on a spilled timeout, got ${JSON.stringify(result.details)}`,
        );

        try {
            assert.equal(
                result.isError,
                true,
                "a spilled timeout must be returned as an error result",
            );
            const firstLine = `timeout line 0000 ${"y".repeat(80)}`;
            const lastLine = `timeout line ${String(lineCount - 1).padStart(4, "0")} ${"y".repeat(80)}`;
            assert.ok(text.includes(firstLine), "the error text must keep the head of the log");
            assert.ok(text.includes(lastLine), "the error text must keep the tail of the log");
            assert.ok(text.includes(path), "the error text must name the complete log path");
            assert.ok(
                text.includes("Command timed out after 1 seconds"),
                "the timeout fact must be kept",
            );
            assert.match(
                text,
                /retry|rerun|re-run/i,
                "the text must carry timeout recovery guidance",
            );
            assert.match(text, /seconds?/i, "the recovery guidance must mention seconds");

            const persisted = readFileSync(path, "utf8");
            assert.ok(persisted.includes(firstLine), "the complete log must keep the first line");
            assert.ok(persisted.includes(lastLine), "the complete log must keep the last line");
        } finally {
            rmSync(path, { force: true });
        }
    });

    it("cleans the final foreground log while raw streaming and structured content stay unchanged", async () => {
        const run = await runBashCommand(session.tool, {
            command:
                "printf 'done\\r\\n'; " +
                "printf 'step 1\\n'; " +
                "printf '\\033[31mprogress 0%%\\033[0m\\r\\033[32mprogress 100%%\\033[0m\\n'; " +
                "printf '\\033]0;window title\\007\\033[1m日本語 🚀\\033[0m\\n'; " +
                "sleep 0.4; " +
                "printf 'tail\\r\\n'",
            ctx: session.ctx,
            toolCallId: "call-clean-foreground",
        });
        const result = requireResult(run);
        const actual = resultText(result);
        const expected = "done\r\nstep 1\nprogress 100%\n日本語 🚀\ntail\r\n";

        assert.equal(actual, expected, "the final model text must be the cleaned terminal log");

        const rawUpdates = run.updates.map(resultText).filter((text) => text.length > 0);
        assert.ok(
            rawUpdates.some((text) => text.includes("\x1b[31m") || text.includes("\x1b[32m")),
            "streamed onUpdate snapshots must keep the raw ANSI stream",
        );
        assert.ok(
            rawUpdates.some((text) => text.includes("\r")),
            "streamed onUpdate snapshots must keep raw carriage returns",
        );

        const structured = result.structuredContent as Record<string, unknown>;
        assert.equal(typeof structured.output, "string");
        assert.ok(
            String(structured.output).includes("\x1b[31mprogress 0%"),
            "structuredContent.output must remain the raw built-in output",
        );
        assert.ok(
            String(structured.output).includes("\r"),
            "structuredContent.output must keep raw carriage returns",
        );
    });

    it("cleans a failed foreground log without hiding its exit status", async () => {
        const run = await runBashCommand(session.tool, {
            command: "printf '\\033[31mboom\\033[0m\\r\\033[32mfinal failure\\033[0m\\n'; exit 7",
            ctx: session.ctx,
            toolCallId: "call-clean-failed",
        });
        const result = requireResult(run);
        const actual = resultText(result);

        assert.equal(result.isError, true, "a non-zero exit must stay an error result");
        assert.ok(
            actual.includes("final failure\n"),
            `cleaned output must be kept: ${JSON.stringify(actual)}`,
        );
        assert.ok(!actual.includes("\x1b"), "a failed result must still drop ANSI sequences");
        assert.ok(
            actual.includes("Command exited with code 7"),
            "the exit status must stay visible",
        );
        const structured = result.structuredContent as Record<string, unknown>;
        assert.equal(structured.exit_code, 7, "structuredContent must keep the exit code");
        assert.ok(
            String(structured.output).includes("\x1b[31mboom"),
            "structuredContent.output must remain raw on failure",
        );
    });

    it("passes a timeout that is never reached through without changing the result", async () => {
        // Contract: a timeout larger than the command runtime leaves the delegated execution unchanged.
        const run = await runBashCommand(session.tool, {
            command: "echo ok",
            timeout: 30,
            ctx: session.ctx,
            toolCallId: "call-timeout-idle",
        });

        assert.equal(
            resultText(requireResult(run)),
            "ok\n",
            "an unreached timeout must not change the result",
        );
    });

    it("forwards the abort signal so a cancelled call fails as aborted", async () => {
        // Contract: the abort signal is one of the four forwarded arguments, so cancelling the call
        // kills the command and surfaces the built-in "Command aborted" error.
        const controller = new AbortController();
        const abortTimer = setTimeout(() => controller.abort(), 200);
        try {
            const run = await runBashCommand(session.tool, {
                command: "sleep 5",
                signal: controller.signal,
                ctx: session.ctx,
                toolCallId: "call-abort",
            });
            const error = requireError(run);

            assert.equal(
                error.message,
                "Command aborted",
                "the built-in abort message must pass through unchanged",
            );
            assert.ok(
                run.durationMs < 4000,
                `the abort must cut the 5s sleep short, took ${run.durationMs}ms`,
            );
        } finally {
            clearTimeout(abortTimer);
        }
    });

    it("streams the built-in onUpdate payloads to the caller in order", async () => {
        // Contract: the wrapper forwards the caller's onUpdate straight to the built-in tool, so the
        // caller sees the same cumulative snapshots it would see without the wrapper.
        const run = await runBashCommand(session.tool, {
            command: "printf 'one\\n'; sleep 0.3; printf 'two\\n'; sleep 0.3; printf 'three\\n'",
            ctx: session.ctx,
            toolCallId: "call-stream",
        });

        assert.equal(
            run.failed,
            false,
            `expected the call to succeed: ${run.error?.message ?? ""}`,
        );
        assert.ok(
            run.updates.length > 0,
            `expected at least one streamed snapshot, got ${run.updates.length}`,
        );

        let previous = "";
        for (const update of run.updates) {
            const snapshot = resultText(update);
            assert.ok(
                snapshot.length >= previous.length,
                `a snapshot shrank: ${snapshot.length} < ${previous.length}`,
            );
            previous = snapshot;
        }

        const lastSnapshot = run.updates.at(-1);
        assert.ok(lastSnapshot, `expected a last snapshot, got ${run.updates.length} snapshots`);
        assert.ok(
            resultText(requireResult(run)).startsWith(resultText(lastSnapshot)),
            `the reported text must extend the last streamed snapshot, got ${JSON.stringify(resultText(requireResult(run)).slice(0, 200))} vs snapshot ${JSON.stringify(resultText(lastSnapshot).slice(0, 200))}`,
        );
        assert.equal(
            resultText(requireResult(run)),
            "one\ntwo\nthree\n",
            "the final result must carry every streamed chunk",
        );
    });

    it("records nothing: a foreground call creates no shell job and never touches the dock", async () => {
        // Contract: the dock only observes background shells. A foreground call must leave the job
        // list empty and must not re-render the mounted widget, no matter how much output streams.
        const widgetCallsBefore = session.ui.widgetCalls.length;
        const notificationsBefore = session.host.sendMessageCalls.length;

        const run = await runBashCommand(session.tool, {
            command: "printf 'one\\n'; sleep 0.2; printf 'two\\n'",
            ctx: session.ctx,
            toolCallId: "call-unobserved",
        });

        assert.equal(
            run.failed,
            false,
            `expected the call to succeed: ${run.error?.message ?? ""}`,
        );
        assert.deepEqual(
            session.manager.getAllJobsList(),
            [],
            "a foreground call must not be recorded as a job",
        );
        assert.equal(
            session.ui.widgetCalls.length,
            widgetCallsBefore,
            "the dock must not react to a foreground call",
        );
        assert.equal(
            session.host.sendMessageCalls.length,
            notificationsBefore,
            "a foreground call must not notify the agent",
        );
    });

    it("fails before recording anything when pi passes no extension context", async () => {
        // Contract: the foreground path reads ctx.cwd to build the built-in tool, and pi always
        // supplies the context. A context-less call fails immediately, without touching the job list
        // or the dock.
        const widgetCallsBefore = session.ui.widgetCalls.length;

        const run = await runBashCommand(session.tool, {
            command: "echo no-context",
            ctx: null,
            toolCallId: "call-no-context",
        });

        assert.equal(run.failed, true, "a context-less call must fail");
        assert.ok(
            run.error instanceof TypeError,
            `expected the cwd dereference to throw, got ${run.error?.name}`,
        );
        assert.equal(
            session.manager.getJob("call-no-context"),
            undefined,
            "no job may be recorded",
        );
        assert.equal(session.ui.widgetCalls.length, widgetCallsBefore, "the dock must not react");
    });
});
