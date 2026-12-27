import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
    CustomMessageComponent,
    getMarkdownTheme,
    initTheme,
    SkillInvocationMessageComponent,
    UserMessageComponent,
    type ExtensionAPI,
    type ExtensionContext,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    Container,
    Spacer,
    stripTerminalSequences,
    Text,
    TuiAltScreen,
    TuiMainScreen,
    type Component,
    type Terminal,
    type TUI,
} from "@earendil-works/pi-tui";
import {
    getThemeByName,
    setThemeInstance,
} from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
// Pi's own fullscreen layout and TUI reference, which the package does not export.
import { createChatViewport } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/chat-viewport.js";
import { createInteractiveTuiReference } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js";

import { config, DEFAULT_CONFIG, setConfig } from "../src/config/config.ts";
import { createPalette } from "../src/palette.ts";
import { createThemeRendererHost } from "../src/renderer/index.ts";
import { luneThemeRenderer, type LuneVoice } from "@lune_99/pi-lune-extensions-core/theme";
import { WriteExecutionMetadataStore } from "../src/renderer/tool/diff/write-execution.ts";

const WIDTH = 80;
/** Rows of the fixed input area below the transcript. */
const DOCK_ROWS = 3;
const EDGE = "▔".repeat(WIDTH);

function fakeTerminal(rows: number): Terminal {
    return {
        columns: WIDTH,
        rows,
        kittyProtocolActive: false,
        start() {},
        stop() {},
        drainInput: async () => {},
        write() {},
        moveBy() {},
        hideCursor() {},
        showCursor() {},
        clearLine() {},
        clearFromCursor() {},
        clearScreen() {},
        setTitle() {},
        setProgress() {},
        setProgramStatus() {},
    };
}

/** Pi's fullscreen screen with the theme mounted and an empty chat. */
function screen(t: TestContext, options: { rows?: number; regular?: boolean } = {}) {
    // Pi schedules its frames with timeouts, which `settle` runs off.
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const previous = { ...config, excludeRenderers: [...config.excludeRenderers] };
    initTheme("dark");
    const theme = getThemeByName("dark")!;
    setThemeInstance(theme);
    setConfig({ ...DEFAULT_CONFIG });
    t.after(() => setConfig(previous));

    const terminal = fakeTerminal(options.rows ?? 20);
    const chat = new Container();
    const document = new Container();
    document.addChild(chat);
    const text = (value: string) => new Text(value, 0, 0);
    const viewport = createChatViewport({
        document,
        pendingMessages: new Container(),
        status: new Container(),
        editor: text(Array.from({ length: DOCK_ROWS }, () => "editor").join("\n")),
        footer: new Container(),
        scrollbar: "hidden",
    });
    let current: TuiAltScreen | TuiMainScreen = options.regular
        ? new TuiMainScreen(terminal)
        : new TuiAltScreen(terminal);
    const mountRoot = () => {
        if (current instanceof TuiAltScreen) current.setLayoutRoot(viewport.root);
        else current.addChild(document);
    };
    mountRoot();
    current.start();
    t.after(() => current.stop());

    const ui = createInteractiveTuiReference(() => current);
    let widget: Component | undefined;
    const context = {
        cwd: process.cwd(),
        mode: "tui",
        hasUI: true,
        ui: {
            theme,
            setWidget(_key: string, factory?: (tui: TUI, theme: unknown) => Component) {
                widget = factory?.(ui, theme);
            },
            onTerminalInput: () => () => {},
            notify() {},
            setWorkingMessage() {},
            setWorkingIndicator() {},
        },
    } as unknown as ExtensionContext;
    const api = {
        registerToolRenderer() {},
        on: () => () => {},
    } as unknown as ExtensionAPI;
    const mounted = createThemeRendererHost(api, new WriteExecutionMetadataStore()).mount(context);
    t.after(() => mounted.dispose());

    /** Runs the frames Pi has scheduled, and those they ask for in turn. */
    const settle = async () => {
        for (let frame = 0; frame < 4; frame++) {
            await new Promise(setImmediate);
            t.mock.timers.tick(100);
        }
    };
    const rows = () => {
        assert.ok(current instanceof TuiAltScreen);
        return current.getScreenLines().map((line) => stripTerminalSequences(line).trimEnd());
    };
    /** The pinned rows above the edge, or none. */
    const pinned = () => {
        const lines = rows();
        const edge = lines.indexOf(EDGE);
        return edge < 0 ? [] : lines.slice(0, edge);
    };
    const say = async (message: string) => {
        if (chat.children.length > 0) chat.addChild(new Spacer(1));
        const component = new UserMessageComponent(message, getMarkdownTheme());
        chat.addChild(component);
        current.requestRender();
        await settle();
        return component;
    };
    /** A `/skill:name` message and the words sent with it, as Pi mounts them. */
    const invoke = async (name: string, words: string) => {
        const block = {
            name,
            location: `/skills/${name}/SKILL.md`,
            content: "Follow the steps.",
            userMessage: words,
        };
        chat.addChild(new SkillInvocationMessageComponent(block, getMarkdownTheme()));
        await say(words);
    };
    /** A custom message another extension tells as a voice. */
    const speak = async (voice: LuneVoice, { keepsCard = false } = {}) => {
        const renderer = luneThemeRenderer()!;
        const message = {
            role: "custom" as const,
            customType: "watch",
            content: "notice",
            display: true,
            timestamp: Date.now(),
        };
        let card: Component | undefined;
        chat.addChild(
            new CustomMessageComponent(message, (_message, { expanded }) => {
                if (!keepsCard || !card)
                    card = renderer.renderVoice?.(voice, { expanded, key: message }, theme);
                return card;
            }),
        );
        current.requestRender();
        await settle();
    };
    const reply = async (name: string, count: number) => {
        for (let line = 1; line <= count; line++) chat.addChild(text(`${name} line ${line}`));
        current.requestRender();
        await settle();
    };
    /** Scrolls so that the row holding `value` is the given number of rows below the top. */
    const scrollTo = async (value: string, below = 0) => {
        const all = document.render(WIDTH).map(stripTerminalSequences);
        const at = all.findIndex((line) => line.includes(value));
        assert.ok(at >= 0, `${value} is in the transcript`);
        viewport.transcript.scrollTo(at - below);
        await settle();
    };
    return {
        theme,
        /** The screen as drawn, escapes included. */
        painted: () => {
            assert.ok(current instanceof TuiAltScreen);
            return current.getScreenLines().join("\n");
        },
        say,
        speak,
        invoke,
        reply,
        rows,
        pinned,
        scrollTo,
        settle,
        mounted,
        viewport,
        tui: () => current,
        /** What Pi does to switch its theme: another theme in place, every component invalid. */
        async switchTheme(next: Theme) {
            setThemeInstance(next);
            (context.ui as { theme: Theme }).theme = next;
            widget!.invalidate();
            document.invalidate();
            current.requestRender();
            await settle();
        },
        /** What Pi does to switch its screen mode: a new TUI, the same components. */
        async switchToFullscreen() {
            current.stop();
            current.clear();
            current = new TuiAltScreen(terminal);
            mountRoot();
            widget!.invalidate();
            current.start();
            await settle();
        },
    };
}

/** A pinned row of one message; a live message also shows the time it was built. */
const head = (text: string) => new RegExp(`^ {4}YOU ❯ ${text} +\\d\\d:\\d\\d$`);

test("a message that scrolled off is pinned above the transcript and covers none of it", async (t) => {
    const pi = screen(t);
    await pi.say("first question");
    await pi.reply("answer", 30);

    const rows = pi.rows();
    assert.match(rows[0]!, head("first question"));
    assert.equal(rows[1], EDGE);
    // The transcript gives up two rows and still ends right above the input area.
    assert.deepEqual(
        rows.slice(2, -DOCK_ROWS),
        Array.from({ length: 20 - DOCK_ROWS - 2 }, (_, index) => `answer line ${16 + index}`),
    );
});

test("a scrolled off /skill message pins its name with its words below", async (t) => {
    const pi = screen(t);
    setConfig({ ...config, mode: "narrative" });
    await pi.invoke("commit", "only the docs");
    await pi.reply("answer", 30);

    const [first, ...rest] = pi.pinned();
    assert.match(first!, head("✦ commit"));
    assert.deepEqual(rest, ["          only the docs"]);
});

for (const [name, heading, expected] of [
    ["its heading", "keep the build green", "keep the build green"],
    ["its own words without a heading", undefined, "continues"],
] as const) {
    test(`a scrolled off opening voice is pinned with ${name}`, async (t) => {
        const pi = screen(t);
        setConfig({ ...config, mode: "narrative" });
        await pi.say("first question");
        await pi.speak({
            name: "WATCH",
            mark: "◇",
            place: "opens",
            quiet: true,
            text: "continues",
            heading,
        });
        await pi.reply("answer", 30);

        const actual = pi.pinned();
        assert.deepEqual(actual, [`    WATCH ◇ ${expected}`]);
    });
}

test("a pinned voice is laid out again only when something it shows changes", async (t) => {
    const pi = screen(t);
    setConfig({ ...config, mode: "narrative" });
    // The voice's words are inked by the theme whenever it is laid out.
    let inked = 0;
    const style = pi.theme.style.bind(pi.theme);
    pi.theme.style = (value, options) => {
        if (value.includes("keep the build green")) inked++;
        return style(value, options);
    };
    t.after(() => {
        pi.theme.style = style;
    });
    await pi.say("first question");
    // An extension that keeps its card tells the same voice again when Pi invalidates it.
    await pi.speak(
        { name: "WATCH", mark: "◇", place: "opens", text: "keep the build green" },
        { keepsCard: true },
    );
    await pi.reply("answer", 30);
    const expected = pi.pinned();
    assert.match(expected[0]!, /WATCH ◇ keep the build green$/);
    assert.ok(inked > 0, "the voice's words are inked by the theme");

    inked = 0;
    pi.tui().requestRender();
    await pi.settle();

    assert.equal(inked, 0);
    const painted = pi.painted().split("\n")[0]!;
    await pi.switchTheme(createPalette("pi-core-light", getThemeByName("light")!));
    assert.deepEqual(pi.pinned(), expected);
    assert.notEqual(pi.painted().split("\n")[0], painted);
});

test("a voice that does not open work leaves the user's message pinned", async (t) => {
    const pi = screen(t);
    setConfig({ ...config, mode: "narrative" });
    await pi.say("first question");
    await pi.speak({ name: "WATCH", mark: "◇", status: "noted" });
    await pi.reply("answer", 30);

    assert.match(pi.pinned()[0]!, head("first question"));
});

test("the edge of a pinned message is lit under the gutter only", async (t) => {
    const pi = screen(t);
    await pi.say("first question");
    await pi.reply("answer", 30);

    // The text of the message starts after ` `, two blank cells and `YOU ❯ `.
    const gutter = "    YOU ❯ ".length;
    const edge =
        pi.theme.fg("accent", "▔".repeat(gutter)) +
        pi.theme.fg("border", "▔".repeat(WIDTH - gutter));
    assert.ok(pi.painted().includes(edge), JSON.stringify(pi.painted().split("\n")[1]));
});

test("the pinned message is the nearest one above the screen and leaves at the top", async (t) => {
    const pi = screen(t);
    await pi.say("first question");
    await pi.reply("answer", 30);
    await pi.say("second question");
    await pi.reply("more", 30);
    assert.match(pi.pinned()[0]!, head("second question"));

    await pi.scrollTo("answer line 10");
    assert.match(pi.pinned()[0]!, head("first question"));
    await pi.scrollTo("first question");
    assert.deepEqual(pi.pinned(), []);
    assert.match(pi.rows()[0]!, /╭─ YOU ❯ first question/);
});

test("a message still on screen while following the end is pinned once it scrolls off", async (t) => {
    const pi = screen(t);
    await pi.reply("intro", 30);
    await pi.say("late question");
    await pi.reply("answer", 3);

    assert.deepEqual(pi.pinned(), []);
    await pi.reply("answer", 30);
    assert.match(pi.pinned()[0]!, head("late question"));
});

test("the next message pushes the pinned one out row by row, last rows first", async (t) => {
    const pi = screen(t);
    await pi.say("alpha\nbravo");
    await pi.reply("answer", 30);
    await pi.say("next question");
    await pi.reply("more", 30);

    const pinnedAt = async (rowsToNext: number) => {
        await pi.scrollTo("next question", rowsToNext);
        return pi.rows().slice(0, Math.max(0, pi.rows().indexOf(EDGE) + 1));
    };
    const whole = await pinnedAt(8);
    assert.equal(whole.length, 3);
    assert.match(whole[0]!, head("alpha"));
    assert.equal(whole[1], "          bravo");
    assert.equal(whole[2], EDGE);

    assert.deepEqual(await pinnedAt(2), whole.slice(1));
    assert.deepEqual(await pinnedAt(1), whole.slice(2));
    await pi.scrollTo("next question");
    assert.ok(!pi.rows().includes(EDGE));
    assert.match(pi.rows()[0]!, /╭─ YOU ❯ next question/);
});

test("a long pinned message drops blank lines and keeps two rows and a count", async (t) => {
    const pi = screen(t);
    await pi.say("one\n\ntwo\n\nthree\n\nfour");
    await pi.reply("answer", 30);

    const [first, second, third, ...rest] = pi.pinned();
    assert.match(first!, head("one"));
    assert.equal(second, "          two");
    assert.equal(third, "          +2 lines");
    assert.deepEqual(rest, []);
});

test("a pinned message of three lines shows all three", async (t) => {
    const pi = screen(t);
    await pi.say("one\ntwo\nthree");
    await pi.reply("answer", 30);

    assert.deepEqual(pi.pinned().slice(1), ["          two", "          three"]);
});

for (const [rows, shown] of [
    [15, false],
    [16, true],
] as const) {
    test(`a screen of ${rows} rows ${shown ? "pins" : "does not pin"} a message`, async (t) => {
        const pi = screen(t, { rows });
        await pi.say("first question");
        await pi.reply("answer", 30);

        assert.equal(pi.rows().includes(EDGE), shown);
    });
}

test("the transcript rendered without a height holds no pinned message", async (t) => {
    const pi = screen(t);
    await pi.say("first question");
    await pi.reply("answer", 30);
    assert.match(pi.pinned()[0]!, head("first question"));

    const printed = pi.tui().render(WIDTH).map(stripTerminalSequences);

    assert.equal(printed.filter((line) => line.includes("first question")).length, 1);
    assert.ok(!printed.some((line) => line.includes("▔")));
});

test("switching from regular to fullscreen brings the pinned message back", async (t) => {
    const pi = screen(t, { regular: true });
    await pi.say("first question");
    await pi.reply("answer", 30);
    const regular = pi.tui().render(WIDTH).map(stripTerminalSequences);
    assert.ok(!regular.some((line) => line.includes("▔")), "regular mode pins nothing");

    await pi.switchToFullscreen();

    assert.match(pi.pinned()[0]!, head("first question"));
});

test("disposing restores Pi's layout root and scroll view", async (t) => {
    const pi = screen(t);
    const transcript = pi.viewport.transcript;
    await pi.say("first question");
    await pi.reply("answer", 30);
    // Protected in Pi's types; extensions read it to find the layout on screen.
    const tui = pi.tui() as unknown as { getMountedRoots(): readonly Component[] };
    assert.notEqual(tui.getMountedRoots()[0], pi.viewport.root);

    pi.mounted.dispose();
    await pi.settle();

    assert.equal(tui.getMountedRoots()[0], pi.viewport.root);
    assert.ok(!Object.hasOwn(transcript, "updateLayout"));
    assert.deepEqual(pi.pinned(), []);
});
