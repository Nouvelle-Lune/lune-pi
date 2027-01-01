import assert from "node:assert/strict";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import {
    initTheme,
    InteractiveMode,
    SessionManager,
    type ExtensionAPI,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Container } from "@earendil-works/pi-tui";
import luneCore from "../../src/extension.ts";
import { installSendNow } from "../../src/input/send-now.ts";
import { scopedExtension } from "../../src/resources/scoped-extension.ts";
import { coreSettings } from "../../src/core/settings.ts";
import { createSettingsSandbox } from "../../src/testing/index.ts";
import { createGate, openSession, say, textOf, until } from "../harness/delivery-session.ts";
import { isolateExternalSessions } from "../harness/session-fixtures.ts";

// Pi draws the queued messages with its theme.
initTheme("dark");

/** Alt+M as a terminal sends it. */
const ALT_M = "\x1bm";
/** Command+Enter as a terminal with the Kitty keyboard protocol sends it. */
const SUPER_ENTER = "\x1b[13;9u";

type Method = (this: unknown, ...args: unknown[]) => unknown;
type Prototype = { setupExtensionShortcuts: Method };
type Shortcut = { handler(ctx: ExtensionContext): Promise<void> | void };

type Handler = (event?: unknown) => unknown;

function fakePi() {
    const handlers = new Map<string, Handler[]>();
    const shortcuts = new Map<string, Shortcut>();
    const pi = {
        on(name: string, handler: Handler) {
            handlers.set(name, [...(handlers.get(name) ?? []), handler]);
            return () => undefined;
        },
        registerCommand: () => undefined,
        registerShortcut: (key: string, shortcut: Shortcut) => shortcuts.set(key, shortcut),
    } as unknown as ExtensionAPI;
    /** Runs the handlers of an event and returns the first result that one of them gives. */
    const emit = async (name: string, event: object = {}) => {
        let result: unknown;
        for (const handler of handlers.get(name) ?? []) result ??= await handler(event);
        return result;
    };
    const shutdown = async () => {
        await emit("session_shutdown");
        handlers.clear();
    };
    return { pi, shortcuts, emit, shutdown };
}

/** Only the keys, loaded the way Core's entry loads them. Shut down after the test. */
async function loadSendNow(t: TestContext, interactiveMode: { prototype: object }, keys = "alt+m") {
    const bridge = fakePi();
    t.after(bridge.shutdown);
    await scopedExtension((pi, resources) => {
        installSendNow(pi, resources, { interactiveMode, keys });
    })(bridge.pi);
    return bridge;
}

/** The part of an AgentSession that Pi's abort, queue and submit code reads. */
function fakeSession(busy: boolean) {
    let finish: () => void = () => undefined;
    const idle = new Promise<void>((resolve) => (finish = resolve));
    const session = {
        isIdle: !busy,
        isStreaming: busy,
        isCompacting: false,
        aborts: 0,
        /** Queued steering messages. */
        queued: [] as string[],
        followUps: [] as string[],
        /** Slash commands of extensions, which Pi runs at once instead of queueing. */
        commands: new Set(["/deploy"]),
        isBashRunning: false,
        /** Messages that reached a running turn instead of starting one. */
        steered: [] as string[],
        agent: {},
        sessionManager: SessionManager.inMemory("/tmp"),
        get pendingMessageCount() {
            return session.queued.length + session.followUps.length;
        },
        getSteeringMessages: () => session.queued,
        getFollowUpMessages: () => session.followUps,
        clearQueue: () => ({
            steering: session.queued.splice(0),
            followUp: session.followUps.splice(0),
        }),
        abort: async () => {
            session.aborts += 1;
        },
        prompt: async (text: string, options?: { streamingBehavior?: string }) => {
            session.steered.push(text);
            if (options?.streamingBehavior === "steer" && !session.commands.has(text))
                session.queued.push(text);
        },
        waitForIdle: async () => {
            if (!session.isIdle) await idle;
        },
        /** The aborted run ends, which the test controls. */
        finishRun() {
            session.isIdle = true;
            session.isStreaming = false;
            session.isCompacting = false;
            finish();
        },
    };
    return session;
}

/**
 * Pi's own InteractiveMode without a terminal. Its shortcut setup, key matching, shortcut context,
 * queue restore and submit handler are all real.
 */
async function piMode(t: TestContext, { busy, keys }: { busy: boolean; keys?: string }) {
    const core = await loadSendNow(t, InteractiveMode, keys);
    const submitted: string[] = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    /** Info notifications, which Pi shows as status lines. */
    const notices: string[] = [];
    const bashed: string[] = [];
    const runs: (Promise<void> | void)[] = [];
    const editor = {
        text: "",
        getText: () => editor.text,
        setText: (text: string) => void (editor.text = text),
        addToHistory: () => undefined,
        onSubmit: undefined as ((text: string) => void) | undefined,
        onExtensionShortcut: undefined as ((data: string) => boolean) | undefined,
    };
    const session = fakeSession(busy);
    const mode = Object.assign(Object.create(InteractiveMode.prototype), {
        runtimeHost: { session },
        keybindings: { getEffectiveConfig: () => ({}) },
        defaultEditor: editor,
        editor,
        compactionQueuedMessages: [],
        pendingBashComponents: [],
        pendingMessagesContainer: new Container(),
        chatContainer: new Container(),
        pendingUserInputs: [],
        ui: { requestRender: () => undefined },
        onInputCallback: (text: string) => submitted.push(text),
        showWarning: (message: string) => warnings.push(message),
        showError: (message: string) => errors.push(message),
        getAppKeyDisplay: () => "key",
        showStatus: (message: string) => notices.push(message),
        handleBashCommand: async (command: string) => void bashed.push(command),
        updateEditorBorderColor: () => undefined,
    });
    mode.setupEditorSubmitHandler();
    mode.setupExtensionShortcuts({
        getModelRegistry: () => undefined,
        getShortcuts: () =>
            new Map(
                [...core.shortcuts].map(([key, shortcut]) => [
                    key,
                    {
                        handler: (ctx: ExtensionContext) => {
                            const run = shortcut.handler(ctx);
                            runs.push(run);
                            return run;
                        },
                    },
                ]),
            ),
    });
    /** Whether Pi takes the input for a shortcut. */
    const send = (data: string) => editor.onExtensionShortcut!(data);
    /** Returns the key's work, which stays pending while the agent is stopping. */
    const press = (data = ALT_M) => {
        assert.equal(send(data), true);
        return runs.at(-1);
    };
    /** A press that must not stop the agent. Fails at once, where awaiting it would never end. */
    const pressWithoutAbort = async () => {
        const before = session.aborts;
        const run = press();
        assert.equal(session.aborts, before, "the key stopped the agent");
        await run;
    };
    /** A turn starts, so the model is replying. */
    const startReply = () => core.emit("turn_start");
    const endMessage = (role: string) => core.emit("message_end", { message: { role } });
    /** What the extension answers when the reply's tool is about to run. */
    const callTool = () =>
        core.emit("tool_call", { toolName: "work" }) as Promise<
            { block?: boolean; reason?: string } | undefined
        >;
    /** Pi takes a queued message out of the queue and then starts it. */
    const deliver = async (text: string) => {
        session.queued.splice(session.queued.indexOf(text), 1);
        await core.emit("message_start", { message: { role: "user" } });
    };
    return {
        mode,
        session,
        editor,
        submitted,
        warnings,
        errors,
        notices,
        bashed,
        send,
        press,
        pressWithoutAbort,
        startReply,
        endMessage,
        callTool,
        deliver,
    };
}

test("while the agent works, the run is aborted and the message is submitted once when it is idle", async (t) => {
    const pi = await piMode(t, { busy: true });
    pi.editor.text = "do this instead";

    const run = pi.press();
    const whileStopping = { aborts: pi.session.aborts, submitted: [...pi.submitted] };
    pi.session.finishRun();
    await run;

    assert.deepEqual(whileStopping, { aborts: 1, submitted: [] });
    assert.deepEqual(pi.submitted, ["do this instead"]);
    assert.deepEqual(pi.session.steered, []);
    assert.equal(pi.editor.text, "");
    assert.deepEqual([...pi.warnings, ...pi.errors], []);
});

test("while idle, the message is submitted without an abort", async (t) => {
    const pi = await piMode(t, { busy: false });
    pi.editor.text = "hello";

    await pi.press();

    assert.deepEqual(pi.submitted, ["hello"]);
    assert.equal(pi.session.aborts, 0);
    assert.equal(pi.editor.text, "");
});

test("with nothing typed and nothing queued, a running agent is left alone", async (t) => {
    const pi = await piMode(t, { busy: true });
    pi.editor.text = " \n ";

    await pi.press();

    assert.equal(pi.session.aborts, 0);
    assert.deepEqual(pi.submitted, []);
});

test("with only queued messages, they are moved to the editor by Pi's abort and submitted", async (t) => {
    const pi = await piMode(t, { busy: true });
    pi.session.queued.push("first", "second");

    const run = pi.press();
    pi.session.finishRun();
    await run;

    assert.deepEqual(pi.submitted, ["first\n\nsecond"]);
    assert.deepEqual(pi.session.queued, []);
    assert.equal(pi.editor.text, "");
});

test("while Pi compacts, a message queued for after it is submitted once the compaction is cancelled", async (t) => {
    const pi = await piMode(t, { busy: true });
    pi.session.isStreaming = false;
    pi.session.isCompacting = true;
    // Pi keeps these in its mode, not in the session's queue.
    pi.mode.compactionQueuedMessages.push({ text: "after compacting", mode: "steer" });

    const run = pi.press();
    const whileCompacting = { aborts: pi.session.aborts, submitted: [...pi.submitted] };
    pi.session.finishRun();
    await run;

    assert.deepEqual(whileCompacting, { aborts: 1, submitted: [] });
    assert.deepEqual(pi.submitted, ["after compacting"]);
    assert.deepEqual(pi.mode.compactionQueuedMessages, []);
    assert.equal(pi.editor.text, "");
});

test("pressing again while the agent stops submits once, with what was typed meanwhile", async (t) => {
    const pi = await piMode(t, { busy: true });
    pi.editor.text = "start";

    const first = pi.press();
    pi.editor.text = "start and more";
    await pi.press();
    const whileStopping = [...pi.submitted];
    pi.session.finishRun();
    await first;

    assert.deepEqual(whileStopping, []);
    assert.equal(pi.session.aborts, 1);
    assert.deepEqual(pi.submitted, ["start and more"]);
});

test("a message queued while the run was stopping is submitted too", async (t) => {
    const pi = await piMode(t, { busy: true });
    pi.editor.text = "typed";

    const run = pi.press();
    pi.session.queued.push("queued late");
    pi.session.finishRun();
    await run;

    assert.deepEqual(pi.submitted, ["queued late\n\ntyped"]);
    assert.deepEqual(pi.session.queued, []);
});

test("when another session takes over while stopping, nothing is submitted and the editor is kept", async (t) => {
    const pi = await piMode(t, { busy: true });
    pi.editor.text = "for the old session";

    const run = pi.press();
    pi.mode.runtimeHost.session = fakeSession(false);
    pi.session.finishRun();
    await run;

    assert.deepEqual(pi.submitted, []);
    assert.equal(pi.editor.text, "for the old session");
});

test("while the model replies, the message is queued without an abort and the reply's tools are skipped", async (t) => {
    const pi = await piMode(t, { busy: true });
    await pi.startReply();
    // Neither of these completes the model's reply.
    await pi.endMessage("user");
    await pi.endMessage("toolResult");
    pi.editor.text = "read this first";

    await pi.pressWithoutAbort();
    await pi.endMessage("assistant");
    const first = await pi.callTool();
    const second = await pi.callTool();

    assert.deepEqual(pi.session.queued, ["read this first"]);
    assert.deepEqual([pi.session.aborts, pi.submitted, pi.editor.text], [0, [], ""]);
    assert.equal(first?.block, true);
    assert.ok(first.reason);
    assert.equal(second?.block, true);
    assert.equal(pi.notices.length, 1);
    assert.deepEqual([...pi.warnings, ...pi.errors], []);
});

test("pressing again with an empty editor stops the reply and sends the waiting message as a new run", async (t) => {
    const pi = await piMode(t, { busy: true });
    await pi.startReply();
    pi.editor.text = "urgent";
    await pi.pressWithoutAbort();

    const run = pi.press();
    const whileStopping = { aborts: pi.session.aborts, submitted: [...pi.submitted] };
    pi.session.finishRun();
    await run;

    assert.deepEqual(whileStopping, { aborts: 1, submitted: [] });
    assert.deepEqual(pi.submitted, ["urgent"]);
    assert.deepEqual(pi.session.queued, []);
    assert.equal(pi.editor.text, "");
});

test("pressing again with new text joins it to the waiting message without an abort", async (t) => {
    const pi = await piMode(t, { busy: true });
    await pi.startReply();

    for (const text of ["older", "newer"]) {
        pi.editor.text = text;
        await pi.pressWithoutAbort();
    }

    assert.deepEqual(pi.session.queued, ["older\n\nnewer"]);
    assert.equal(pi.session.aborts, 0);
    assert.equal((await pi.callTool())?.block, true);
});

for (const { typed, expected } of [
    { typed: "typed", expected: "steer me\n\nand later\n\ntyped" },
    { typed: "", expected: "steer me\n\nand later" },
]) {
    test(`while the model replies, messages queued with Enter go along, with "${typed}" typed`, async (t) => {
        const pi = await piMode(t, { busy: true });
        await pi.startReply();
        pi.session.queued.push("steer me");
        pi.session.followUps.push("and later");
        pi.editor.text = typed;

        await pi.pressWithoutAbort();

        assert.deepEqual(pi.session.queued, [expected]);
        assert.deepEqual(pi.session.followUps, []);
        assert.equal(pi.session.aborts, 0);
        assert.equal((await pi.callTool())?.block, true);
    });
}

for (const { text, commands, bashed } of [
    { text: "/deploy", commands: ["/deploy"], bashed: [] },
    { text: "!ls", commands: [], bashed: ["ls"] },
]) {
    test(`while the model replies, "${text}" is submitted alone and no tool is skipped`, async (t) => {
        const pi = await piMode(t, { busy: true });
        await pi.startReply();
        pi.session.queued.push("steer me");
        pi.session.followUps.push("and later");
        pi.editor.text = text;

        await pi.pressWithoutAbort();

        assert.deepEqual(pi.session.steered, commands);
        assert.deepEqual(pi.bashed, bashed);
        assert.deepEqual(pi.session.queued, ["steer me"]);
        assert.deepEqual(pi.session.followUps, ["and later"]);
        assert.equal(await pi.callTool(), undefined);
        assert.deepEqual(pi.notices, []);
        assert.equal(pi.session.aborts, 0);
    });
}

test("a message queued with Enter while the key's shell command runs is not urgent", async (t) => {
    const pi = await piMode(t, { busy: true });
    const command = createGate();
    pi.mode.handleBashCommand = () => command.opened;
    await pi.startReply();
    pi.editor.text = "!make";

    const run = pi.press();
    await pi.editor.onSubmit!("after the tools");
    command.open();
    await run;
    // Lets Pi's submit handler finish, which the key does not wait for.
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(await pi.callTool(), undefined);
    assert.deepEqual(pi.session.queued, ["after the tools"]);
    assert.deepEqual(pi.notices, []);
    assert.equal(pi.session.aborts, 0);
});

test("once the reply is complete, the key aborts the run", async (t) => {
    const pi = await piMode(t, { busy: true });
    await pi.startReply();
    await pi.endMessage("assistant");
    pi.editor.text = "stop that tool";

    const run = pi.press();
    pi.session.finishRun();
    await run;

    assert.equal(pi.session.aborts, 1);
    assert.deepEqual(pi.submitted, ["stop that tool"]);
});

test("a message queued with Enter does not make tools be skipped", async (t) => {
    const pi = await piMode(t, { busy: true });
    await pi.startReply();
    pi.session.queued.push("after the tools");

    assert.equal(await pi.callTool(), undefined);
});

test("after the sent message is delivered, the same text queued with Enter waits for the tools", async (t) => {
    const pi = await piMode(t, { busy: true });
    await pi.startReply();
    pi.editor.text = "again";
    await pi.pressWithoutAbort();

    await pi.deliver("again");
    const afterDelivery = await pi.callTool();
    pi.session.queued.push("again");
    const queuedAgain = await pi.callTool();

    assert.equal(afterDelivery, undefined);
    assert.equal(queuedAgain, undefined);
});

test("once the sent message is taken out of the queue again, no tool is skipped", async (t) => {
    const pi = await piMode(t, { busy: true });
    await pi.startReply();
    pi.editor.text = "never mind";
    await pi.pressWithoutAbort();

    // What Pi's key for editing the queued messages does.
    pi.mode.restoreQueuedMessagesToEditor();

    assert.equal(await pi.callTool(), undefined);
    assert.equal(pi.editor.text, "never mind");
});

test("on a real session, the next request has the complete reply, the skipped tool's result and the message", async (t) => {
    const sendNow = scopedExtension((pi, resources) => {
        installSendNow(pi, resources, { interactiveMode: InteractiveMode, keys: "alt+m" });
    });
    const s = await openSession(t, { before: [sendNow] });
    const editor = {
        text: "",
        getText: () => editor.text,
        setText: (text: string) => void (editor.text = text),
        addToHistory: () => undefined,
        onSubmit: undefined as ((text: string) => void) | undefined,
        onExtensionShortcut: undefined as ((data: string) => boolean) | undefined,
    };
    const notices: string[] = [];
    const errors: string[] = [];
    const mode = Object.assign(Object.create(InteractiveMode.prototype), {
        runtimeHost: { session: s.session },
        keybindings: { getEffectiveConfig: () => ({}) },
        defaultEditor: editor,
        editor,
        compactionQueuedMessages: [],
        pendingBashComponents: [],
        pendingMessagesContainer: new Container(),
        ui: { requestRender: () => undefined },
        showStatus: (message: string) => notices.push(message),
        showWarning: (message: string) => errors.push(message),
        showError: (message: string) => errors.push(message),
        getAppKeyDisplay: () => "key",
    });
    mode.setupEditorSubmitHandler();
    mode.setupExtensionShortcuts(s.session.extensionRunner);
    let toolRuns = 0;
    s.onWork(() => void (toolRuns += 1));
    const reply = createGate();
    s.script(async (options) => {
        // An abort ends the request too, so that a wrongly aborted run fails instead of hanging.
        const aborted = new Promise<void>((resolve) =>
            options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
        );
        await Promise.race([reply.opened, aborted]);
        return fauxAssistantMessage(
            [
                fauxThinking("long thought"),
                fauxText("complete reply"),
                fauxToolCall("work", {} as never),
            ],
            { stopReason: "toolUse" },
        );
    }, say("read it"));

    const done = s.session.prompt("work on it");
    await until(() => s.requests.length === 1, "the request is open");
    editor.text = "do this instead";
    editor.onExtensionShortcut!(ALT_M);
    await until(() => notices.length === 1, "the message is queued");
    reply.open();
    await done;
    await s.settle(2);

    const next = s.requests[1]!.slice(-3);
    assert.deepEqual(
        next.map(({ role }) => role),
        ["assistant", "toolResult", "user"],
    );
    assert.equal(next[0]!.text.trim(), "complete reply");
    assert.match(next[1]!.text, /Not run/);
    assert.equal(next[2]!.text, "do this instead");
    const stored = s.branch().flatMap((entry) => (entry.type === "message" ? [entry.message] : []));
    const replies = stored.filter((message) => message.role === "assistant");
    assert.equal(replies[0]!.stopReason, "toolUse");
    assert.equal(textOf(replies[0]!.content).trim(), "complete reply");
    assert.ok(replies[0]!.content.some((part) => part.type === "thinking"));
    assert.equal(stored.find((message) => message.role === "toolResult")?.isError, true);
    assert.equal(toolRuns, 0);
    assert.deepEqual(errors, []);
});

for (const { keys, sending, ignored } of [
    { keys: "super+enter alt+m", sending: [SUPER_ENTER, ALT_M], ignored: [] },
    { keys: "  super+enter   alt+m  ", sending: [SUPER_ENTER, ALT_M], ignored: [] },
    { keys: "super+enter", sending: [SUPER_ENTER], ignored: [ALT_M] },
    { keys: "alt+m", sending: [ALT_M], ignored: [SUPER_ENTER] },
]) {
    test(`with the keys "${keys}", each of them sends the message and no other does`, async (t) => {
        const pi = await piMode(t, { busy: false, keys });

        for (const data of sending) {
            pi.editor.text = JSON.stringify(data);
            await pi.press(data);
        }
        pi.editor.text = "not sent";
        const taken = ignored.map((data) => pi.send(data));

        const expected = sending.map((data) => JSON.stringify(data));
        assert.deepEqual(pi.submitted, expected);
        assert.deepEqual(
            taken,
            ignored.map(() => false),
        );
        assert.equal(pi.editor.text, "not sent");
    });
}

for (const keys of ["", "   "]) {
    test(`with the keys "${keys}", no shortcut is registered`, async (t) => {
        const core = await loadSendNow(t, { prototype: standIn().prototype }, keys);

        assert.deepEqual([...core.shortcuts.keys()], []);
    });
}

/** Enough of a mode to submit a message, without the method that lists the queued ones. */
const modeWithoutQueueList = {
    session: { waitForIdle: async () => undefined },
    editor: { onSubmit: () => undefined },
};

for (const [name, methods, mode] of [
    ["has no shortcut setup method", {}, undefined],
    ["never set up its shortcuts", { setupExtensionShortcuts: () => undefined }, undefined],
    [
        "cannot list its queued messages",
        { setupExtensionShortcuts: () => undefined },
        modeWithoutQueueList,
    ],
] as const) {
    test(`on a Pi that ${name}, the key warns and neither aborts nor takes the text`, async (t) => {
        const prototype: Partial<Prototype> = { ...methods };
        const core = await loadSendNow(t, { prototype });
        if (mode) prototype.setupExtensionShortcuts!.call(mode);
        const levels: unknown[] = [];
        let aborts = 0;
        let text = "keep me";
        const ctx = {
            isIdle: () => false,
            abort: () => void (aborts += 1),
            ui: {
                notify: (_message: string, level: string) => levels.push(level),
                getEditorText: () => text,
                setEditorText: (value: string) => void (text = value),
            },
        } as unknown as ExtensionContext;

        await core.shortcuts.get("alt+m")!.handler(ctx);

        assert.deepEqual(levels, ["warning"]);
        assert.equal(aborts, 0);
        assert.equal(text, "keep me");
    });
}

/** A Pi prototype that records what reaches its own shortcut setup. */
function standIn() {
    const calls: { self: unknown; args: unknown[] }[] = [];
    const original: Method = function (...args) {
        calls.push({ self: this, args });
    };
    const prototype: Prototype = { setupExtensionShortcuts: original };
    return { calls, original, prototype };
}

test("shutting down gives Pi its own shortcut setup back", async (t) => {
    const pi = standIn();
    const core = await loadSendNow(t, { prototype: pi.prototype });

    await core.shutdown();

    assert.equal(pi.prototype.setupExtensionShortcuts, pi.original);
});

test("shutting down an older load keeps the newer wrapper, which still reaches Pi's method", async (t) => {
    const pi = standIn();
    const older = await loadSendNow(t, { prototype: pi.prototype });
    await loadSendNow(t, { prototype: pi.prototype });
    const newer = pi.prototype.setupExtensionShortcuts;
    const mode = {};

    await older.shutdown();
    pi.prototype.setupExtensionShortcuts.call(mode, "runner");

    assert.equal(pi.prototype.setupExtensionShortcuts, newer);
    assert.deepEqual(pi.calls, [{ self: mode, args: ["runner"] }]);
});

/** Core's whole entry, loaded over the given global settings file. Shut down after the test. */
async function loadCore(t: TestContext, stored?: Record<string, unknown> | string) {
    const sandbox = await createSettingsSandbox({ prefix: "lune-core-send-now-" });
    const bridge = fakePi();
    t.after(async () => {
        await bridge.shutdown();
        await sandbox.dispose();
    });
    isolateExternalSessions(t, path.dirname(sandbox.agentDir));
    if (stored !== undefined) await sandbox.writeStored(coreSettings, "global", stored);
    await luneCore(bridge.pi);
    return bridge;
}

test("Core's entry wraps the shortcut setup of the installed Pi and gives it back", async (t) => {
    const prototype = InteractiveMode.prototype as unknown as Prototype;
    const original = prototype.setupExtensionShortcuts;

    const core = await loadCore(t);
    const wrapped = prototype.setupExtensionShortcuts;
    await core.shutdown();

    assert.equal(typeof original, "function");
    assert.notEqual(wrapped, original);
    assert.equal(prototype.setupExtensionShortcuts, original);
});

const DEFAULT_KEYS = ["alt+m", "super+enter"];
for (const [name, stored, expected] of [
    ["no stored settings", undefined, DEFAULT_KEYS],
    ["stored keys", { $version: 3, sendNowKeys: "f5 ctrl+enter" }, ["ctrl+enter", "f5"]],
    ["stored empty keys", { $version: 3, sendNowKeys: "" }, []],
    ["an invalid stored key", { $version: 3, sendNowKeys: "cmd+enter" }, DEFAULT_KEYS],
    ["a settings file that is not JSON", "{ broken", DEFAULT_KEYS],
] as const) {
    test(`with ${name}, Core's entry loads and registers the matching keys`, async (t) => {
        const core = await loadCore(t, stored);

        const actual = [...core.shortcuts.keys()].sort();

        assert.deepEqual(actual, expected);
    });
}
