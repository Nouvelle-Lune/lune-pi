import assert from "node:assert/strict";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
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
import { isolateExternalSessions } from "../harness/session-fixtures.ts";

/** Alt+M as a terminal sends it. */
const ALT_M = "\x1bm";
/** Command+Enter as a terminal with the Kitty keyboard protocol sends it. */
const SUPER_ENTER = "\x1b[13;9u";

type Method = (this: unknown, ...args: unknown[]) => unknown;
type Prototype = { setupExtensionShortcuts: Method };
type Shortcut = { handler(ctx: ExtensionContext): Promise<void> | void };

function fakePi() {
    const handlers: (() => unknown)[] = [];
    const shortcuts = new Map<string, Shortcut>();
    const pi = {
        on(name: string, handler: () => unknown) {
            if (name === "session_shutdown") handlers.push(handler);
            return () => undefined;
        },
        registerCommand: () => undefined,
        registerShortcut: (key: string, shortcut: Shortcut) => shortcuts.set(key, shortcut),
    } as unknown as ExtensionAPI;
    const shutdown = async () => {
        for (const handler of handlers.splice(0)) await handler();
    };
    return { pi, shortcuts, shutdown };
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
        queued: [] as string[],
        /** Messages that reached a running turn instead of starting one. */
        steered: [] as string[],
        agent: {},
        sessionManager: SessionManager.inMemory("/tmp"),
        get pendingMessageCount() {
            return session.queued.length;
        },
        getSteeringMessages: () => session.queued,
        getFollowUpMessages: () => [],
        clearQueue: () => ({ steering: session.queued.splice(0), followUp: [] }),
        abort: async () => {
            session.aborts += 1;
        },
        prompt: async (text: string) => {
            session.steered.push(text);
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
    return { mode, session, editor, submitted, warnings, errors, send, press };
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
