import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
    keyText,
    VERSION,
    SessionManager,
    type ExtensionAPI,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { createThemeExtension } from "../src/extension.ts";
import { createPromptEditor } from "../src/ui/prompt-editor.ts";
import { getSettingsPanelRegistry } from "@lune_99/pi-lune-extensions-core/panel/host";
import { createSettingsFixture } from "./harness/settings.ts";

type Handler = (event: unknown, context: ExtensionContext) => unknown;

async function fixture(
    t: TestContext,
    options: { hasUI?: boolean; editor?: unknown; hooks?: boolean } = {},
) {
    const files = await createSettingsFixture(t);
    let current = options.editor;
    const sets: unknown[] = [];
    const ui: Record<string, unknown> = { setHeader() {}, notify() {} };
    if (options.hooks !== false) {
        ui.getEditorComponent = () => current;
        ui.setEditorComponent = (factory: unknown) => {
            sets.push(factory);
            current = factory;
        };
    }
    const ctx = {
        cwd: files.cwd,
        mode: "tui",
        hasUI: options.hasUI ?? true,
        isProjectTrusted: () => true,
        sessionManager: SessionManager.inMemory(files.cwd),
        ui,
    } as unknown as ExtensionContext;
    const handlers = new Map<string, Set<Handler>>();
    const pi = {
        on(name: string, handler: Handler) {
            const set = handlers.get(name) ?? new Set<Handler>();
            handlers.set(name, set);
            set.add(handler);
            return () => set.delete(handler);
        },
        registerCommand() {},
    } as unknown as ExtensionAPI;
    const emit = async (name: string) => {
        for (const handler of [...(handlers.get(name) ?? [])]) await handler({ type: name }, ctx);
    };
    await createThemeExtension({ piVersion: VERSION, keyText })(pi);
    t.after(() => emit("session_shutdown"));
    const section = () =>
        getSettingsPanelRegistry()
            .getSections(ctx.ui)
            .find(({ id }) => id === "core-theme")!;
    return {
        ...files,
        emit,
        sets,
        section,
        current: () => current,
        takeOver: (factory: unknown) => {
            current = factory;
        },
    };
}

test("enabled theme with a UI installs the prompt editor and shutdown removes it", async (t) => {
    const runtime = await fixture(t);
    await runtime.writeScope("global", { enabled: true, mode: "off" });
    await runtime.emit("session_start");
    assert.deepEqual(runtime.sets, [createPromptEditor]);
    await runtime.emit("session_shutdown");
    assert.deepEqual(runtime.sets, [createPromptEditor, undefined]);
});

test("disabling the theme removes the prompt editor", async (t) => {
    const runtime = await fixture(t);
    await runtime.writeScope("global", { enabled: true, mode: "off" });
    await runtime.emit("session_start");
    await runtime.section().fields[0]!.set(false, "global");
    assert.deepEqual(runtime.sets, [createPromptEditor, undefined]);
});

test("an editor owned by another extension is not replaced or cleared", async (t) => {
    const other = () => undefined;
    const runtime = await fixture(t, { editor: other });
    await runtime.writeScope("global", { enabled: true, mode: "off" });
    await runtime.emit("session_start");
    await runtime.emit("session_shutdown");
    assert.deepEqual(runtime.sets, []);
    assert.equal(runtime.current(), other);
});

test("shutdown keeps a factory that replaced ours", async (t) => {
    const runtime = await fixture(t);
    await runtime.writeScope("global", { enabled: true, mode: "off" });
    await runtime.emit("session_start");
    const other = () => undefined;
    // Another extension takes over the slot after our install.
    runtime.takeOver(other);
    await runtime.emit("session_shutdown");
    assert.deepEqual(runtime.sets, [createPromptEditor]);
    assert.equal(runtime.current(), other);
});

test("no editor is installed without hasUI", async (t) => {
    const runtime = await fixture(t, { hasUI: false });
    await runtime.writeScope("global", { enabled: true, mode: "off" });
    await runtime.emit("session_start");
    assert.deepEqual(runtime.sets, []);
});

test("no editor is installed when the theme is off", async (t) => {
    const runtime = await fixture(t);
    await runtime.emit("session_start");
    assert.deepEqual(runtime.sets, []);
});

test("a ui without editor hooks does not break the enabled theme", async (t) => {
    const runtime = await fixture(t, { hooks: false });
    await runtime.writeScope("global", { enabled: true, mode: "off" });
    await runtime.emit("session_start");
    await runtime.emit("session_shutdown");
    assert.deepEqual(runtime.sets, []);
});
