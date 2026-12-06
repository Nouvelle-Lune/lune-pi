import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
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

// PromptEditor with the image collapse switched on, so it builds like a plain CustomEditor.
class CollapsingEditor extends PromptEditor {
    constructor(...args: Args) {
        super(() => true, ...args);
    }
}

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
    const actual = build(CollapsingEditor, 2, TEXT).render(20);
    const base = build(CustomEditor, 2, TEXT).render(20);
    assert.equal(actual.length, base.length);
    assert.ok(actual[1]!.startsWith("<❯>"));
    assert.equal(actual[1], "<❯>" + base[1]!.slice(1));
    // Everything except line 1 (borders, later content lines) is untouched.
    for (let i = 0; i < actual.length; i++) if (i !== 1) assert.equal(actual[i], base[i]);
});

test("text starts at column 2 after the arrow and a space", () => {
    const line = plain(build(CollapsingEditor, 2, TEXT).render(20)[1]!);
    assert.match(line, /^<❯> hello/);
});

test("autocomplete rows and the bottom border match a plain editor", () => {
    const actual = build(CollapsingEditor, 2, TEXT).render(20);
    const base = build(CustomEditor, 2, TEXT).render(20);
    assert.equal(actual.at(-1), base.at(-1));
    assert.deepEqual(actual.slice(2), base.slice(2));
    assert.equal(actual[0], base[0]);
});

for (const paddingX of [undefined, 0, 1]) {
    test(`constructor padding ${String(paddingX)} is raised to 2`, () => {
        assert.equal(build(CollapsingEditor, paddingX, TEXT).getPaddingX(), 2);
    });
}

for (const padding of [0, 1, Number.NaN]) {
    test(`setPaddingX(${padding}) clamps to 2`, () => {
        const editor = build(CollapsingEditor, 2, TEXT);
        editor.setPaddingX(padding);
        assert.equal(editor.getPaddingX(), 2);
    });
}

test("larger padding is kept with the arrow in column 0 and text at column 4", () => {
    const editor = build(CollapsingEditor, 4, TEXT);
    assert.equal(editor.getPaddingX(), 4);
    editor.setPaddingX(5);
    editor.setPaddingX(4);
    assert.equal(editor.getPaddingX(), 4);
    const line = plain(editor.render(30)[1]!);
    assert.match(line, /^<❯> {3}hello/);
});

for (const width of [1, 2, 3, 4]) {
    test(`width ${width} draws no arrow, does not throw and keeps line widths`, () => {
        const lines = build(CollapsingEditor, 2, TEXT).render(width);
        const base = build(CustomEditor, 2, TEXT).render(width);
        assert.deepEqual(lines, base);
        assert.ok(!lines.some((line) => line.includes("❯")));
    });
}

test("createPromptEditor builds a PromptEditor", () => {
    const factory = createPromptEditor(() => true);
    const editor = factory(tui as never, theme as never, keybindings);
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

test("installPromptEditor installs a factory that builds a PromptEditor and its release removes only that factory", () => {
    const fake = fakeUi();
    const release = installPromptEditor(fake.ui, () => true)!;
    const installed = fake.current() as ReturnType<typeof createPromptEditor>;
    assert.equal(typeof installed, "function");
    assert.deepEqual(fake.sets, [installed]);
    assert.ok(installed(tui as never, theme as never, keybindings) instanceof PromptEditor);
    release();
    assert.deepEqual(fake.sets, [installed, undefined]);
    assert.equal(fake.current(), undefined);
});

test("a release does not remove the factory of a later install", () => {
    const fake = fakeUi();
    const releaseFirst = installPromptEditor(fake.ui, () => true)!;
    const first = fake.current();
    // Simulate the slot being freed and taken again by a second install.
    fake.ui.setEditorComponent(undefined);
    const releaseSecond = installPromptEditor(fake.ui, () => true)!;
    const second = fake.current();
    assert.notEqual(first, second);
    releaseFirst();
    assert.equal(fake.current(), second);
    releaseSecond();
    assert.equal(fake.current(), undefined);
});

test("installPromptEditor leaves another extension's editor alone", () => {
    const other = () => undefined;
    const fake = fakeUi(other);
    assert.equal(
        installPromptEditor(fake.ui, () => true),
        undefined,
    );
    assert.deepEqual(fake.sets, []);
});

test("release does not clear a factory installed afterwards by someone else", () => {
    const fake = fakeUi();
    const release = installPromptEditor(fake.ui, () => true)!;
    const other = () => undefined;
    fake.ui.setEditorComponent(other as never);
    release();
    assert.equal(fake.current(), other);
});

test("installPromptEditor does nothing when the ui lacks editor hooks", () => {
    assert.equal(
        installPromptEditor({} as never, () => true),
        undefined,
    );
    assert.equal(
        installPromptEditor({ getEditorComponent: () => undefined } as never, () => true),
        undefined,
    );
});

// Paths only collapse when they exist, so the images are real files.
const root = mkdtempSync(join(tmpdir(), "prompt-editor-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "My Pics"));
const imageA = join(root, "My Pics", "a b.png");
const imageB = join(root, "b.jpg");
const textFile = join(root, "note.txt");
for (const file of [imageA, imageB, textFile]) writeFileSync(file, "x");

const paste = (content: string) => `\x1b[200~${content}\x1b[201~`;

function imageEditor() {
    const editor = build(CollapsingEditor, 2, "");
    const submitted: string[] = [];
    editor.onSubmit = (text) => submitted.push(text);
    return { editor, submitted };
}

test("a pasted image path shows as a numbered placeholder in text and render output", () => {
    const { editor } = imageEditor();
    editor.handleInput(paste(imageA));
    editor.handleInput(paste(imageB));
    assert.equal(editor.getText(), "[Image #1][Image #2]");
    const rendered = editor.render(80).map(plain).join("\n");
    assert.match(rendered, /\[Image #1\]\[Image #2\]/);
    assert.ok(!rendered.includes(root));
});

test("a plain text paste is inserted unchanged", () => {
    const { editor } = imageEditor();
    editor.handleInput(paste("hello world"));
    assert.equal(editor.getText(), "hello world");
});

test("a pasted path to a non-image file is inserted as written", () => {
    const { editor } = imageEditor();
    editor.handleInput(paste(textFile));
    assert.equal(editor.getText(), textFile);
});

test("a pasted path that does not exist is inserted as written", () => {
    const { editor } = imageEditor();
    const missing = join(root, "missing.png");
    editor.handleInput(paste(missing));
    assert.equal(editor.getText(), missing);
});

test("a pasted image path after a word gets a space before the placeholder", () => {
    const { editor } = imageEditor();
    editor.insertTextAtCursor("abc");
    editor.handleInput(paste(imageA));
    assert.equal(editor.getText(), "abc [Image #1]");
});

test("a pasted image path after a space gets no extra space", () => {
    const { editor } = imageEditor();
    editor.insertTextAtCursor("abc ");
    editor.handleInput(paste(imageA));
    assert.equal(editor.getText(), "abc [Image #1]");
});

test("an image path pasted into an empty editor gets no leading space", () => {
    const { editor } = imageEditor();
    editor.handleInput(paste(imageA));
    assert.equal(editor.getText(), "[Image #1]");
});

test("insertTextAtCursor collapses a single image path", () => {
    const { editor } = imageEditor();
    editor.insertTextAtCursor(imageA);
    assert.equal(editor.getText(), "[Image #1]");
});

test("insertTextAtCursor collapses Finder file paths joined by newlines with spaces around", () => {
    const { editor } = imageEditor();
    editor.insertTextAtCursor(` ${imageA}\n${imageB} `);
    assert.equal(editor.getText(), " [Image #1]\n[Image #2] ");
});

test("setText collapses an image path", () => {
    const { editor } = imageEditor();
    editor.setText(imageA);
    assert.equal(editor.getText(), "[Image #1]");
});

test("setText replaces known paths inside prose and leaves new paths alone", () => {
    const { editor } = imageEditor();
    editor.setText(imageA);
    editor.setText(`look: ${imageA} and ${imageB}`);
    assert.equal(editor.getText(), `look: [Image #1] and ${imageB}`);
});

test("Enter submits and getExpandedText returns the real paths", () => {
    const { editor, submitted } = imageEditor();
    editor.insertTextAtCursor(imageA);
    assert.equal(editor.getExpandedText(), imageA);
    editor.handleInput("\r");
    assert.deepEqual(submitted, [imageA]);
});

test("an unknown placeholder typed by the user stays literal on expand and submit", () => {
    const { editor, submitted } = imageEditor();
    editor.insertTextAtCursor("[Image #9]");
    assert.equal(editor.getExpandedText(), "[Image #9]");
    editor.handleInput("\r");
    assert.deepEqual(submitted, ["[Image #9]"]);
});

test("addToHistory stores a known path as a placeholder and the recalled entry submits the path", () => {
    const { editor, submitted } = imageEditor();
    editor.insertTextAtCursor(imageA);
    editor.addToHistory(imageA);
    editor.setText("");
    editor.handleInput("\x1b[A");
    assert.equal(editor.getText(), "[Image #1]");
    editor.handleInput("\r");
    assert.deepEqual(submitted, [imageA]);
});

test("addToHistory keeps an unknown image path and does not use up a number", () => {
    const { editor } = imageEditor();
    editor.addToHistory(imageB);
    editor.handleInput("\x1b[A");
    assert.equal(editor.getText(), imageB);
    editor.setText("");
    editor.insertTextAtCursor(imageA);
    assert.equal(editor.getText(), "[Image #1]");
});

test("numbers survive a submit: new images continue and known paths keep their number", () => {
    const { editor, submitted } = imageEditor();
    editor.insertTextAtCursor(imageA);
    editor.handleInput("\r");
    editor.setText("");
    editor.insertTextAtCursor(imageB);
    assert.equal(editor.getText(), "[Image #2]");
    editor.setText("");
    editor.insertTextAtCursor(imageA);
    assert.equal(editor.getText(), "[Image #1]");
    editor.handleInput("\r");
    assert.deepEqual(submitted, [imageA, imageA]);
});

test("bash mode does not collapse a pasted image path", () => {
    const { editor } = imageEditor();
    editor.setText("!ls ");
    editor.handleInput(paste(imageA));
    assert.equal(editor.getText(), `!ls ${imageA}`);
});

test("bash mode with leading whitespace does not collapse insertTextAtCursor", () => {
    const { editor } = imageEditor();
    editor.setText("  !cat ");
    editor.insertTextAtCursor(imageA);
    assert.equal(editor.getText(), `  !cat ${imageA}`);
});

test("setText with a bash command keeps its image path", () => {
    const { editor } = imageEditor();
    editor.setText(`!open ${imageA}`);
    assert.equal(editor.getText(), `!open ${imageA}`);
});

test("addToHistory keeps a known path in a bash command", () => {
    const { editor } = imageEditor();
    editor.insertTextAtCursor(imageA);
    editor.setText("");
    editor.addToHistory(`!open ${imageA}`);
    editor.handleInput("\x1b[A");
    assert.equal(editor.getText(), `!open ${imageA}`);
});

test("onSubmit reads back the wrapped handler and can be cleared", () => {
    const { editor, submitted } = imageEditor();
    assert.equal(typeof editor.onSubmit, "function");
    editor.onSubmit = undefined;
    assert.equal(editor.onSubmit, undefined);
    editor.setText("hi");
    editor.handleInput("\r");
    assert.deepEqual(submitted, []);
});

// Switch: a mutable flag stands in for the imagePlaceholders setting.
function switchedEditor(initial: boolean) {
    const flag = { on: initial };
    const editor = new PromptEditor(() => flag.on, tui as never, theme as never, keybindings, {});
    const submitted: string[] = [];
    editor.onSubmit = (text) => submitted.push(text);
    return { editor, submitted, flag };
}

test("switch off: a bracketed paste of an image path keeps the path", () => {
    const { editor } = switchedEditor(false);
    editor.handleInput(paste(imageA));
    assert.equal(editor.getText(), imageA);
});

test("switch off: insertTextAtCursor and setText keep the image path", () => {
    const { editor } = switchedEditor(false);
    editor.insertTextAtCursor(imageA);
    assert.equal(editor.getText(), imageA);
    editor.setText(imageB);
    assert.equal(editor.getText(), imageB);
});

test("switch off: addToHistory does not collapse a path that was collapsed earlier", () => {
    const { editor, flag } = switchedEditor(true);
    editor.insertTextAtCursor(imageA);
    assert.equal(editor.getText(), "[Image #1]");
    flag.on = false;
    editor.setText("");
    editor.addToHistory(imageA);
    editor.handleInput("\x1b[A");
    assert.equal(editor.getText(), imageA);
});

test("switch turned off after a collapse: the placeholder still expands in getExpandedText and onSubmit", () => {
    const { editor, submitted, flag } = switchedEditor(true);
    editor.handleInput(paste(imageA));
    assert.equal(editor.getText(), "[Image #1]");
    flag.on = false;
    assert.equal(editor.getText(), "[Image #1]");
    assert.equal(editor.getExpandedText(), imageA);
    editor.handleInput("\r");
    assert.deepEqual(submitted, [imageA]);
});

test("the same editor follows the switch live without being rebuilt", () => {
    const { editor, flag } = switchedEditor(true);
    editor.handleInput(paste(imageA));
    flag.on = false;
    editor.handleInput(paste(imageB));
    flag.on = true;
    editor.handleInput(paste(imageB));
    assert.equal(editor.getText(), `[Image #1]${imageB} [Image #2]`);
});

describe("raised input surface", () => {
    const surfaceTheme = {
        name: "dark",
        getColorMode: () => "truecolor",
        getBgAnsi: () => "<bg>",
        colors: {},
    };
    const SURFACE = "\x1b[";
    const paintedRows = (lines: string[]) =>
        lines.map((line) => line.includes("<bg>") || /\x1b\[48;/.test(line));

    test("input rows are painted between the two borders when a theme is set", () => {
        const editor = build(CollapsingEditor, 2, TEXT);
        editor.surfaceTheme = () => surfaceTheme as never;
        const lines = editor.render(20);
        const painted = paintedRows(lines);
        assert.equal(painted[0], false, "The top border keeps the terminal background");
        assert.equal(painted[1], true);
        assert.equal(painted[2], true);
        assert.equal(painted.at(-1), false, "The bottom border keeps the terminal background");
        assert.ok(lines[1]!.endsWith("\x1b[49m"), SURFACE);
    });

    test("without a theme, or when the theme is unavailable, nothing is painted", () => {
        const base = build(CustomEditor, 2, TEXT).render(20);
        const none = build(CollapsingEditor, 2, TEXT);
        assert.deepEqual(none.render(20), build(CollapsingEditor, 2, TEXT).render(20));
        assert.deepEqual(
            paintedRows(none.render(20)),
            base.map(() => false),
        );
        const lazy = build(CollapsingEditor, 2, TEXT);
        lazy.surfaceTheme = () => undefined;
        assert.deepEqual(lazy.render(20), none.render(20));
    });

    test("createPromptEditor passes its second argument to the editor's surfaceTheme", () => {
        const read = () => surfaceTheme as never;
        const editor = createPromptEditor(() => true, read)(
            tui as never,
            theme as never,
            keybindings,
        ) as PromptEditor;
        assert.equal(editor.surfaceTheme, read);
        const plainEditor = createPromptEditor(() => true)(
            tui as never,
            theme as never,
            keybindings,
        ) as PromptEditor;
        assert.equal(plainEditor.surfaceTheme, undefined);
    });
});
