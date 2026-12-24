import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test, type TestContext } from "node:test";
import { initTheme, CustomEditor, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { COMPOSER_LABELS } from "../src/protocol.ts";
import {
    createPromptEditor,
    installPromptEditor,
    PROMPT_GUTTER,
    PromptEditor,
    workingStatusWidth,
} from "../src/ui/prompt-editor.ts";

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
const COMPOSER_FRAME_SYMBOL = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");
const DOCK_DECK_SYMBOL = Symbol.for("@lune_99/pi-dock/composer-dock/v1");

function dockFixture(
    t: TestContext,
    attaches: () => boolean,
    renderFocusRule?: (
        width: number,
        theme: unknown,
        ruleColor?: (text: string) => string,
    ) => string | undefined,
) {
    const globals = globalThis as Record<symbol, unknown>;
    const previous = Object.getOwnPropertyDescriptor(globals, DOCK_DECK_SYMBOL);
    globals[DOCK_DECK_SYMBOL] = { version: 1, attachesToComposer: attaches, renderFocusRule };
    t.after(() => {
        delete globals[DOCK_DECK_SYMBOL];
        if (previous) Object.defineProperty(globals, DOCK_DECK_SYMBOL, previous);
    });
}

test("below 24 columns render falls back to plain borders with the themed arrow in column 0", () => {
    const actual = build(CollapsingEditor, 2, TEXT).render(20);
    const base = build(CustomEditor, 5, TEXT).render(20);
    assert.equal(actual.length, base.length);
    assert.ok(actual[1]!.startsWith("<❯>"));
    assert.equal(actual[1], "<❯>" + base[1]!.slice(1));
    assert.match(plain(actual[1]!), /^<❯> {4}hello/);
    // Everything except line 1 (borders, later content lines) matches a padding-5 plain editor.
    for (let i = 0; i < actual.length; i++) if (i !== 1) assert.equal(actual[i], base[i]);
});

test("widths >= 24 render the rounded composer frame with accent arrow and top working/scroll indicators", () => {
    initTheme("dark");
    const piTheme = getThemeByName("dark")!;
    const ansiTheme = {
        borderColor: (text: string) => piTheme.fg("border", text),
        selectList: theme.selectList,
    };
    const editor = new PromptEditor(() => true, tui as never, ansiTheme as never, keybindings, {
        getTheme: () => piTheme,
    });
    editor.setText("hello\nworld");
    const lines = editor.render(40);
    const plainLines = lines.map(stripTerminalSequences);
    assert.equal(lines.length, 4);
    for (const line of lines) assert.equal(visibleWidth(line), 40);
    assert.equal(
        plainLines[0],
        ` ╭${"─".repeat(13)} Shift+Enter newline ──╮ `,
        "top border embeds quiet Shift+Enter newline hint when room permits",
    );
    assert.ok(lines[0]!.includes(piTheme.fg("dim", "Shift+Enter newline")));
    assert.equal(plainLines[3], ` ╰${"─".repeat(36)}╯ `);
    assert.ok(lines[1]!.includes(piTheme.fg("accent", "❯")), "prompt arrow uses accent");
    assert.match(plainLines[1]!, /^ │ ❯ hello +│ $/);
    assert.match(plainLines[2]!, /^ │ {3}world +│ $/);

    // Narrow framed widths without 24 trailing dashes omit the Shift+Enter newline hint.
    const compact = editor.render(28).map(stripTerminalSequences);
    assert.equal(compact[0], ` ╭${"─".repeat(24)}╮ `);

    // Bash commands keep the plain borderColor arrow instead of accent.
    editor.setText("!ls");
    const bashLines = editor.render(40);
    assert.ok(!bashLines[1]!.includes(piTheme.fg("accent", "❯")));
    assert.ok(bashLines[1]!.includes(ansiTheme.borderColor("❯")));
});

test("top border preserves Pi working spinner and hidden-line scroll indicator inside rounded corners", () => {
    initTheme("dark");
    const piTheme = getThemeByName("dark")!;
    const ansiTheme = {
        borderColor: (text: string) => piTheme.fg("border", text),
        selectList: theme.selectList,
    };
    class TopProbeEditor extends PromptEditor {
        probeTop(width: number, hidden: number) {
            return this.renderTopBorder(width, hidden);
        }
    }
    const editor = new TopProbeEditor(() => true, tui as never, ansiTheme as never, keybindings, {
        embedWorkingStatus: true,
        getTheme: () => piTheme,
    });
    editor.setWorkingStatusIndicator({
        renderInBorder: () => "⠋ Working",
        renderSpinnerInBorder: () => "⠋",
    } as never);
    // At width 40 only 22 dashes trail "⠋ Working ", below the 24-dash tail required for the hint.
    const tightWorking = stripTerminalSequences(editor.probeTop(40, 0));
    assert.match(tightWorking, /^ ╭── ⠋ Working ─+╮ $/);
    assert.doesNotMatch(tightWorking, /Shift\+Enter newline/);

    // Wider editors keep >=24 trailing dashes and show both spinner and Shift+Enter newline hint.
    const wideWorking = editor.probeTop(60, 0);
    assert.match(
        stripTerminalSequences(wideWorking),
        /^ ╭── ⠋ Working ─+ Shift\+Enter newline ──╮ $/,
    );
    assert.ok(wideWorking.includes(piTheme.fg("dim", "Shift+Enter newline")));

    editor.setWorkingStatusIndicator(undefined);
    const scrolled = stripTerminalSequences(editor.probeTop(40, 3));
    assert.match(scrolled, /^ ╭─+ ↑ 3 more ─+╮ $/);
    assert.doesNotMatch(scrolled, /Shift\+Enter newline/);
});

for (const paddingX of [undefined, 0, 1, 2, 4]) {
    test(`constructor padding ${String(paddingX)} is raised to PROMPT_GUTTER (${PROMPT_GUTTER})`, () => {
        assert.equal(build(CollapsingEditor, paddingX, TEXT).getPaddingX(), PROMPT_GUTTER);
    });
}

for (const padding of [0, 1, 4, Number.NaN]) {
    test(`setPaddingX(${padding}) clamps to PROMPT_GUTTER (${PROMPT_GUTTER})`, () => {
        const editor = build(CollapsingEditor, 5, TEXT);
        editor.setPaddingX(padding);
        assert.equal(editor.getPaddingX(), PROMPT_GUTTER);
    });
}

test("larger padding is kept above PROMPT_GUTTER", () => {
    const editor = build(CollapsingEditor, 6, TEXT);
    assert.equal(editor.getPaddingX(), 6);
    editor.setPaddingX(7);
    editor.setPaddingX(6);
    assert.equal(editor.getPaddingX(), 6);
    const line = plain(editor.render(30)[1]!);
    assert.match(line, /^ <│> <❯> {2}hello/);
});

for (const width of [1, 2, 3, 4]) {
    test(`width ${width} draws no arrow, does not throw and keeps line widths`, () => {
        const lines = build(CollapsingEditor, 5, TEXT).render(width);
        const base = build(CustomEditor, 5, TEXT).render(width);
        assert.deepEqual(lines, base);
        assert.ok(!lines.some((line) => line.includes("❯")));
    });
}

test("createPromptEditor builds a PromptEditor with PROMPT_GUTTER padding", () => {
    const factory = createPromptEditor(() => true);
    const editor = factory(tui as never, theme as never, keybindings);
    assert.ok(editor instanceof PromptEditor);
    assert.equal(editor.getPaddingX(), PROMPT_GUTTER);
});

function fakeUi(initial?: unknown, uiTheme?: unknown) {
    let current = initial;
    const sets: unknown[] = [];
    const ui = {
        theme: uiTheme,
        getEditorComponent: () => current,
        setEditorComponent(factory: unknown) {
            sets.push(factory);
            current = factory;
        },
    };
    return { ui: ui as unknown as ExtensionContext["ui"], sets, current: () => current };
}

test("installPromptEditor installs a factory, publishes composer-frame/v1 with live borderColor, and release cleans up both", (t) => {
    initTheme("dark");
    const piTheme = getThemeByName("dark")!;
    const globals = globalThis as Record<symbol, unknown>;
    const previous = Object.getOwnPropertyDescriptor(globals, COMPOSER_FRAME_SYMBOL);
    delete globals[COMPOSER_FRAME_SYMBOL];
    t.after(() => {
        delete globals[COMPOSER_FRAME_SYMBOL];
        if (previous) Object.defineProperty(globals, COMPOSER_FRAME_SYMBOL, previous);
    });
    const fake = fakeUi(undefined, piTheme);
    const release = installPromptEditor(fake.ui, () => true)!;
    const installed = fake.current() as ReturnType<typeof createPromptEditor>;
    assert.equal(typeof installed, "function");
    assert.deepEqual(fake.sets, [installed]);

    const frame = globals[COMPOSER_FRAME_SYMBOL] as {
        version: number;
        active: boolean;
        borderColor: (text: string) => string;
    };
    assert.equal(frame.version, 1);
    assert.equal(frame.active, true);
    assert.equal(
        frame.borderColor("│"),
        piTheme.fg("border", "│"),
        "before editor construction, borderColor falls back to ui.theme border",
    );

    const editor = installed(tui as never, theme as never, keybindings);
    assert.ok(editor instanceof PromptEditor);
    assert.equal(
        frame.borderColor("│"),
        "<│>",
        "once constructed, borderColor delegates live to the mounted PromptEditor",
    );
    editor.borderColor = (text: string) => `[bash:${text}]`;
    assert.equal(frame.borderColor("│"), "[bash:│]");

    release();
    assert.deepEqual(fake.sets, [installed, undefined]);
    assert.equal(fake.current(), undefined);
    assert.equal(COMPOSER_FRAME_SYMBOL in globals, false);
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

test("workingStatusWidth leaves room for the frame's ends and Pi's rule around the status", () => {
    assert.equal(workingStatusWidth(120), 111);
    assert.equal(workingStatusWidth(80), 71);
    assert.equal(workingStatusWidth(10), 1);
});

test("workingStatusWidth never drops below one column on tiny terminals", () => {
    assert.equal(workingStatusWidth(9), 1);
    assert.equal(workingStatusWidth(3), 1);
    assert.equal(workingStatusWidth(0), 1);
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

test("no row carries a background escape across standalone, docked, and autocomplete composer frames", async (t) => {
    initTheme("dark");
    const piTheme = getThemeByName("dark")!;
    const background = /\x1b\[(?:[0-9;]*;)?(?:4[0-7]|10[0-7]|48)(?:;[0-9;]*)?m/;
    const editor = build(CollapsingEditor, 5, TEXT);
    const standalone = editor.render(40);
    assert.equal(standalone.length, 4);
    assert.deepEqual(
        standalone.filter((line) => background.test(line)),
        [],
    );
    assert.ok(standalone.at(-1)!.startsWith(" <╰>"));

    // Docked keeps all rows (satisfying Pi's VStack minSize 3) with a ` ├...┤ ` connector seam.
    let attaches = true;
    let focusRule: string | undefined;
    let receivedRuleColor: ((text: string) => string) | undefined;
    const singleLineThemed = new PromptEditor(
        () => true,
        tui as never,
        theme as never,
        keybindings,
        {
            getTheme: () => piTheme,
        },
    );
    singleLineThemed.setText("hello");
    dockFixture(
        t,
        () => attaches,
        (innerWidth, activeTheme, ruleColor) => {
            assert.equal(innerWidth, 36);
            assert.equal(activeTheme, piTheme);
            receivedRuleColor = ruleColor;
            return focusRule;
        },
    );
    const dockedDefault = singleLineThemed.render(40);
    assert.equal(dockedDefault.length, 3);
    assert.ok(dockedDefault[0]!.startsWith(" <╭>"));
    assert.equal(
        receivedRuleColor,
        singleLineThemed.borderColor,
        "renderFocusRule receives the editor's active borderColor",
    );
    assert.equal(
        dockedDefault[2],
        ` <├><${"─".repeat(36)}><┤> `,
        "default docked seam colors both joints and fill with editor borderColor",
    );

    // When the dock provides a focus rule, the connector seam embeds it between `├` and `┤`.
    focusRule = `${"─".repeat(12)} DOCK FOCUS ${"─".repeat(12)}`;
    const dockedFocused = singleLineThemed.render(40);
    assert.equal(dockedFocused[2], ` <├>${focusRule}<┤> `);
    focusRule = undefined;

    // When the dock detaches dynamically, the closing ` ╰───╯ ` border reappears on the next render.
    attaches = false;
    const detached = editor.render(40);
    assert.equal(detached.length, 4);
    assert.ok(detached.at(-1)!.startsWith(" <╰>"));

    // Docked with hidden lines below the viewport renders the scroll tee divider.
    attaches = true;
    const tallTui = { terminal: { rows: 9 }, requestRender() {} };
    const scrolled = new CollapsingEditor(tallTui as never, theme as never, keybindings, {});
    scrolled.setText(Array.from({ length: 12 }, (_, index) => `line-${index}`).join("\n"));
    for (let index = 0; index < 12; index++) scrolled.handleInput("\x1b[A");
    const scrolledLines = scrolled.render(40);
    assert.match(scrolledLines.at(-1)!, /^ <├><─+ ↓ \d+ more ─+><┤> $/);

    // Autocomplete open frames rows with ├───┤ divider and closes with ` ╰───╯ ` standalone or ` ├...┤ ` docked.
    const complete = new PromptEditor(() => true, tui as never, theme as never, keybindings, {
        getTheme: () => piTheme,
    });
    complete.setAutocompleteProvider({
        triggerCharacters: ["/"],
        getSuggestions: () => ({
            items: [
                { value: "help", label: "help", description: "Show commands" },
                { value: "clear", label: "clear" },
            ],
            prefix: "/",
        }),
        applyCompletion: (lines: string[], line: number, col: number, item: { value: string }) => ({
            lines,
            cursorLine: line,
            cursorCol: col,
            inserted: item.value,
        }),
    } as never);
    complete.setText("/");
    complete.handleInput("\t");
    for (let tick = 0; tick < 8 && !complete.isShowingAutocomplete(); tick++)
        await Promise.resolve();
    assert.equal(complete.isShowingAutocomplete(), true);

    attaches = false;
    const openUndocked = complete.render(40);
    assert.equal(openUndocked[2], ` <├><${"─".repeat(36)}><┤> `);
    assert.ok(stripTerminalSequences(openUndocked[3]!).includes("help"));
    assert.match(stripTerminalSequences(openUndocked[3]!), /^ <│> .* <│> $/);
    assert.equal(openUndocked.at(-1), ` <╰><${"─".repeat(36)}><╯> `);

    attaches = true;
    const openDocked = complete.render(40);
    assert.equal(openDocked[2], ` <├><${"─".repeat(36)}><┤> `);
    assert.ok(stripTerminalSequences(openDocked.at(-2)!).includes("clear"));
    assert.equal(
        openDocked.at(-1),
        ` <├><${"─".repeat(36)}><┤> `,
        "docked autocomplete closes with ` ├...┤ ` connector using editor borderColor",
    );
});

/** A label of another extension, registered for one test. */
function labelFixture(
    t: TestContext,
    render: (width: number) => string | undefined,
    onFrameChange?: () => void,
) {
    const globals = globalThis as Record<symbol, unknown>;
    const previous = Object.getOwnPropertyDescriptor(globals, COMPOSER_LABELS);
    const labels = new Map([["test", { render, onFrameChange }]]);
    globals[COMPOSER_LABELS] = { version: 1, labels };
    t.after(() => {
        delete globals[COMPOSER_LABELS];
        if (previous) Object.defineProperty(globals, COMPOSER_LABELS, previous);
    });
    return labels;
}

/** An editor in Pi's dark theme, with the rows as they read. */
function themedEditor(rows = 40) {
    initTheme("dark");
    const piTheme = getThemeByName("dark")!;
    const ansiTheme = {
        borderColor: (text: string) => piTheme.fg("border", text),
        selectList: theme.selectList,
    };
    const terminal = { terminal: { rows }, requestRender() {} };
    const editor = new PromptEditor(
        () => true,
        terminal as never,
        ansiTheme as never,
        keybindings,
        { getTheme: () => piTheme },
    );
    const draw = () => editor.render(40).map(stripTerminalSequences);
    return { editor, draw };
}

const CLOSING = ` ╰${"─".repeat(36)}╯ `;

test("a label ends the bottom edge, which keeps the width of the editor", (t) => {
    const { editor, draw } = themedEditor();
    editor.setText("hello");
    assert.equal(draw().at(-1), CLOSING);

    labelFixture(t, () => "LABEL");

    assert.equal(draw().at(-1), ` ╰${"─".repeat(27)} LABEL ──╯ `);
    assert.equal(visibleWidth(draw().at(-1)!), 40);
});

test("a label gets the room that is left, and one that is wider or absent draws nothing", (t) => {
    const { draw } = themedEditor();
    let text = (room: number): string | undefined => "x".repeat(room);
    labelFixture(t, (room) => text(room));
    const fitted = draw().at(-1)!;
    assert.match(fitted, /^ ╰── x+ ──╯ $/);
    assert.equal(visibleWidth(fitted), 40);

    text = (room) => "x".repeat(room + 1);
    assert.equal(draw().at(-1), CLOSING);
    text = () => undefined;
    assert.equal(draw().at(-1), CLOSING);
});

test("a label takes only the dashes to the right of Pi's hidden-lines count", (t) => {
    const { editor, draw } = themedEditor(9);
    editor.setText(Array.from({ length: 12 }, (_, index) => `line-${index}`).join("\n"));
    for (let index = 0; index < 12; index++) editor.handleInput("\x1b[A");
    const without = draw().at(-1)!;
    const count = /↓ \d+ more/u.exec(without)![0];

    labelFixture(t, () => "LABEL");

    const actual = draw().at(-1)!;
    assert.ok(actual.includes(count), actual);
    assert.match(actual, /─ LABEL ──╯ $/);
    assert.equal(visibleWidth(actual), 40);
});

test("with the completion menu open the label sits on the closing edge, not the inner rule", async (t) => {
    const { editor, draw } = themedEditor();
    editor.setAutocompleteProvider({
        triggerCharacters: ["/"],
        getSuggestions: () => ({ items: [{ value: "help", label: "help" }], prefix: "/" }),
        applyCompletion: (lines: string[], cursorLine: number, cursorCol: number) => ({
            lines,
            cursorLine,
            cursorCol,
        }),
    } as never);
    editor.setText("/");
    editor.handleInput("\t");
    for (let tick = 0; tick < 8 && !editor.isShowingAutocomplete(); tick++) await Promise.resolve();
    assert.equal(editor.isShowingAutocomplete(), true);
    labelFixture(t, () => "LABEL");

    const rows = draw();

    assert.match(rows.at(-1)!, /^ ╰─+ LABEL ──╯ $/);
    assert.deepEqual(
        rows.filter((row) => row.includes("LABEL")),
        [rows.at(-1)],
    );
});

test("no label is drawn while a Dock is attached to the input box", (t) => {
    const { draw } = themedEditor();
    labelFixture(t, () => "LABEL");
    dockFixture(t, () => true);

    assert.ok(!draw().join("\n").includes("LABEL"));
});

test("installing and releasing the prompt editor tell labels, with the frame saying it draws them", (t) => {
    const globals = globalThis as Record<symbol, unknown>;
    t.after(() => delete globals[COMPOSER_FRAME_SYMBOL]);
    const seen: (boolean | undefined)[] = [];
    labelFixture(
        t,
        () => undefined,
        () => {
            const frame = globals[COMPOSER_FRAME_SYMBOL] as { drawsLabels?: boolean } | undefined;
            seen.push(frame?.drawsLabels);
        },
    );

    const release = installPromptEditor(fakeUi().ui, () => true)!;
    assert.deepEqual(seen, [true]);
    release();
    assert.deepEqual(seen, [true, undefined]);
});
