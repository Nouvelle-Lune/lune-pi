import assert from "node:assert/strict";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
    initTheme,
    InteractiveMode,
    SessionManager,
    SettingsManager,
    type ExtensionAPI,
    type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { Container, stripTerminalSequences } from "@earendil-works/pi-tui";
import { coreSettings } from "../../src/core/settings.ts";
import luneCore from "../../src/extension.ts";
import { installCompactedMessages } from "../../src/history/compacted-messages.ts";
import { scopedExtension } from "../../src/resources/scoped-extension.ts";
import { bindSettings } from "../../src/settings/binding.ts";
import { createSettingsSandbox, type SettingsSandbox } from "../../src/testing/index.ts";
import { isolateExternalSessions } from "../harness/session-fixtures.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;
type Method = (this: unknown, ...args: unknown[]) => unknown;
type Prototype = Record<
    "renderSessionEntries" | "renderKeptEntriesBelowNotice" | "rebuildChatFromMessages",
    Method
>;

const TOKENS_BEFORE = 1234;

async function createSandbox(t: TestContext) {
    const sandbox = await createSettingsSandbox({ prefix: "lune-core-compacted-" });
    const cleanups: (() => Promise<unknown>)[] = [];
    // Sessions shut down while their settings folders still exist.
    t.after(async () => {
        for (const cleanup of cleanups.reverse()) await cleanup();
        await sandbox.dispose();
    });
    return { sandbox, cleanups };
}

type Sandbox = Awaited<ReturnType<typeof createSandbox>>;

async function setShown(sandbox: SettingsSandbox, value: boolean) {
    const { settings } = await sandbox.acquire(coreSettings);
    await settings.set("showCompactedMessages", value);
}

/** One loaded extension and the context of its only session. */
async function loadExtension(
    { sandbox, cleanups }: Sandbox,
    factory: (pi: ExtensionAPI) => Promise<void>,
    sessionManager: SessionManager,
    mode = "tui",
) {
    const handlers = new Map<string, Handler[]>();
    const notices: string[] = [];
    const state = { idle: true };
    const ctx = {
        mode,
        hasUI: true,
        cwd: sandbox.cwd,
        isProjectTrusted: () => true,
        isIdle: () => state.idle,
        ui: {
            notify: (_message: string, level: string) => notices.push(level),
            setEditorText: () => undefined,
            addAutocompleteProvider: () => undefined,
        },
        sessionManager,
    };
    await factory({
        on(name: string, handler: Handler) {
            handlers.set(name, [...(handlers.get(name) ?? []), handler]);
            return () =>
                handlers.set(
                    name,
                    (handlers.get(name) ?? []).filter((each) => each !== handler),
                );
        },
        registerCommand: () => undefined,
        registerShortcut: () => undefined,
    } as unknown as ExtensionAPI);
    const emit = async (type: string) => {
        for (const handler of handlers.get(type) ?? []) await handler({ type }, ctx);
    };
    const shutdown = () => emit("session_shutdown");
    cleanups.push(shutdown);
    return {
        notices,
        state,
        start: () => emit("session_start"),
        settle: () => emit("agent_settled"),
        shutdown,
    };
}

/** Only the chat change and its settings binding, wired as Core's entry wires them. */
const chatExtension = (interactiveMode: { prototype: object }, initial: boolean) =>
    scopedExtension((pi, resources) => {
        const settings = resources.use(bindSettings(pi, coreSettings));
        installCompactedMessages(pi, resources, { interactiveMode, settings, initial });
    });

const user = (session: SessionManager, text: string) =>
    session.appendMessage({ role: "user", content: text, timestamp: Date.now() });
const answer = (session: SessionManager, text: string) =>
    session.appendMessage(fauxAssistantMessage(text));

/** Two compactions, so the branch has an older one. Every visible text carries one marker. */
function compactedSession(cwd: string) {
    const session = SessionManager.inMemory(cwd);
    user(session, "marker-a1");
    answer(session, "marker-a2");
    const firstKept = user(session, "marker-a3");
    session.appendCompaction("marker-sum1", firstKept, TOKENS_BEFORE);
    user(session, "marker-a4");
    const secondKept = answer(session, "marker-a5");
    session.appendCompaction("marker-sum2", secondKept, TOKENS_BEFORE);
    return session;
}

const WHOLE_HISTORY = [
    "marker-a1",
    "marker-a2",
    "marker-a3",
    "marker-sum1",
    "marker-a4",
    "marker-a5",
    "marker-sum2",
];

function plainSession(cwd: string) {
    const session = SessionManager.inMemory(cwd);
    user(session, "marker-a1");
    answer(session, "marker-a2");
    return session;
}

/** A stand-in for Pi's mode that records what reaches Pi's own methods. */
function standIn(sessionManager: SessionManager) {
    const calls = {
        render: [] as { entries: SessionEntry[]; options: unknown }[],
        kept: [] as { entries: SessionEntry[]; tokensBefore: number }[],
        rebuild: 0,
    };
    const prototype = {
        renderSessionEntries(entries: SessionEntry[], options?: object) {
            calls.render.push({ entries, options });
        },
        renderKeptEntriesBelowNotice(entries: SessionEntry[], tokensBefore: number) {
            calls.kept.push({ entries, tokensBefore });
        },
        rebuildChatFromMessages() {
            calls.rebuild += 1;
            this.renderSessionEntries(sessionManager.buildContextEntries());
        },
    };
    const pristine = { ...prototype };
    const mode = Object.assign(Object.create(prototype) as typeof prototype, { sessionManager });
    const draw = () => mode.renderSessionEntries(sessionManager.buildContextEntries());
    return { calls, prototype, pristine, mode, draw, interactiveMode: { prototype } };
}

const ids = (entries: readonly SessionEntry[]) => entries.map((entry) => entry.id);

/** Pi's real prototype, restored after the test, with counters below Core's wrappers. */
function realPrototype(t: TestContext) {
    initTheme("dark");
    const prototype = InteractiveMode.prototype as unknown as Prototype;
    const pristine = {
        renderSessionEntries: prototype.renderSessionEntries,
        renderKeptEntriesBelowNotice: prototype.renderKeptEntriesBelowNotice,
        rebuildChatFromMessages: prototype.rebuildChatFromMessages,
    };
    t.after(() => {
        Object.assign(prototype, pristine);
    });
    const calls = { notice: 0, rebuild: 0 };
    prototype.renderKeptEntriesBelowNotice = function (...args) {
        calls.notice += 1;
        return pristine.renderKeptEntriesBelowNotice.apply(this, args);
    };
    prototype.rebuildChatFromMessages = function (...args) {
        calls.rebuild += 1;
        return pristine.rebuildChatFromMessages.apply(this, args);
    };
    return { calls };
}

/** A Pi mode without a terminal: only what its drawing and event code reads is supplied. */
function realMode(sessionManager: SessionManager) {
    const chatContainer = new Container();
    const mode = Object.assign(Object.create(InteractiveMode.prototype), {
        runtimeHost: {
            session: {
                sessionManager,
                settingsManager: SettingsManager.inMemory(),
                extensionRunner: {
                    getMessageRenderer: () => undefined,
                    getEntryRenderer: () => undefined,
                    getMarkdownTransformers: () => [],
                },
                modelRuntime: {},
                retryAttempt: 0,
            },
        },
        chatContainer,
        pendingTools: new Map(),
        entriesRenderedByBoundaryCompaction: new Set(),
        renderer: {},
        ui: { requestRender: () => undefined },
        footer: { invalidate: () => undefined },
        editor: { addToHistory: () => undefined },
        programStatus: { handleEvent: () => undefined },
        isInitialized: true,
        toolOutputExpanded: true,
        outputPad: 0,
        getMarkdownTransformers: () => [],
        updateEditorBorderColor: () => undefined,
        clearStatusIndicator: () => undefined,
        flushCompactionQueue: async () => undefined,
    });
    const shown = () =>
        stripTerminalSequences(chatContainer.render(100).join("\n")).match(/marker-\w+/g) ?? [];
    const compactionEnd = () =>
        mode.handleEvent({
            type: "compaction_end",
            reason: "manual",
            result: { summary: "marker-sum2", tokensBefore: TOKENS_BEFORE },
            aborted: false,
            willRetry: false,
        });
    const compactionAppended = () =>
        mode.handleEvent({
            type: "entry_appended",
            entry: sessionManager.getBranch().findLast((entry) => entry.type === "compaction"),
        });
    return {
        draw: () => mode.renderInitialMessages() as void,
        rebuild: () => mode.rebuildChatFromMessages() as void,
        shown,
        compactionEnd,
        compactionAppended,
    };
}

test("with the setting off, Pi's methods receive exactly the entries, options and token count Pi passed", async (t) => {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const pi = standIn(session);
    const core = await loadExtension(env, chatExtension(pi.interactiveMode, false), session);
    await core.start();
    const entries = session.buildContextEntries();
    const options = { updateFooter: true };

    pi.mode.renderSessionEntries(entries, options);
    pi.mode.renderKeptEntriesBelowNotice(entries, TOKENS_BEFORE);

    assert.equal(pi.calls.render.length, 1);
    assert.equal(pi.calls.render[0]!.entries, entries);
    assert.equal(pi.calls.render[0]!.options, options);
    assert.equal(pi.calls.kept.length, 1);
    assert.equal(pi.calls.kept[0]!.entries, entries);
    assert.equal(pi.calls.kept[0]!.tokensBefore, TOKENS_BEFORE);
});

test("with the setting on, a full draw gets the whole branch in order and unchanged options", async (t) => {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const pi = standIn(session);
    await loadExtension(env, chatExtension(pi.interactiveMode, true), session);
    const options = { updateFooter: true, populateHistory: true };

    pi.mode.renderSessionEntries(session.buildContextEntries(), options);

    assert.deepEqual(ids(pi.calls.render[0]!.entries), ids(session.getBranch()));
    assert.equal(pi.calls.render[0]!.options, options);
});

test("with the setting on, partial draws and a list starting with an older compaction are left alone", async (t) => {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const pi = standIn(session);
    await loadExtension(env, chatExtension(pi.interactiveMode, true), session);
    const branch = session.getBranch();
    const older = branch.findIndex((entry) => entry.type === "compaction");
    const partials = [branch.slice(-2, -1), branch.slice(older), []];

    for (const entries of partials) pi.mode.renderSessionEntries(entries);

    assert.equal(pi.calls.render.length, partials.length);
    for (const [index, entries] of partials.entries())
        assert.equal(pi.calls.render[index]!.entries, entries);
});

test("with the setting on, a branch without a compaction is drawn as Pi passed it", async (t) => {
    const env = await createSandbox(t);
    const session = plainSession(env.sandbox.cwd);
    const pi = standIn(session);
    await loadExtension(env, chatExtension(pi.interactiveMode, true), session);
    const entries = session.buildContextEntries();

    pi.mode.renderSessionEntries(entries);

    assert.equal(pi.calls.render[0]!.entries, entries);
});

test("Pi's own drawing shows only what the compaction kept while the setting is off", async (t) => {
    const env = await createSandbox(t);
    const pi = realPrototype(t);
    const session = compactedSession(env.sandbox.cwd);
    const chat = realMode(session);
    const core = await loadExtension(env, chatExtension(InteractiveMode, false), session);
    await core.start();

    chat.draw();
    const full = chat.shown();
    await chat.compactionEnd();
    const live = chat.shown();

    assert.deepEqual(full, ["marker-sum2", "marker-a5"]);
    assert.deepEqual(live, ["marker-a5", "marker-sum2"]);
    assert.equal(pi.calls.notice, 1);
});

test("Pi's full draw, rebuild and resume show every message and compaction once in chronological order", async (t) => {
    const env = await createSandbox(t);
    realPrototype(t);
    const session = compactedSession(env.sandbox.cwd);
    user(session, "marker-a6");
    const chat = realMode(session);
    await setShown(env.sandbox, true);
    const core = await loadExtension(env, chatExtension(InteractiveMode, true), session);
    await core.start();
    const expected = [...WHOLE_HISTORY, "marker-a6"];

    chat.draw();
    const initial = chat.shown();
    chat.rebuild();
    const rebuilt = chat.shown();

    assert.deepEqual(initial, expected);
    assert.deepEqual(rebuilt, expected);
});

test("Pi's compaction_end draws replaced, kept and later entries once each without Pi's notice", async (t) => {
    const env = await createSandbox(t);
    const pi = realPrototype(t);
    const session = compactedSession(env.sandbox.cwd);
    // Appended after the compaction, so it is in the list Pi passes as kept.
    user(session, "marker-a6");
    const chat = realMode(session);
    await loadExtension(env, chatExtension(InteractiveMode, true), session);

    await chat.compactionEnd();

    // Pi appends the new summary below everything it asked to have drawn.
    const expected = [...WHOLE_HISTORY.slice(0, -1), "marker-a6", "marker-sum2"];
    assert.deepEqual(chat.shown(), expected);
    assert.equal(pi.calls.notice, 0);
});

test("Pi's appended compaction entry draws the whole history once in chronological order", async (t) => {
    const env = await createSandbox(t);
    const pi = realPrototype(t);
    const session = compactedSession(env.sandbox.cwd);
    user(session, "marker-a6");
    const chat = realMode(session);
    await loadExtension(env, chatExtension(InteractiveMode, true), session);

    await chat.compactionAppended();

    assert.deepEqual(chat.shown(), [...WHOLE_HISTORY, "marker-a6"]);
    assert.equal(pi.calls.notice, 0);
});

test("Core's entry applies the stored setting to Pi's chat before and after the session starts", async (t) => {
    const env = await createSandbox(t);
    isolateExternalSessions(t, path.dirname(env.sandbox.agentDir));
    const pi = realPrototype(t);
    const session = compactedSession(env.sandbox.cwd);
    const chat = realMode(session);
    await setShown(env.sandbox, true);
    const core = await loadExtension(env, luneCore, session);

    chat.draw();
    const resumed = chat.shown();
    await core.start();
    const redraws = pi.calls.rebuild;
    await setShown(env.sandbox, false);
    const hidden = chat.shown();

    assert.deepEqual(resumed, WHOLE_HISTORY);
    assert.equal(redraws, 0);
    assert.deepEqual(hidden, ["marker-sum2", "marker-a5"]);
});

test("unreadable global settings do not stop Core from loading and leave compacted messages hidden", async (t) => {
    const env = await createSandbox(t);
    isolateExternalSessions(t, path.dirname(env.sandbox.agentDir));
    realPrototype(t);
    const session = compactedSession(env.sandbox.cwd);
    const chat = realMode(session);
    await env.sandbox.writeStored(coreSettings, "global", "{ not json");

    await loadExtension(env, luneCore, session);
    chat.draw();

    assert.deepEqual(chat.shown(), ["marker-sum2", "marker-a5"]);
});

for (const initial of [false, true]) {
    test(`a session whose value equals the initial ${initial} is not redrawn`, async (t) => {
        const env = await createSandbox(t);
        const session = compactedSession(env.sandbox.cwd);
        const pi = standIn(session);
        await setShown(env.sandbox, initial);
        const core = await loadExtension(env, chatExtension(pi.interactiveMode, initial), session);
        pi.draw();

        await core.start();

        assert.equal(pi.calls.rebuild, 0);
        assert.equal(pi.calls.render.length, 1);
    });
}

test("a project value that differs from the initial one redraws when the session starts", async (t) => {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const pi = standIn(session);
    await env.sandbox.writeStored(coreSettings, "project", {
        $version: 3,
        showCompactedMessages: false,
    });
    const core = await loadExtension(env, chatExtension(pi.interactiveMode, true), session);
    pi.draw();

    await core.start();

    assert.equal(pi.calls.rebuild, 1);
    assert.deepEqual(ids(pi.calls.render.at(-1)!.entries), ids(session.buildContextEntries()));
});

test("changing the setting while idle redraws Pi's chat at once in both directions", async (t) => {
    const env = await createSandbox(t);
    const pi = realPrototype(t);
    const session = compactedSession(env.sandbox.cwd);
    const chat = realMode(session);
    const core = await loadExtension(env, chatExtension(InteractiveMode, false), session);
    await core.start();
    chat.draw();

    await setShown(env.sandbox, true);
    const on = { shown: chat.shown(), rebuilds: pi.calls.rebuild };
    await setShown(env.sandbox, false);
    const off = { shown: chat.shown(), rebuilds: pi.calls.rebuild };

    assert.deepEqual(on, { shown: WHOLE_HISTORY, rebuilds: 1 });
    assert.deepEqual(off, { shown: ["marker-sum2", "marker-a5"], rebuilds: 2 });
});

test("changing the setting does not redraw a branch without a compaction", async (t) => {
    const env = await createSandbox(t);
    const session = plainSession(env.sandbox.cwd);
    const pi = standIn(session);
    const core = await loadExtension(env, chatExtension(pi.interactiveMode, false), session);
    await core.start();
    pi.draw();

    await setShown(env.sandbox, true);
    await setShown(env.sandbox, false);

    assert.equal(pi.calls.rebuild, 0);
});

/** A started, drawn session that is running a turn. */
async function busySession(t: TestContext) {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const pi = standIn(session);
    const core = await loadExtension(env, chatExtension(pi.interactiveMode, false), session);
    await core.start();
    pi.draw();
    core.state.idle = false;
    await setShown(env.sandbox, true);
    return { pi, core };
}

test("a change during a run redraws exactly once, one tick after the agent settles", async (t) => {
    const { pi, core } = await busySession(t);
    const whileBusy = pi.calls.rebuild;
    core.state.idle = true;

    await core.settle();
    const atSettle = pi.calls.rebuild;
    await setImmediate();
    const afterTick = pi.calls.rebuild;
    await core.settle();
    await setImmediate();

    assert.equal(whileBusy, 0);
    assert.equal(atSettle, 0);
    assert.equal(afterTick, 1);
    assert.equal(pi.calls.rebuild, 1);
});

test("a redraw that finds a new run active waits for the next settle", async (t) => {
    const { pi, core } = await busySession(t);
    core.state.idle = true;
    await core.settle();
    core.state.idle = false;
    await setImmediate();
    const duringNewRun = pi.calls.rebuild;

    core.state.idle = true;
    await core.settle();
    await setImmediate();

    assert.equal(duringNewRun, 0);
    assert.equal(pi.calls.rebuild, 1);
});

test("a deferred redraw does nothing once the extension is disposed", async (t) => {
    const { pi, core } = await busySession(t);
    core.state.idle = true;
    await core.settle();

    await core.shutdown();
    await setImmediate();

    assert.equal(pi.calls.rebuild, 0);
});

test("a session outside the TUI gets Pi's own methods back", async (t) => {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const pi = standIn(session);
    const core = await loadExtension(env, chatExtension(pi.interactiveMode, true), session, "rpc");

    await core.start();

    assert.deepEqual({ ...pi.prototype }, pi.pristine);
});

test("disposing the extension restores Pi's methods", async (t) => {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const pi = standIn(session);
    const core = await loadExtension(env, chatExtension(pi.interactiveMode, true), session);
    await core.start();

    await core.shutdown();

    assert.deepEqual({ ...pi.prototype }, pi.pristine);
});

test("when the first of two loads is disposed first, only the second still changes the chat", async (t) => {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const pi = standIn(session);
    const first = await loadExtension(env, chatExtension(pi.interactiveMode, true), session);
    const second = await loadExtension(env, chatExtension(pi.interactiveMode, false), session);
    await first.shutdown();
    const entries = session.buildContextEntries();

    // The second load is off, so anything changed here would come from the disposed first one.
    pi.mode.renderSessionEntries(entries);
    pi.mode.renderKeptEntriesBelowNotice(entries, TOKENS_BEFORE);
    const disposedRender = pi.calls.render.at(-1)!.entries;
    const disposedKept = pi.calls.kept.at(-1)?.entries;
    await setShown(env.sandbox, true);
    await second.start();
    pi.mode.renderSessionEntries(entries);

    assert.equal(disposedRender, entries);
    assert.equal(disposedKept, entries);
    assert.deepEqual(ids(pi.calls.render.at(-1)!.entries), ids(session.getBranch()));
});

test("enabling the setting on a Pi without these methods warns and changes nothing", async (t) => {
    const env = await createSandbox(t);
    const session = compactedSession(env.sandbox.cwd);
    const interactiveMode = { prototype: {} };
    const core = await loadExtension(env, chatExtension(interactiveMode, false), session);
    await core.start();

    await setShown(env.sandbox, true);

    assert.deepEqual(core.notices, ["warning"]);
    assert.deepEqual(interactiveMode.prototype, {});
});
