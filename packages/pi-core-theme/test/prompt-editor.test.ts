import assert from "node:assert/strict";
import { test } from "node:test";
import { CustomEditor, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager } from "@earendil-works/pi-tui";
import { createPromptEditor, installPromptEditor, PromptEditor } from "../src/ui/prompt-editor.ts";

const id = (text: string) => text;
// Visible marker so the arrow's use of borderColor can be asserted.
const theme = {
    borderColor: (text: string) => `<${text}>`,
    selectList: {
        selectedPrefix: id,
        selectedText: id,
        description: id,
        scrollInfo: id,
        noMatch: id,
    },
};
const tui = { terminal: { rows: 40 }, requestRender() {} };
const keybindings = new KeybindingsManager({}) as unknown as ConstructorParameters<
    typeof CustomEditor
>[2];
type Args = ConstructorParameters<typeof CustomEditor>;

function build<T extends CustomEditor>(
    Ctor: new (...args: Args) => T,
    paddingX: number | undefined,
    text: string,
) {
    const options = paddingX === undefined ? {} : { paddingX };
    const editor = new Ctor(tui as never, theme as never, keybindings, options);
    editor.setText(text);
    return editor;
}

const TEXT = "hello\nworld";
// Strip ANSI escapes, including the cursor marker Pi emits.
const plain = (line: string) => line.replace(/\x1b\[[0-9;]*m/g, "");

test("render replaces column 0 of the first content line with the themed arrow only", () => {
    const actual = build(PromptEditor, 2, TEXT).render(20);
    const base = build(CustomEditor, 2, TEXT).render(20);
    assert.equal(actual.length, base.length);
    assert.ok(actual[1]!.startsWith("<❯>"));
    assert.equal(actual[1], "<❯>" + base[1]!.slice(1));
    // Everything except line 1 (borders, later content lines) is untouched.
    for (let i = 0; i < actual.length; i++) if (i !== 1) assert.equal(actual[i], base[i]);
});

test("text starts at column 2 after the arrow and a space", () => {
    const line = plain(build(PromptEditor, 2, TEXT).render(20)[1]!);
    assert.match(line, /^<❯> hello/);
});

test("autocomplete rows and the bottom border match a plain editor", () => {
    const actual = build(PromptEditor, 2, TEXT).render(20);
    const base = build(CustomEditor, 2, TEXT).render(20);
    assert.equal(actual.at(-1), base.at(-1));
    assert.deepEqual(actual.slice(2), base.slice(2));
    assert.equal(actual[0], base[0]);
});

for (const paddingX of [undefined, 0, 1]) {
    test(`constructor padding ${String(paddingX)} is raised to 2`, () => {
        assert.equal(build(PromptEditor, paddingX, TEXT).getPaddingX(), 2);
    });
}

for (const padding of [0, 1, Number.NaN]) {
    test(`setPaddingX(${padding}) clamps to 2`, () => {
        const editor = build(PromptEditor, 2, TEXT);
        editor.setPaddingX(padding);
        assert.equal(editor.getPaddingX(), 2);
    });
}

test("larger padding is kept with the arrow in column 0 and text at column 4", () => {
    const editor = build(PromptEditor, 4, TEXT);
    assert.equal(editor.getPaddingX(), 4);
    editor.setPaddingX(5);
    editor.setPaddingX(4);
    assert.equal(editor.getPaddingX(), 4);
    const line = plain(editor.render(30)[1]!);
    assert.match(line, /^<❯> {3}hello/);
});

for (const width of [1, 2, 3, 4]) {
    test(`width ${width} draws no arrow, does not throw and keeps line widths`, () => {
        const lines = build(PromptEditor, 2, TEXT).render(width);
        const base = build(CustomEditor, 2, TEXT).render(width);
        assert.deepEqual(lines, base);
        assert.ok(!lines.some((line) => line.includes("❯")));
    });
}

test("createPromptEditor builds a PromptEditor", () => {
    const editor = createPromptEditor(tui as never, theme as never, keybindings);
    assert.ok(editor instanceof PromptEditor);
    assert.equal(editor.getPaddingX(), 2);
});

function fakeUi(initial?: unknown) {
    let current = initial;
    const sets: unknown[] = [];
    const ui = {
        getEditorComponent: () => current,
        setEditorComponent(factory: unknown) {
            sets.push(factory);
            current = factory;
        },
    };
    return { ui: ui as unknown as ExtensionContext["ui"], sets, current: () => current };
}

test("installPromptEditor installs once and its release removes only its own factory", () => {
    const fake = fakeUi();
    const release = installPromptEditor(fake.ui)!;
    assert.equal(fake.current(), createPromptEditor);
    release();
    assert.deepEqual(fake.sets, [createPromptEditor, undefined]);
});

test("installPromptEditor leaves another extension's editor alone", () => {
    const other = () => undefined;
    const fake = fakeUi(other);
    assert.equal(installPromptEditor(fake.ui), undefined);
    assert.deepEqual(fake.sets, []);
});

test("release does not clear a factory installed afterwards by someone else", () => {
    const fake = fakeUi();
    const release = installPromptEditor(fake.ui)!;
    const other = () => undefined;
    fake.ui.setEditorComponent(other as never);
    release();
    assert.equal(fake.current(), other);
});

test("installPromptEditor does nothing when the ui lacks editor hooks", () => {
    assert.equal(installPromptEditor({} as never), undefined);
    assert.equal(installPromptEditor({ getEditorComponent: () => undefined } as never), undefined);
});
