/**
 * Structured results of the inspection tools.
 *
 * Both tools already answer the model with prose that must not drift; the details behind that prose
 * are what a presenter draws, so they have to name the jobs, their states, and - only when asked
 * for - the screen each job printed. A background `bash` result keeps its own established details,
 * which the session notification path depends on.
 *
 * The tools are driven against real jobs started through the registered `bash` tool, because the
 * details must describe the manager's live records and not a second copy of them.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type {
    BackgroundShellDetails,
    KillBackgroundShellDetails,
} from "../../src/tools/bash-tool.ts";
import {
    createTempWorkDir,
    openSession,
    removeTempWorkDir,
    startBackgroundBashCommand,
    waitForJobSettled,
    type BashToolDefinition,
    type ExtensionSession,
} from "../harness.ts";

/** A tool answer as this test reads it: the prose plus whatever details the tool attached. */
interface ToolReply {
    content: { type: string; text: string }[];
    details: unknown;
}

type Execute = (
    toolCallId: string,
    params: unknown,
    signal: undefined,
    onUpdate: undefined,
    ctx: undefined,
) => Promise<ToolReply>;

async function call(
    tool: BashToolDefinition,
    params: unknown,
): Promise<{ text: string; details: unknown }> {
    const reply = await (tool.execute as unknown as Execute)(
        "call-details",
        params,
        undefined,
        undefined,
        undefined,
    );
    const first = reply.content.at(0);

    return { text: first?.type === "text" ? first.text : "", details: reply.details };
}

describe("background_shell details", () => {
    let workDir: string;
    let session: ExtensionSession;
    let inspector: BashToolDefinition;

    beforeEach(async () => {
        workDir = createTempWorkDir("tool-details");
        session = await openSession(workDir);
        inspector = session.host.registeredTools.find((tool) => tool.name === "background_shell")!;
    });

    afterEach(async () => {
        await session.host.emit("session_shutdown", session.ctx);
        removeTempWorkDir(workDir);
    });

    async function seedJobs(): Promise<void> {
        const completed = await startBackgroundBashCommand(session.tool, {
            command: "echo done",
            ctx: session.ctx,
            toolCallId: "call-done",
        });
        await waitForJobSettled(session.manager, completed.jobId);
        await startBackgroundBashCommand(session.tool, {
            command: "sleep 30",
            label: "watch",
            ctx: session.ctx,
            toolCallId: "call-run",
        });
    }

    it("lists every job with its label and state behind the unchanged prose", async () => {
        await seedJobs();

        const reply = await call(inspector, {});

        assert.equal(
            reply.text,
            ["call-done: completed - echo done", "call-run: running - sleep 30"].join("\n"),
            "the model-facing text must stay exactly as it was",
        );
        const expected: BackgroundShellDetails = {
            kind: "background_shell_list",
            jobs: [
                { id: "call-done", command: "echo done", status: "completed" },
                { id: "call-run", command: "sleep 30", status: "running", label: "watch" },
            ],
        };
        assert.deepEqual(reply.details, expected);
    });

    it("inspects the requested jobs and reports screen output only where asked", async () => {
        await seedJobs();

        const reply = await call(inspector, {
            jobs: [
                { jobID: "call-done", includeOutput: true },
                { jobID: "call-run" },
                { jobID: "call-ghost" },
            ],
        });

        assert.equal(
            reply.text,
            [
                "call-done: completed - echo done\ndone",
                "call-run: running - sleep 30",
                "Unknown background shell: call-ghost",
            ].join("\n\n"),
        );
        const expected: BackgroundShellDetails = {
            kind: "background_shell_inspect",
            jobs: [
                { id: "call-done", command: "echo done", status: "completed", output: "done" },
                { id: "call-run", command: "sleep 30", status: "running", label: "watch" },
            ],
            unknownIds: ["call-ghost"],
        };
        assert.deepEqual(reply.details, expected);
    });

    it("attaches the empty list instead of prose-only details", async () => {
        const reply = await call(inspector, {});

        assert.equal(reply.text, "No background shells.");
        assert.deepEqual(reply.details, { kind: "background_shell_list", jobs: [] });
    });
});

describe("kill_background_shell details", () => {
    let workDir: string;
    let session: ExtensionSession;
    let killer: BashToolDefinition;

    beforeEach(async () => {
        workDir = createTempWorkDir("kill-details");
        session = await openSession(workDir);
        killer = session.host.registeredTools.find(
            (tool) => tool.name === "kill_background_shell",
        )!;
        await startBackgroundBashCommand(session.tool, {
            command: "sleep 30",
            label: "watch",
            ctx: session.ctx,
            toolCallId: "call-run",
        });
    });

    afterEach(async () => {
        await session.host.emit("session_shutdown", session.ctx);
        removeTempWorkDir(workDir);
    });

    it("reports a kill with the job it stopped and how long it ran", async () => {
        const reply = await call(killer, { jobID: "call-run" });

        assert.equal(reply.text, "Background shell call-run killed.");
        const { durationMs, ...rest } = reply.details as KillBackgroundShellDetails & {
            durationMs: number;
        };
        assert.deepEqual(rest, {
            kind: "kill_background_shell",
            status: "killed",
            jobId: "call-run",
            command: "sleep 30",
            label: "watch",
        });
        assert.ok(
            Number.isFinite(durationMs) && durationMs >= 0,
            `the kill must report a real duration, got ${durationMs}`,
        );
    });

    it("reports a second kill as not running and keeps the job's state", async () => {
        await call(killer, { jobID: "call-run" });

        const reply = await call(killer, { jobID: "call-run" });

        assert.equal(reply.text, "Background shell call-run is not running: killed");
        const expected: KillBackgroundShellDetails = {
            kind: "kill_background_shell",
            status: "not-running",
            jobId: "call-run",
            command: "sleep 30",
            label: "watch",
            previousStatus: "killed",
        };
        assert.deepEqual(reply.details, expected);
    });

    it("reports an unknown id as unknown, with no invented command", async () => {
        const reply = await call(killer, { jobID: "call-ghost" });

        assert.equal(reply.text, "Unknown background shell: call-ghost");
        assert.deepEqual(reply.details, {
            kind: "kill_background_shell",
            status: "unknown",
            jobId: "call-ghost",
        });
    });
});

describe("background bash details", () => {
    let workDir: string;
    let session: ExtensionSession;

    beforeEach(async () => {
        workDir = createTempWorkDir("bash-details");
        session = await openSession(workDir);
    });

    afterEach(async () => {
        await session.host.emit("session_shutdown", session.ctx);
        removeTempWorkDir(workDir);
    });

    it("keeps the start details the notification path reads", async () => {
        const started = await startBackgroundBashCommand(session.tool, {
            command: "sleep 30",
            ctx: session.ctx,
            toolCallId: "call-bg",
        });

        assert.deepEqual(started.run.result?.details, {
            shellJobId: "call-bg",
            background: true,
        });
    });
});
