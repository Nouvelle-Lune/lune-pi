import test from "node:test";
import assert from "node:assert/strict";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionProjection } from "@earendil-works/pi-coding-agent";
import {
    hasExecutionFailureSignal,
    indexTools,
    MAX_TOOL_RESULT_CHARS,
} from "../../src/tool-review/candidates.ts";
import { DEFAULT_COMPACTION_POLICY } from "../../src/options.ts";
import { assistantText, assistantToolCall, policy, toolResult, user } from "../harness/fixtures.ts";

interface ProjectedEntryLike {
    sourceEntry: { id: string; type: string };
    messages: AgentMessage[];
}

function projectionFrom(entries: ProjectedEntryLike[]): SessionProjection {
    return {
        entries,
        messages: entries.flatMap((entry) => entry.messages),
        thinkingLevel: "off",
        model: null,
    } as unknown as SessionProjection;
}

function entry(id: string, messages: AgentMessage[]): ProjectedEntryLike {
    return { sourceEntry: { id, type: "message" }, messages };
}

/** A retained tail that never overlaps the history/prefix messages under test. */
const KEPT = [entry("keep", [assistantText("retained tail")])];

test("indexTools pairs a read-only call with its result in history", () => {
    const call = assistantToolCall("t1", "read", { path: "a.ts" });
    const result = toolResult("t1", "read", "file contents");
    const index = indexTools([call, result], [], projectionFrom(KEPT), "keep", policy());
    assert.equal(index.pairs.length, 1);
    assert.equal(index.protectedTools.length, 0);
    const pair = index.pairs[0]!;
    assert.equal(pair.id, "t1");
    assert.equal(pair.toolName, "read");
    assert.equal(pair.call.region, "history");
    assert.equal(pair.result.region, "history");
    assert.deepEqual(pair.arguments, { path: "a.ts" });
});

test("indexTools protects tools not explicitly permitted by the user", () => {
    const call = assistantToolCall("t2", "bash", { command: "ls" });
    const result = toolResult("t2", "bash", "out");
    const index = indexTools(
        [call, result],
        [],
        projectionFrom(KEPT),
        "keep",
        policy({ deletableTools: ["read"] }),
    );
    assert.equal(index.pairs.length, 0);
    assert.deepEqual(index.protectedTools, [{ id: "t2", reasons: ["tool-not-deletable"] }]);
});

test("indexTools protects duplicate call ids", () => {
    const first = assistantToolCall("dup", "read", { path: "a" });
    const second = assistantToolCall("dup", "read", { path: "b" });
    const result = toolResult("dup", "read", "out");
    const index = indexTools([first, second, result], [], projectionFrom(KEPT), "keep", policy());
    assert.equal(index.pairs.length, 0);
    assert.deepEqual(index.protectedTools, [{ id: "dup", reasons: ["unpaired-or-duplicate-id"] }]);
});

test("indexTools protects as-yet-unpaired calls", () => {
    const call = assistantToolCall("open", "read", { path: "a" });
    const index = indexTools([call], [], projectionFrom(KEPT), "keep", policy());
    assert.equal(index.pairs.length, 0);
    assert.deepEqual(index.protectedTools, [{ id: "open", reasons: ["unpaired-or-duplicate-id"] }]);
});

test("indexTools protects cross-region pairs", () => {
    const call = assistantToolCall("x", "read", { path: "a" });
    const result = toolResult("x", "read", "out");
    const index = indexTools([call], [result], projectionFrom(KEPT), "keep", policy());
    assert.equal(index.pairs.length, 0);
    assert.deepEqual(index.protectedTools, [{ id: "x", reasons: ["cross-region-pair"] }]);
});

test("indexTools protects error, media and mismatched-name results", () => {
    const errorCall = assistantToolCall("err", "read", { path: "a" });
    const errorResult = toolResult("err", "read", "boom", { isError: true });
    const mediaCall = assistantToolCall("media", "read", { path: "b" });
    const mediaResult = toolResult("media", "read", "text", {
        nonText: [{ type: "image", data: "AA", mimeType: "image/png" }],
    });
    const mismatchCall = assistantToolCall("name", "read", { path: "c" });
    const mismatchResult = toolResult("name", "ls", "out");
    const messages = [errorCall, errorResult, mediaCall, mediaResult, mismatchCall, mismatchResult];
    const index = indexTools(messages, [], projectionFrom(KEPT), "keep", policy());
    assert.equal(index.pairs.length, 0);
    assert.deepEqual(
        index.protectedTools.map((tool) => [tool.id, tool.reasons]),
        [
            ["err", ["error-result"]],
            ["media", ["non-text-result"]],
            ["name", ["tool-name-mismatch"]],
        ],
    );
});

test("indexTools protects pairs touching the retained region", () => {
    const call = assistantToolCall("r1", "read", { path: "a" });
    const result = toolResult("r1", "read", "out");
    const projection = projectionFrom([entry("keep", [call, result])]);
    const index = indexTools([], [], projection, "keep", policy());
    assert.equal(index.pairs.length, 0);
    assert.deepEqual(index.protectedTools, [{ id: "r1", reasons: ["retained-region"] }]);
});

test("indexTools protects an empty tool-call id", () => {
    const call = assistantToolCall("", "read", { path: "a" });
    const result = toolResult("", "read", "out");
    const index = indexTools([call, result], [], projectionFrom(KEPT), "keep", policy());
    assert.equal(index.pairs.length, 0);
    assert.ok(index.protectedTools[0]!.reasons.includes("empty-id"));
});

test("indexTools records locations across history, prefix and retained regions", () => {
    const history = user("goal");
    const prefix = assistantText("prefix");
    const retained = user("kept");
    const projection = projectionFrom([entry("keep", [retained])]);
    const index = indexTools([history], [prefix], projection, "keep", policy());
    assert.deepEqual(
        index.locations.map((location) => [location.region, location.message.role]),
        [
            ["history", "user"],
            ["prefix", "assistant"],
            ["retained", "user"],
        ],
    );
});

test("indexTools fails when the retained boundary is absent", () => {
    const projection = projectionFrom([entry("e1", [user("x")])]);
    assert.throws(
        () => indexTools([], [], projection, "missing", policy()),
        /missing from the current projection/,
    );
});

test("new default tool names participate in deletion while unselected tools remain protected", () => {
    const defaults = ["codemode", "bash", "edit", "powershell", "tool_search"];
    const messages = [...defaults, "write"].flatMap((name) => [
        assistantToolCall(name, name, {}),
        toolResult(name, name, "completed"),
    ]);
    const index = indexTools(messages, [], projectionFrom(KEPT), "keep", DEFAULT_COMPACTION_POLICY);
    assert.deepEqual(
        index.pairs.map(({ toolName }) => toolName),
        defaults,
    );
    assert.deepEqual(
        index.pairs.map(({ id }) => id),
        defaults,
    );
    assert.deepEqual(index.protectedTools, [{ id: "write", reasons: ["tool-not-deletable"] }]);
});

function codemodeResult(nestedCalls: {
    calls: { name: string; status: "ok" | "error" | "unfinished" }[];
    complete: boolean;
}) {
    return {
        ...toolResult("cm", "codemode", "out"),
        nestedCalls: {
            complete: nestedCalls.complete,
            calls: nestedCalls.calls.map((call, position) => ({ id: `n${position}`, ...call })),
        },
    } as AgentMessage;
}

function indexNested(nestedCalls: Parameters<typeof codemodeResult>[0]) {
    return indexTools(
        [assistantToolCall("cm", "codemode", {}), codemodeResult(nestedCalls)],
        [],
        projectionFrom(KEPT),
        "keep",
        policy({ deletableTools: ["codemode", "read"] }),
    );
}

test("indexTools makes a codemode result a candidate when its nested calls are complete, permitted and ok", () => {
    const index = indexNested({ complete: true, calls: [{ name: "read", status: "ok" }] });
    assert.deepEqual(
        index.pairs.map((pair) => pair.id),
        ["cm"],
    );
    assert.deepEqual(index.protectedTools, []);
});

test("indexTools makes a codemode result a candidate when it recorded no nested calls and is complete", () => {
    const index = indexNested({ complete: true, calls: [] });
    assert.equal(index.pairs.length, 1);
    assert.deepEqual(index.protectedTools, []);
});

test("indexTools protects a codemode result with a nested call to a non-permitted tool", () => {
    const index = indexNested({ complete: true, calls: [{ name: "write", status: "ok" }] });
    assert.equal(index.pairs.length, 0);
    assert.deepEqual(index.protectedTools, [{ id: "cm", reasons: ["nested-tool-not-deletable"] }]);
});

for (const status of ["error", "unfinished"] as const) {
    test(`indexTools protects a codemode result with a ${status} nested call`, () => {
        const index = indexNested({ complete: true, calls: [{ name: "read", status }] });
        assert.equal(index.pairs.length, 0);
        assert.deepEqual(index.protectedTools, [{ id: "cm", reasons: ["nested-call-failed"] }]);
    });
}

for (const calls of [[], [{ name: "read", status: "ok" as const }]]) {
    test(`indexTools protects an incomplete nested record with ${calls.length} recorded calls`, () => {
        const index = indexNested({ complete: false, calls });
        assert.equal(index.pairs.length, 0);
        assert.deepEqual(index.protectedTools, [
            { id: "cm", reasons: ["incomplete-nested-calls"] },
        ]);
    });
}

test("indexTools reports every nested reason that applies", () => {
    const index = indexNested({ complete: false, calls: [{ name: "write", status: "error" }] });
    assert.deepEqual(index.protectedTools, [
        {
            id: "cm",
            reasons: ["incomplete-nested-calls", "nested-tool-not-deletable", "nested-call-failed"],
        },
    ]);
});

test("hasExecutionFailureSignal protects execution tools with non-isError failure traces", () => {
    const traces = [
        "Command exited with code 1\nsome output",
        "Process finished with exit code: 2",
        "FAIL test/foo.test.ts\nAssertionError: expected 1 to equal 2",
        "src/index.ts(10,5): error TS2345: Argument of type 'string' is not assignable",
        'Traceback (most recent call last):\n  File "main.py", line 1',
        "npm ERR! code ELIFECYCLE",
    ];
    for (const toolName of ["bash", "powershell", "background_shell", "codemode"]) {
        for (const trace of traces) {
            assert.equal(
                hasExecutionFailureSignal(toolName, trace),
                true,
                `${toolName} should detect: ${trace}`,
            );
        }
        assert.equal(
            hasExecutionFailureSignal(toolName, "Command exited with code 0\nall tests passed"),
            false,
        );
    }

    for (const nonExec of ["read", "grep"]) {
        for (const trace of traces) {
            assert.equal(
                hasExecutionFailureSignal(nonExec, trace),
                false,
                `${nonExec} must not false-trigger on: ${trace}`,
            );
        }
    }
});

test("indexTools marks execution tool failure traces with failure-signal while allowing read/grep", () => {
    const bashCall = assistantToolCall("b1", "bash", { command: "npm test" });
    const bashResult = toolResult("b1", "bash", "FAIL test/a.test.ts\nCommand exited with code 1");
    const readCall = assistantToolCall("r1", "read", { path: "test/a.test.ts" });
    const readResult = toolResult(
        "r1",
        "read",
        "FAIL\nAssertionError\nTraceback (most recent call last):",
    );
    const index = indexTools(
        [bashCall, bashResult, readCall, readResult],
        [],
        projectionFrom(KEPT),
        "keep",
        DEFAULT_COMPACTION_POLICY,
    );
    assert.deepEqual(
        index.pairs.map((pair) => pair.id),
        ["r1"],
    );
    assert.deepEqual(index.protectedTools, [{ id: "b1", reasons: ["failure-signal"] }]);
});

test("indexTools evaluates minResultChars against pre-truncation rawLengths and defaults to 0", () => {
    const shortCall = assistantToolCall("s1", "read", { path: "short.ts" });
    const shortResult = toolResult("s1", "read", "x".repeat(499));
    const exactCall = assistantToolCall("e1", "read", { path: "exact.ts" });
    const exactResult = toolResult("e1", "read", "y".repeat(500));
    const truncatedCall = assistantToolCall("t1", "read", { path: "long.ts" });
    const truncatedResult = toolResult("t1", "read", "z".repeat(MAX_TOOL_RESULT_CHARS));

    const defaultIndex = indexTools(
        [shortCall, shortResult, exactCall, exactResult],
        [],
        projectionFrom(KEPT),
        "keep",
        policy(),
    );
    assert.deepEqual(
        defaultIndex.pairs.map((pair) => pair.id),
        ["s1", "e1"],
    );

    const filtered = indexTools(
        [shortCall, shortResult, exactCall, exactResult, truncatedCall, truncatedResult],
        [],
        projectionFrom(KEPT),
        "keep",
        policy(),
        {
            minResultChars: 500,
            rawLengths: new Map([[truncatedResult, 2_500]]),
        },
    );
    assert.deepEqual(
        filtered.pairs.map((pair) => pair.id),
        ["e1", "t1"],
    );
    assert.deepEqual(filtered.protectedTools, [{ id: "s1", reasons: ["below-min-chars"] }]);

    // Even when truncated to MAX_TOOL_RESULT_CHARS (2,000), rawLengths (2,500) clears minResultChars 2,200.
    const rawChecked = indexTools(
        [truncatedCall, truncatedResult],
        [],
        projectionFrom(KEPT),
        "keep",
        policy(),
        {
            minResultChars: 2_200,
            rawLengths: new Map([[truncatedResult, 2_500]]),
        },
    );
    assert.deepEqual(
        rawChecked.pairs.map((pair) => pair.id),
        ["t1"],
    );
});
