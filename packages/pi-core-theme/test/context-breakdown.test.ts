import assert from "node:assert/strict";
import { test } from "node:test";
import { getCurrentSystemMessage, type Tool, type ToolCall } from "@earendil-works/pi-ai";
import { estimateTokens, SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { collectContextBreakdown } from "../src/feature/context.ts";

function part(breakdown: ReturnType<typeof collectContextBreakdown>, label: string): number {
    return breakdown.parts.find((entry) => entry.label === label)!.tokens;
}

function assertPiEstimate(sessionManager: SessionManager) {
    const messages = sessionManager.buildSessionProjection().messages;
    const system = getCurrentSystemMessage(messages);
    const expected =
        (system ? estimateTokens(system) : 0) +
        messages
            .filter((message) => message.role !== "system")
            .reduce((sum, message) => sum + estimateTokens(message), 0);
    const result = collectContextBreakdown({ sessionManager });
    assert.equal(
        result.parts.reduce((sum, entry) => sum + entry.tokens, 0),
        expected,
    );
    return result;
}

test("replaced and removed system sections use Pi's current state instead of summing history", () => {
    // The reported regression counted both the 4,000-character old section and its 400-character replacement.
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendMessage({
        role: "system",
        content: "",
        timestamp: 0,
        sections: {
            project_context: "x".repeat(4000),
            skills: "obsolete-skill",
            obsolete: "removed-instructions",
        },
    });
    sessionManager.appendMessage({
        role: "system",
        content: "",
        timestamp: 1,
        sections: { project_context: "y".repeat(400), skills: null, obsolete: null },
    });
    const result = assertPiEstimate(sessionManager);
    assert.equal(part(result, "Memory"), 100);
    assert.equal(part(result, "Skills"), 0);
    assert.equal(part(result, "System prompt"), 0);
    assert.equal(result.previews.memoryFiles, "y".repeat(400));
    assert.doesNotMatch(
        Object.values(result.previews).join("\n"),
        /obsolete-skill|removed-instructions|xxxx/,
    );
});

test("lune-memory recall counts as Memory after project instructions until its section is removed", () => {
    // The section key order is reversed so the preview order cannot come from insertion order.
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendMessage({
        role: "system",
        content: "",
        timestamp: 0,
        sections: {
            "lune-memory-context": "recalled-memory".repeat(100),
            project_context: "project-rules",
            runtime: "runtime-notes",
        },
    });
    const systemOnly = estimateTokens({
        role: "system",
        content: "",
        timestamp: 0,
        sections: { runtime: "runtime-notes" },
    });
    const added = assertPiEstimate(sessionManager);
    assert.equal(part(added, "System prompt"), systemOnly);
    assert.match(added.previews.memoryFiles, /^project-rules\s+(recalled-memory){100}$/);
    assert.doesNotMatch(added.previews.systemPrompt, /recalled-memory/);

    sessionManager.appendMessage({
        role: "system",
        content: "",
        timestamp: 1,
        sections: { "lune-memory-context": null },
    });
    const removed = assertPiEstimate(sessionManager);
    assert.equal(part(removed, "System prompt"), systemOnly);
    assert.equal(removed.previews.memoryFiles, "project-rules");
    assert.doesNotMatch(Object.values(removed.previews).join("\n"), /recalled-memory/);
});

test("lune-memory recall is the Memory content when there are no project instruction files", () => {
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendMessage({
        role: "system",
        content: "",
        timestamp: 0,
        sections: { "lune-memory-context": "m".repeat(400) },
    });
    const result = assertPiEstimate(sessionManager);
    assert.equal(part(result, "Memory"), 100);
    assert.equal(part(result, "System prompt"), 0);
    assert.equal(result.previews.memoryFiles, "m".repeat(400));
});

test("category allocation preserves Pi's whole-prompt rounding at section boundaries", () => {
    // Independent per-section ceilings would invent tokens when several short sections share one token.
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendMessage({
        role: "system",
        content: "a",
        timestamp: 0,
        sections: { project_context: "b", skills: "c", runtime: "d" },
    });
    sessionManager.appendMessage({ role: "system", content: "extra", timestamp: 1 });
    const result = assertPiEstimate(sessionManager);
    assert.equal(
        result.parts.reduce((sum, entry) => sum + entry.tokens, 0),
        3,
    );
    assert.ok(result.parts.every((entry) => entry.tokens >= 0));
    assert.match(result.previews.systemPrompt, /a\n\nextra/);
    assert.match(result.previews.systemPrompt, /d/);
    assert.equal(result.previews.memoryFiles, "b");
    assert.equal(result.previews.skills, "c");
});

test("tool replacements and removals retain the complete Pi declaration including constrained sampling", () => {
    // Reconstructing name/description/parameters alone loses provider sampling configuration.
    const sessionManager = SessionManager.inMemory();
    const tool: Tool = {
        name: "read",
        description: "current-definition",
        parameters: Type.Object({ path: Type.String() }),
        constrainedSampling: { type: "json_schema", strict: "require" },
    };
    sessionManager.appendMessage({
        role: "system",
        content: "base",
        timestamp: 0,
        toolsAdded: [
            { ...tool, description: "superseded-definition", constrainedSampling: false },
            { ...tool, name: "removed-tool" },
        ],
    });
    sessionManager.appendMessage({
        role: "system",
        content: "",
        timestamp: 1,
        toolsRemoved: [{ name: "removed-tool" }],
        toolsAdded: [tool],
    });
    const result = assertPiEstimate(sessionManager);
    const system = getCurrentSystemMessage(sessionManager.buildSessionProjection().messages)!;
    assert.equal(
        part(result, "Tool definitions"),
        estimateTokens(system) - estimateTokens({ ...system, toolsAdded: undefined }),
    );
    assert.match(result.previews.tools, /current-definition/);
    assert.match(result.previews.tools, /"constrainedSampling"/);
    assert.match(result.previews.tools, /"strict": "require"/);
    assert.doesNotMatch(result.previews.tools, /removed-tool|superseded-definition/);
});

test("conversation and tool-result estimates use Pi's image, thinking, tool-call and custom-message rules", () => {
    // Pi's image allowance and message-specific accounting must survive without local character heuristics.
    const sessionManager = SessionManager.inMemory();
    const image = { type: "image" as const, mimeType: "image/png", data: "private-image-payload" };
    sessionManager.appendMessage({
        role: "user",
        content: [{ type: "text", text: "user" }, image],
        timestamp: 0,
    });
    sessionManager.appendMessage({
        role: "assistant",
        timestamp: 1,
        api: "openai-responses",
        provider: "openai",
        model: "test",
        content: [
            { type: "text", text: "text" },
            { type: "thinking", thinking: "thinking" },
            { type: "toolCall", id: "read-1", name: "read", arguments: { path: "file" } },
        ],
        stopReason: "toolUse",
        usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
    });
    sessionManager.appendMessage({
        role: "toolResult",
        toolCallId: "read-1",
        toolName: "read",
        isError: false,
        content: [{ type: "text", text: "12345678" }, image],
        timestamp: 2,
    });
    sessionManager.appendMessage({
        role: "bashExecution",
        command: "pwd",
        output: "/workspace",
        exitCode: 0,
        cancelled: false,
        truncated: false,
        timestamp: 3,
    });
    sessionManager.appendCustomMessageEntry("context-note", "note", false);
    const result = assertPiEstimate(sessionManager);
    assert.equal(part(result, "Tool results"), 1202);
    assert.equal(part(result, "Messages"), 1214);
    assert.match(result.previews.contextFiles, /Assistant thinking[\s\S]*thinking/);
    assert.match(result.previews.contextFiles, /Assistant tool call: read[\s\S]*"path": "file"/);
    assert.match(result.previews.contextFiles, /Bash[\s\S]*pwd[\s\S]*\/workspace/);
    assert.match(result.previews.contextFiles, /custom[\s\S]*note/);
    assert.match(result.previews.toolResults, /image payload omitted/);
    assert.doesNotMatch(Object.values(result.previews).join("\n"), /private-image-payload/);
});

test("context edits affect both category estimates and previews through the real Pi projection", () => {
    // Raw history remains append-only, but omitted and replaced content is no longer model context.
    const sessionManager = SessionManager.inMemory();
    const omitted = sessionManager.appendMessage({
        role: "user",
        content: "discarded-context".repeat(100),
        timestamp: 0,
    });
    const replaced = sessionManager.appendMessage({
        role: "toolResult",
        toolCallId: "read-1",
        toolName: "read",
        isError: false,
        content: [{ type: "text", text: "discarded-output".repeat(100) }],
        timestamp: 1,
    });
    sessionManager.appendContextEdit(omitted, null);
    sessionManager.appendContextEdit(replaced, { content: [{ type: "text", text: "kept" }] });
    const result = assertPiEstimate(sessionManager);
    assert.equal(part(result, "Messages"), 0);
    assert.equal(part(result, "Tool results"), 1);
    assert.match(result.previews.toolResults, /kept/);
    assert.doesNotMatch(Object.values(result.previews).join("\n"), /discarded/);
});

test("compaction uses Pi's retained system state, summary and kept messages", () => {
    // Replaying raw history would reintroduce the conversation that compaction removed.
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendMessage({
        role: "system",
        content: "base",
        sections: { project_context: "memo" },
        timestamp: 0,
    });
    sessionManager.appendMessage({
        role: "user",
        content: "compacted-away".repeat(100),
        timestamp: 1,
    });
    const kept = sessionManager.appendMessage({
        role: "user",
        content: "kept-message",
        timestamp: 2,
    });
    sessionManager.appendCompaction("compaction-summary", kept, 1000);
    const result = assertPiEstimate(sessionManager);
    assert.equal(part(result, "Memory"), 1);
    assert.match(result.previews.contextFiles, /compactionSummary[\s\S]*compaction-summary/);
    assert.match(result.previews.contextFiles, /kept-message/);
    assert.doesNotMatch(result.previews.contextFiles, /compacted-away/);
});

test("a projection without system state has empty prompt categories instead of reconstructed local state", () => {
    // The current Pi projection is authoritative even before a prompt has entered the session.
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendMessage({ role: "user", content: "only-user", timestamp: 0 });
    const result = assertPiEstimate(sessionManager);
    for (const label of ["System prompt", "Memory", "Skills", "Tool definitions"])
        assert.equal(part(result, label), 0);
    assert.match(result.previews.systemPrompt, /No system prompt/);
    assert.match(result.previews.tools, /No active tool definitions/);
    assert.match(result.previews.contextFiles, /only-user/);
});

function assistantToolCalls(
    timestamp: number,
    calls: { id: string; name: string; arguments: ToolCall["arguments"] }[],
) {
    return {
        role: "assistant" as const,
        timestamp,
        api: "openai-responses" as const,
        provider: "openai",
        model: "test",
        content: calls.map((call) => ({ type: "toolCall" as const, ...call })),
        stopReason: "toolUse" as const,
        usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
    };
}

test("per-tool breakdown aggregates definitions, calls, and results without double-counting and orders descending", () => {
    const sessionManager = SessionManager.inMemory();
    const bigTool: Tool = {
        name: "big_tool",
        description: "b".repeat(800),
        parameters: Type.Object({ query: Type.String() }),
    };
    const defOnlyTool: Tool = {
        name: "def_only",
        description: "d".repeat(200),
        parameters: Type.Object({ path: Type.String() }),
    };
    const replacedTool: Tool = {
        name: "replaced_tool",
        description: "old".repeat(200),
        parameters: Type.Object({}),
    };
    const removedTool: Tool = {
        name: "removed_tool",
        description: "gone".repeat(100),
        parameters: Type.Object({}),
    };

    sessionManager.appendMessage({
        role: "system",
        content: "base",
        timestamp: 0,
        toolsAdded: [bigTool, defOnlyTool, replacedTool, removedTool],
    });
    sessionManager.appendMessage({
        role: "system",
        content: "",
        timestamp: 1,
        toolsRemoved: [{ name: "removed_tool" }],
        toolsAdded: [
            {
                name: "replaced_tool",
                description: "new",
                parameters: Type.Object({}),
            },
        ],
    });
    sessionManager.appendMessage(
        assistantToolCalls(2, [
            { id: "c1", name: "big_tool", arguments: { query: "q".repeat(80) } },
        ]),
    );
    sessionManager.appendMessage({
        role: "toolResult",
        toolCallId: "c1",
        toolName: "big_tool",
        isError: false,
        content: [{ type: "text", text: "r".repeat(400) }],
        timestamp: 3,
    });
    sessionManager.appendMessage({
        role: "toolResult",
        toolCallId: "orphan-1",
        toolName: "result_only",
        isError: false,
        content: [{ type: "text", text: "o".repeat(1200) }],
        timestamp: 4,
    });

    const result = assertPiEstimate(sessionManager);
    const tools = result.details.tools;
    assert.deepEqual(
        tools.map((tool) => tool.name),
        ["big_tool", "result_only", "def_only", "replaced_tool"],
    );
    assert.ok(
        tools.every(
            (tool, index) => index === 0 || tools[index - 1]!.totalTokens >= tool.totalTokens,
        ),
    );

    const big = tools.find((tool) => tool.name === "big_tool")!;
    assert.ok(big.definitionTokens > 0);
    assert.equal(big.callCount, 1);
    assert.ok(big.callTokens > 0);
    assert.equal(big.resultCount, 1);
    assert.ok(big.resultTokens > 0);
    assert.equal(big.totalTokens, big.definitionTokens + big.callTokens + big.resultTokens);

    const defOnly = tools.find((tool) => tool.name === "def_only")!;
    assert.ok(defOnly.definitionTokens > 0);
    assert.equal(defOnly.callCount, 0);
    assert.equal(defOnly.resultCount, 0);

    const resultOnly = tools.find((tool) => tool.name === "result_only")!;
    assert.equal(resultOnly.definitionTokens, 0);
    assert.equal(resultOnly.callCount, 0);
    assert.equal(resultOnly.resultCount, 1);

    assert.equal(
        tools.reduce((sum, tool) => sum + tool.resultTokens, 0),
        part(result, "Tool results"),
    );

    assert.match(
        result.previews.tools,
        /^## Per-tool definition estimates[\s\S]*## Definition: big_tool/,
    );
    assert.doesNotMatch(result.previews.tools, /removed_tool/);
    assert.match(
        result.previews.toolResults,
        /^## Per-tool result estimates[\s\S]*- result_only:[\s\S]*- big_tool:[\s\S]*## Result: big_tool/,
    );
});

test("custom message breakdown groups by customType, counts once in Messages, and prepends previews", () => {
    const sessionManager = SessionManager.inMemory();
    sessionManager.appendMessage({ role: "user", content: "hello", timestamp: 0 });
    sessionManager.appendCustomMessageEntry(
        "background-shell-notification",
        "shell-1 finished: " + "x".repeat(400),
        true,
    );
    sessionManager.appendCustomMessageEntry(
        "background-shell-notification",
        "shell-2 finished: " + "y".repeat(400),
        true,
    );
    sessionManager.appendCustomMessageEntry("pi-goal:objective", "OBJ-ALPHA", true);

    const result = assertPiEstimate(sessionManager);
    const messages = sessionManager.buildSessionProjection().messages;
    const expectedMessagesTokens = messages
        .filter((message) => message.role !== "system" && message.role !== "toolResult")
        .reduce((sum, message) => sum + estimateTokens(message), 0);

    assert.equal(part(result, "Messages"), expectedMessagesTokens);
    assert.deepEqual(
        result.details.customMessages.map((entry) => [entry.customType, entry.count]),
        [
            ["background-shell-notification", 2],
            ["pi-goal:objective", 1],
        ],
    );
    assert.ok(result.details.customMessages[0]!.tokens > result.details.customMessages[1]!.tokens);

    assert.match(
        result.previews.contextFiles,
        /^## Custom message types \(subset of Messages\)[\s\S]*- background-shell-notification: .* \(2 messages\)[\s\S]*- pi-goal:objective: .* \(1 message\)[\s\S]*## custom \(background-shell-notification\)[\s\S]*## custom \(pi-goal:objective\)/,
    );
});

test("per-tool and custom message breakdowns respect context_edit and compaction", () => {
    const sessionManager = SessionManager.inMemory();
    const activeTool: Tool = {
        name: "read",
        description: "read a file",
        parameters: Type.Object({ path: Type.String() }),
    };
    sessionManager.appendMessage({
        role: "system",
        content: "base",
        timestamp: 0,
        toolsAdded: [activeTool],
    });
    const editedCall = sessionManager.appendMessage(
        assistantToolCalls(1, [{ id: "r1", name: "read", arguments: { path: "a.ts" } }]),
    );
    const editedResult = sessionManager.appendMessage({
        role: "toolResult",
        toolCallId: "r1",
        toolName: "read",
        isError: false,
        content: [{ type: "text", text: "z".repeat(800) }],
        timestamp: 2,
    });
    const omittedShell = sessionManager.appendCustomMessageEntry(
        "background-shell-notification",
        "discarded-shell-output".repeat(40),
        true,
    );
    const keptShell = sessionManager.appendCustomMessageEntry(
        "background-shell-notification",
        "kept-shell-output",
        true,
    );

    sessionManager.appendContextEdit(editedCall, null);
    sessionManager.appendContextEdit(editedResult, {
        content: [{ type: "text", text: "short" }],
    });
    sessionManager.appendContextEdit(omittedShell, null);

    const afterEdit = assertPiEstimate(sessionManager);
    const readAfterEdit = afterEdit.details.tools.find((tool) => tool.name === "read")!;
    assert.equal(readAfterEdit.callCount, 0);
    assert.equal(readAfterEdit.resultCount, 1);
    assert.equal(readAfterEdit.resultTokens, part(afterEdit, "Tool results"));
    assert.deepEqual(
        afterEdit.details.customMessages.map((entry) => [entry.customType, entry.count]),
        [["background-shell-notification", 1]],
    );
    assert.doesNotMatch(afterEdit.previews.contextFiles, /discarded-shell-output/);

    const keptGoal = sessionManager.appendCustomMessageEntry("pi-goal:objective", "KEEP-ME", true);
    sessionManager.appendCompaction("summary", keptGoal, 500);
    assert.ok(keptShell);

    const afterCompact = assertPiEstimate(sessionManager);
    const readAfterCompact = afterCompact.details.tools.find((tool) => tool.name === "read")!;
    assert.equal(readAfterCompact.callCount, 0);
    assert.equal(readAfterCompact.resultCount, 0);
    assert.ok(readAfterCompact.definitionTokens > 0);
    assert.deepEqual(
        afterCompact.details.customMessages.map((entry) => [entry.customType, entry.count]),
        [["pi-goal:objective", 1]],
    );
    assert.doesNotMatch(afterCompact.previews.contextFiles, /kept-shell-output/);
});
