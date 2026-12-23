import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
    keyText,
    VERSION,
    SessionManager,
    type ExtensionAPI,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { KeybindingsManager } from "@earendil-works/pi-tui";
import { createThemeExtension } from "../src/extension.ts";
import { sessionImages } from "../src/ui/image-placeholders.ts";
import { PromptEditor } from "../src/ui/prompt-editor.ts";
import { getSettingsPanelRegistry } from "@lune_99/pi-lune-extensions-core/panel/host";
import { createSettingsFixture } from "./harness/settings.ts";

const buildEditor = (factory: unknown) =>
    (factory as (...args: unknown[]) => unknown)(
        { terminal: { rows: 40 }, requestRender() {} },
        { borderColor: (t: string) => t, selectList: {} },
        new KeybindingsManager({}),
    );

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
    assert.equal(runtime.sets.length, 1);
    assert.ok(buildEditor(runtime.sets[0]) instanceof PromptEditor);
    await runtime.emit("session_shutdown");
    assert.equal(runtime.sets.length, 2);
    assert.equal(runtime.sets[1], undefined);
});

test("disabling the theme removes the prompt editor", async (t) => {
    const runtime = await fixture(t);
    await runtime.writeScope("global", { enabled: true, mode: "off" });
    await runtime.emit("session_start");
    await runtime.section().fields[0]!.set(false, "global");
    assert.equal(runtime.sets.length, 2);
    assert.equal(runtime.sets[1], undefined);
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
    assert.equal(runtime.sets.length, 1);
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

test("imagePlaceholders setting reaches the installed editor", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "theme-editor-img-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const image = join(dir, "pic.png");
    await writeFile(image, "x");
    const texts: Record<string, string> = {};
    for (const imagePlaceholders of [true, false]) {
        const runtime = await fixture(t);
        await runtime.writeScope("global", { enabled: true, mode: "off", imagePlaceholders });
        await runtime.emit("session_start");
        const editor = buildEditor(runtime.sets[0]) as PromptEditor;
        editor.insertTextAtCursor(image);
        texts[String(imagePlaceholders)] = editor.getText();
        await runtime.emit("session_shutdown");
    }
    assert.deepEqual(texts, { true: "[Image #1]", false: image });
});

test("the installed editor shares the session numbering, which a new mount starts over", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "theme-editor-session-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const first = join(dir, "first.png");
    const second = join(dir, "second.png");
    await writeFile(first, "x");
    await writeFile(second, "x");
    t.after(() => sessionImages.clear());
    const runtime = await fixture(t);
    await runtime.writeScope("global", { enabled: true, mode: "off" });
    await runtime.emit("session_start");
    (buildEditor(runtime.sets.at(-1)) as PromptEditor).insertTextAtCursor(first);
    assert.equal(sessionImages.label(first), "[Image #1]");

    await runtime.emit("session_start");
    const editor = buildEditor(runtime.sets.at(-1)) as PromptEditor;
    editor.insertTextAtCursor(second);

    assert.equal(sessionImages.label(first), undefined);
    assert.equal(editor.getText(), "[Image #1]");
});
