import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";

import { createBashToolDefinition, SessionManager } from "@earendil-works/pi-coding-agent";

import { LoopGuard, type LoopCounts, type RecordedToolCall } from "../../src/loop-guard.ts";

function createGuard() {
    const saved: LoopCounts[] = [];
    const guard = new LoopGuard((counts) => saved.push(counts));
    return { guard, saved };
}

function recordRound(guard: LoopGuard, calls: RecordedToolCall[], explained = false) {
    guard.startRound();
    for (const call of calls) guard.recordCall(call);
    guard.endRound(explained);
}

test("repeated identical truncated bash outputs with changing fullOutputPath do not count as progress", async (t) => {
    const createdPaths: string[] = [];
    t.after(() => {
        for (const path of createdPaths) rmSync(path, { force: true });
    });

    let variant = "A";
    const bash = createBashToolDefinition(process.cwd(), {
        operations: {
            exec: async (_command, _cwd, { onData }) => {
                const lines = Array.from(
                    { length: 2100 },
                    (_, index) => `output-${variant}-line-${index + 1}`,
                ).join("\n");
                onData(Buffer.from(`${lines}\n`));
                return { exitCode: 0 };
            },
        },
    });

    const sessionManager = SessionManager.inMemory();
    const runBash = async (toolCallId: string) => {
        const result = await bash.execute(
            toolCallId,
            { command: "emit-logs" },
            undefined,
            undefined,
            { cwd: process.cwd(), sessionManager } as never,
        );
        const path = (result.details as { fullOutputPath?: string } | undefined)?.fullOutputPath;
        assert.ok(path, "Pi bash tool must spill >2000 lines to a temp fullOutputPath");
        createdPaths.push(path);
        return {
            toolName: bash.name,
            toolCallId,
            input: { command: "emit-logs" },
            content: result.content,
            details: result.details,
            structuredContent: result.structuredContent,
            isError: false,
        } satisfies RecordedToolCall;
    };

    const first = await runBash("call-1");
    const second = await runBash("call-2");
    assert.notEqual(
        (first.details as { fullOutputPath: string }).fullOutputPath,
        (second.details as { fullOutputPath: string }).fullOutputPath,
    );

    variant = "B";
    const changed = await runBash("call-3");

    const { guard } = createGuard();
    recordRound(guard, [first]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [second]);
    assert.equal(guard.counts.stalledRounds, 1);

    recordRound(guard, [changed]);
    assert.equal(guard.counts.stalledRounds, 0);
});

test("repeated identical truncated output with changing structuredContent.full_output_path does not count as progress", () => {
    const { guard } = createGuard();
    const makeCall = (path: string, body = "truncated tail"): RecordedToolCall => ({
        toolName: "custom_shell",
        input: { command: "status" },
        content: [{ type: "text", text: `${body}\n[Full output: ${path}]` }],
        structuredContent: { full_output_path: path },
    });

    recordRound(guard, [makeCall("/tmp/pi-out-1.log")]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [makeCall("/tmp/pi-out-2.log")]);
    assert.equal(guard.counts.stalledRounds, 1);

    recordRound(guard, [makeCall("/tmp/pi-out-3.log", "different tail")]);
    assert.equal(guard.counts.stalledRounds, 0);
});

test("repeated identical codemode results differing only in wall time do not count as progress", () => {
    const { guard } = createGuard();
    const codemode = (
        status: "completed" | "failed",
        wallTime: string,
        body: string,
    ): RecordedToolCall => ({
        toolName: "codemode",
        input: { code: "return await work()" },
        content: [
            { type: "text", text: `Script ${status}\nWall time ${wallTime} seconds\nOutput:\n` },
            { type: "text", text: body },
        ],
    });

    recordRound(guard, [codemode("completed", "0.4", "ok")]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [codemode("completed", "12.34", "ok")]);
    assert.equal(guard.counts.stalledRounds, 1);

    recordRound(guard, [codemode("completed", "0.5", "updated output")]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [codemode("failed", "0.5", "updated output")]);
    assert.equal(guard.counts.stalledRounds, 0);
});

test("identical tool calls with reordered input object keys do not count as progress", () => {
    const { guard } = createGuard();

    recordRound(guard, [
        {
            toolName: "search",
            input: { b: 1, nested: { z: true, a: "x" }, a: 2 },
            content: [{ type: "text", text: "matches: 0" }],
        },
    ]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [
        {
            toolName: "search",
            input: { a: 2, nested: { a: "x", z: true }, b: 1 },
            content: [{ type: "text", text: "matches: 0" }],
        },
    ]);
    assert.equal(guard.counts.stalledRounds, 1);
});

test("echoed toolCallIds (>= 4 chars) are normalized while short or non-echoed IDs and differing isError count as progress", () => {
    const { guard } = createGuard();

    const echoedInDetails = (id: string, isError = false): RecordedToolCall => ({
        toolName: "runner",
        toolCallId: id,
        input: { task: "check" },
        content: [{ type: "text", text: `invocation ${id} finished` }],
        details: { meta: { callId: id } },
        isError,
    });

    recordRound(guard, [echoedInDetails("call_1111")]);
    assert.equal(guard.counts.stalledRounds, 0);

    // Same payload with a different echoed toolCallId in details is not progress.
    recordRound(guard, [echoedInDetails("call_2222")]);
    assert.equal(guard.counts.stalledRounds, 1);

    // Differing isError with identical text is progress.
    recordRound(guard, [echoedInDetails("call_3333", true)]);
    assert.equal(guard.counts.stalledRounds, 0);

    // Echoed toolCallId in structuredContent is also normalized.
    const echoedInStructured = (id: string): RecordedToolCall => ({
        toolName: "structured_runner",
        toolCallId: id,
        input: { task: "check" },
        content: [{ type: "text", text: `trace=${id} done` }],
        structuredContent: { trace: { id } },
    });
    recordRound(guard, [echoedInStructured("trace_alpha")]);
    assert.equal(guard.counts.stalledRounds, 0);
    recordRound(guard, [echoedInStructured("trace_beta")]);
    assert.equal(guard.counts.stalledRounds, 1);

    // Short (< 4 chars) toolCallIds are not stripped to avoid colliding with ordinary short tokens.
    recordRound(guard, [echoedInDetails("ab1")]);
    assert.equal(guard.counts.stalledRounds, 0);
    recordRound(guard, [echoedInDetails("cd2")]);
    assert.equal(guard.counts.stalledRounds, 0);

    // Non-echoed toolCallIds not present in details or structuredContent are not stripped.
    const unEchoed = (id: string): RecordedToolCall => ({
        toolName: "plain_tool",
        toolCallId: id,
        input: { task: "check" },
        content: [{ type: "text", text: `output token ${id}` }],
        details: { ok: true },
    });
    recordRound(guard, [unEchoed("call_aaaa")]);
    assert.equal(guard.counts.stalledRounds, 0);
    recordRound(guard, [unEchoed("call_bbbb")]);
    assert.equal(guard.counts.stalledRounds, 0);
});

test("luneProgressKey identifies equivalent output while isError, input and outputs without a nonempty key still count", () => {
    const { guard } = createGuard();
    const status = (
        text: string,
        key: string | undefined,
        overrides: Partial<RecordedToolCall> = {},
    ): RecordedToolCall => ({
        toolName: "subagent_status",
        input: { runId: "run-1" },
        content: [{ type: "text", text }],
        details: { luneProgressKey: key },
        ...overrides,
    });

    recordRound(guard, [status("tag-1", "key-a")]);
    assert.equal(guard.counts.stalledRounds, 0);

    // Different content with the same key is not progress.
    recordRound(guard, [status("tag-2", "key-a")]);
    assert.equal(guard.counts.stalledRounds, 1);

    // isError and input still distinguish results that share a key.
    recordRound(guard, [status("tag-2", "key-a", { isError: true })]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [status("tag-2", "key-a", { input: { runId: "run-2" } })]);
    assert.equal(guard.counts.stalledRounds, 0);

    // A changed key is progress even when the content is unchanged.
    recordRound(guard, [status("tag-1", "key-b")]);
    assert.equal(guard.counts.stalledRounds, 0);

    // Without a nonempty key, content comparison is unchanged.
    recordRound(guard, [status("plain", undefined)]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [status("plain", "")]);
    assert.equal(guard.counts.stalledRounds, 1);

    recordRound(guard, [status("changed", undefined)]);
    assert.equal(guard.counts.stalledRounds, 0);
});

test("arbitrary changing timestamps and log lines without structural metadata still count as progress", () => {
    const { guard } = createGuard();

    recordRound(guard, [
        {
            toolName: "tail",
            input: { file: "app.log" },
            content: [{ type: "text", text: "2027-01-01T07:00:01Z step 1: processed 10 items" }],
        },
    ]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [
        {
            toolName: "tail",
            input: { file: "app.log" },
            content: [{ type: "text", text: "2027-01-01T07:00:02Z step 1: processed 10 items" }],
        },
    ]);
    assert.equal(guard.counts.stalledRounds, 0);

    recordRound(guard, [
        {
            toolName: "tail",
            input: { file: "app.log" },
            content: [{ type: "text", text: "2027-01-01T07:00:02Z step 2: processed 11 items" }],
        },
    ]);
    assert.equal(guard.counts.stalledRounds, 0);
});
