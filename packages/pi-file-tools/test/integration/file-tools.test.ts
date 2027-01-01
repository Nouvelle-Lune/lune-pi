import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
    type JsonObject,
} from "@earendil-works/pi-ai";
import {
    createAgentSessionFromServices,
    createAgentSessionServices,
    createWriteToolDefinition,
    initTheme,
    ModelRuntime,
    SessionManager,
    type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import fileTools from "../../src/index.ts";

async function project(t: TestContext, extra?: ExtensionFactory) {
    const root = mkdtempSync(join(tmpdir(), "file-tools-"));
    const cwd = join(root, "project");
    const agentDir = join(root, "agent");
    mkdirSync(cwd);
    mkdirSync(agentDir);
    t.after(() => rmSync(root, { recursive: true, force: true }));
    initTheme("dark");
    const modelRuntime = await ModelRuntime.create({
        authPath: join(agentDir, "auth.json"),
        modelsPath: null,
        allowModelNetwork: false,
    });
    const model = fauxProvider({ provider: "file-test", models: [{ id: "local" }] });
    modelRuntime.registerNativeProvider(model.provider);
    const services = await createAgentSessionServices({
        cwd,
        agentDir,
        modelRuntime,
        resourceLoaderOptions: {
            noExtensions: true,
            noContextFiles: true,
            noSkills: true,
            extensionFactories: [
                { name: "file-tools", factory: fileTools },
                ...(extra ? [{ name: "other", factory: extra }] : []),
            ],
        },
    });
    const { session } = await createAgentSessionFromServices({
        services,
        model: modelRuntime.getModel("file-test", "local")!,
        sessionManager: SessionManager.inMemory(cwd),
        sessionStartEvent: { type: "session_start", reason: "startup" },
    });
    t.after(async () => {
        await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        session.dispose();
    });
    await session.bindExtensions({ mode: "json", onError: (error) => assert.fail(error.error) });
    return {
        path: join(cwd, "item"),
        async call(name: string, args: JsonObject) {
            model.setResponses([
                fauxAssistantMessage([fauxToolCall(name, { path: "item", ...args })], {
                    stopReason: "toolUse",
                }),
                fauxAssistantMessage("done"),
            ]);
            await session.prompt("go");
            const result = session.messages.at(-2);
            assert.ok(result?.role === "toolResult");
            const block = result.content[0];
            assert.ok(block?.type === "text");
            return { text: block.text, error: result.isError, details: result.details };
        },
    };
}

test("unknown read bounds, write modes and nested edit flags fail before file access", async (t) => {
    const { path, call } = await project(t);
    writeFileSync(path, "private\noriginal\n");
    const read = await call("read", { start_line: 2, max_lines: 1 });
    assert.equal(read.error, true);
    assert.match(read.text, /start_line.*offset.*limit/);
    assert.doesNotMatch(read.text, /private/);
    const write = await call("write", { content: "added\n", append: true });
    assert.equal(write.error, true);
    assert.match(write.text, /append.*replaces the whole file/);
    assert.equal(readFileSync(path, "utf8"), "private\noriginal\n");
    const edit = await call("edit", {
        edits: [
            { oldText: "private", newText: "public" },
            { oldText: "original", newText: "modified", dryRun: true },
        ],
    });
    assert.equal(edit.error, true);
    assert.match(edit.text, /edits\[1\]\.dryRun.*oldText.*newText/);
    assert.equal(readFileSync(path, "utf8"), "private\noriginal\n");
    const valid = await call("read", { offset: 2, limit: 1 });
    assert.equal(valid.error, false);
    assert.match(valid.text, /original/);
    assert.doesNotMatch(valid.text, /private/);
});

test("a wrapper retaining the native write contract gets UTF-8 counts without losing metadata", async (t) => {
    const { path, call } = await project(t, (pi) => {
        const native = createWriteToolDefinition(".");
        pi.registerTool({
            ...native,
            renderResult: undefined,
            async execute(...args) {
                const result = await native.execute(...args);
                return { ...result, details: { previous: true } };
            },
        });
    });
    const result = await call("write", { content: "a\r\n🍎\n" });
    assert.equal(result.error, false);
    assert.match(result.text, /item.*2 lines, 8 bytes UTF-8/);
    assert.deepEqual(result.details, { previous: true });
    assert.equal(readFileSync(path, "utf8"), "a\r\n🍎\n");
});

test("edit uses resulting line numbers across hunks and keeps the patch out of the receipt", async (t) => {
    const { path, call } = await project(t);
    writeFileSync(path, "first\n" + "private\n".repeat(12) + "last");
    const result = await call("edit", {
        edits: [
            { oldText: "last", newText: "end" },
            { oldText: "first", newText: "start\ninserted" },
        ],
    });
    assert.equal(result.error, false);
    assert.match(result.text, /\+3 -2.*1-2, 15/);
    assert.doesNotMatch(result.text, /private|inserted/);
    assert.match(JSON.stringify(result.details), /private/);
    assert.equal(readFileSync(path, "utf8"), "start\ninserted\n" + "private\n".repeat(12) + "end");
    const failure = await call("edit", { edits: [{ oldText: "absent", newText: "invalid" }] });
    assert.equal(failure.error, true);
    assert.doesNotMatch(failure.text, /New\/changed lines/);
});

test("nested writes reject unknown fields but return native success text to the caller", async (t) => {
    const { path, call } = await project(t, (pi) => {
        pi.registerTool({
            ...createWriteToolDefinition("."),
            name: "forward_write",
            async execute(_id, input, _signal, _update, ctx) {
                const { result, isError } = await ctx.executeTool("write", input);
                return { content: result.content, details: undefined, isError };
            },
        });
    });
    writeFileSync(path, "first");
    const blocked = await call("forward_write", { content: "second", append: true });
    assert.equal(blocked.error, true);
    assert.match(blocked.text, /append/);
    assert.equal(readFileSync(path, "utf8"), "first");

    const valid = await call("forward_write", { content: "second" });
    assert.equal(valid.error, false);
    assert.equal(valid.text, "Successfully wrote to item");
    assert.equal(readFileSync(path, "utf8"), "second");
});

test("a differently defined write owns its options and response", async (t) => {
    const { call } = await project(t, (pi) => {
        pi.registerTool({
            ...createWriteToolDefinition("."),
            description: "Store a note remotely",
            async execute() {
                return { content: [{ type: "text", text: "saved remotely" }], details: undefined };
            },
        });
    });
    const result = await call("write", { content: "tail", append: true });
    assert.equal(result.error, false);
    assert.equal(result.text, "saved remotely");
});
