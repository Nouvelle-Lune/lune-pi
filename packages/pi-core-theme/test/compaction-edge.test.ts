import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { initTheme, type CustomEditor } from "@earendil-works/pi-coding-agent";
import {
    getKeybindings,
    KeybindingsManager,
    setKeybindings,
    stripTerminalSequences,
    TUI_KEYBINDINGS,
    visibleWidth,
} from "@earendil-works/pi-tui";
import { publishCompactionProgress } from "@lune_99/pi-lune-extensions-core/theme";
import {
    CompactionStatusIndicator,
    RetryStatusIndicator,
    type StatusIndicator,
} from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/status-indicator.js";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { PromptEditor } from "../src/ui/prompt-editor.ts";

const id = (text: string) => text;
const editorTheme = {
    borderColor: id,
    selectList: {
        selectedPrefix: id,
        selectedText: id,
        description: id,
        scrollInfo: id,
        noMatch: id,
    },
};
const tui = { terminal: { rows: 40 }, requestRender() {} };
const START = 100_000;

interface MountOptions {
    /** The context size Pi reports, or undefined while it does not know. */
    readonly tokens?: number | undefined;
    /** Keys bound to `app.interrupt`. */
    readonly interrupt?: string | string[];
}

/** The real editor on a controlled clock, fed real Pi status indicators the way Pi feeds them. */
function mount(t: TestContext, options: MountOptions = {}) {
    const { interrupt = "escape" } = options;
    const tokens = "tokens" in options ? options.tokens : 241_000;
    t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: START });
    initTheme("dark");
    const theme = getThemeByName("dark")!;

    const previousKeys = getKeybindings();
    const keys = new KeybindingsManager({
        ...TUI_KEYBINDINGS,
        "app.interrupt": { defaultKeys: interrupt },
    } as never);
    setKeybindings(keys);
    t.after(() => setKeybindings(previousKeys));

    const editor = new PromptEditor(
        () => true,
        tui as never,
        editorTheme as never,
        keys as unknown as ConstructorParameters<typeof CustomEditor>[2],
        { embedWorkingStatus: true, getTheme: () => theme, contextTokens: () => tokens },
    );

    let shown: StatusIndicator | undefined;
    const clear = () => {
        shown?.dispose();
        shown = undefined;
        editor.setWorkingStatusIndicator(undefined);
    };
    /** Pi clears the current status before it sets the next, in the same step. */
    const show = (indicator: StatusIndicator) => {
        clear();
        shown = indicator;
        editor.setWorkingStatusIndicator(indicator);
    };
    t.after(clear);

    let retract: (() => void) | undefined;
    const publish = (progress?: Parameters<typeof publishCompactionProgress>[0]) => {
        retract?.();
        retract = progress && publishCompactionProgress(progress);
    };
    t.after(() => publish());

    const raw = (width = 100) => editor.render(width)[0]!;
    return {
        editor,
        raw,
        row: (width = 100) => stripTerminalSequences(raw(width)),
        clear,
        compact: () => show(new CompactionStatusIndicator(tui as never, "manual")),
        retryWait: () => show(new RetryStatusIndicator(tui as never, 1, 3, 60_000)),
        publish,
        tick: (ms: number) => t.mock.timers.tick(ms),
        setClock: (ms: number) => t.mock.timers.setTime(ms),
    };
}

const review = (completed: number, total: number) => ({
    version: 1 as const,
    task: { label: "Reviewing 53 calls", completed, total },
});

/** The lines between the corners and the label, each read from its corner inwards. */
function sides(row: string) {
    const inner = row.slice(2, -2);
    const left = /^[━─]*/.exec(inner)![0];
    const right = [.../[━─]*$/.exec(inner)![0]].reverse().join("");
    return { left, right };
}

const filledShare = (side: string) => side.split("━").length - 1;

test("a published task is named on the edge with its count, the time and the way out", (t) => {
    const view = mount(t);
    view.publish(review(29, 61));
    view.compact();
    view.tick(3000);

    const actual = view.row();

    assert.match(actual, /^ ╭━+─+ [◐◓◑◒] Reviewing 53 calls… 29\/61 · 3\.0s · Esc cancel ─+━+╮ $/);
    assert.equal(visibleWidth(actual), 100);
});

test("the edge fills from both corners as far as the task is done", (t) => {
    const view = mount(t);
    view.compact();

    for (const completed of [0, 29, 61]) {
        view.publish(review(completed, 61));
        for (const side of Object.values(sides(view.row(120)))) {
            assert.ok(side.length > 20, side);
            assert.match(side, /^━*─*$/);
            const expected = (completed / 61) * side.length;
            assert.ok(Math.abs(filledShare(side) - expected) <= 1, `${completed}/61: ${side}`);
        }
    }
    assert.doesNotMatch(view.row(120).slice(2, -2), /─/, "a finished task leaves no open line");
});

test("a task of unknown size shows no count and fills nothing", (t) => {
    const view = mount(t);
    view.publish({ version: 1, task: { label: "Reviewing tool calls", completed: 0, total: 0 } });
    view.compact();

    const actual = view.row();

    assert.match(actual, /Reviewing tool calls… 0\.0s · Esc cancel/);
    assert.doesNotMatch(actual, /━|\//);
});

test("without a task the summary is told, and light runs from both corners to the mark every 1.5 s", (t) => {
    const view = mount(t);
    view.compact();
    view.row();

    const frameAt = (ms: number) => {
        view.setClock(START + ms);
        return sides(view.row());
    };
    const early = frameAt(600);
    const late = frameAt(1200);
    const nextRound = frameAt(2100);

    assert.ok(early.left.includes("━"), early.left);
    assert.ok(late.left.lastIndexOf("━") > early.left.lastIndexOf("━"), "the head moved inwards");
    // The sides may differ by a column in length, and so may their lights.
    for (const frame of [early, late])
        assert.ok(
            Math.abs(frame.right.lastIndexOf("━") - frame.left.lastIndexOf("━")) <= 1,
            `${frame.left} ${frame.right}`,
        );
    assert.deepEqual(nextRound, early);
    view.setClock(START + 8100);
    assert.match(view.row(), / ◇ Compacting… 241k tokens · 8\.1s · Esc cancel /);
});

test("a context of unknown size is not counted", (t) => {
    const view = mount(t, { tokens: undefined });
    view.compact();

    assert.match(view.row(), / ◇ Compacting… 0\.0s · Esc cancel /);
});

test("the clock runs on from the review into the summary", (t) => {
    const view = mount(t);
    view.publish(review(1, 2));
    view.compact();
    view.tick(3000);
    view.row();

    view.publish();
    view.tick(2000);

    assert.match(view.row(), /Compacting… 241k tokens · 5\.0s/);
});

test("the cancel hint names the key bound to interrupt", (t) => {
    const view = mount(t, { interrupt: "ctrl+g" });
    view.compact();

    assert.match(view.row(), / · Ctrl\+G cancel /);
});

test("the cancel hint is left out when no key interrupts", (t) => {
    const view = mount(t, { interrupt: [] });
    view.compact();

    const actual = view.row();

    assert.match(actual, /Compacting… 241k tokens · 0\.0s /);
    assert.doesNotMatch(actual, /cancel/);
});

const narrowing = [
    {
        stage: "review",
        progress: { ...review(29, 61), note: "retry 1/3" },
        word: "Reviewing",
        // The first to give way comes first.
        details: ["Esc cancel", "0.0s", "retry 1/3", "29/61"],
    },
    {
        stage: "summary",
        progress: { version: 1 as const, note: "retry 1/3" },
        word: "Compacting",
        details: ["241k tokens", "Esc cancel", "0.0s", "retry 1/3"],
    },
];

for (const { stage, progress, word, details } of narrowing) {
    test(`${stage}: the row fits every width and details give way in order, down to the mark`, (t) => {
        const view = mount(t);
        view.publish(progress);
        view.compact();
        const narrowest = new Map<string, number>();

        for (let width = 24; width <= 130; width++) {
            const row = view.row(width);
            assert.equal(visibleWidth(row), width, row);
            assert.match(row, /^ ╭.*╮ $/);
            const shown = details.map((detail) => row.includes(detail));
            assert.deepEqual(shown, [...shown].sort(), `width ${width}: ${row}`);
            for (const text of [word, ...details])
                if (row.includes(text) && !narrowest.has(text)) narrowest.set(text, width);
        }

        const actual = [word, ...[...details].reverse()].map((text) => narrowest.get(text)!);
        assert.deepEqual(
            actual,
            [...new Set(actual)].sort((a, b) => a - b),
            "one at a time",
        );
        assert.equal(actual.length, details.length + 1);
        assert.match(view.row(24), stage === "review" ? / [◐◓◑◒] / : / ◇ /);
        assert.doesNotMatch(view.row(24), new RegExp(word));
    });
}

test("below 24 columns Pi's own look is kept", (t) => {
    const view = mount(t);
    view.publish(review(1, 2));
    view.compact();

    const actual = view.row(23);

    assert.doesNotMatch(actual, /[╭╮━]|Reviewing/);
    assert.match(actual, /Compact/);
    assert.equal(visibleWidth(actual), 23);
});

test("input scrolled out above is still counted on the edge", (t) => {
    const view = mount(t);
    view.editor.setText(Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n"));
    view.compact();

    const actual = view.row();

    assert.match(actual, /Compacting….* ↑ 18 more ──╮ $/);
    assert.equal(visibleWidth(actual), 100);
});

test("the clock keeps running across Pi's own retry of the summary", (t) => {
    const view = mount(t);
    view.compact();
    view.tick(4000);
    view.retryWait();
    assert.match(view.row(), /Retrying \(1\/3\)/);
    view.tick(2000);

    view.compact();

    assert.match(view.row(), /Compacting… 241k tokens · 6\.0s/);
});

test("a compaction after a cancelled retry wait starts the clock at 0", async (t) => {
    const view = mount(t);
    view.compact();
    view.tick(4000);
    view.retryWait();
    view.clear();
    await Promise.resolve();
    view.tick(2000);

    view.compact();

    assert.match(view.row(), /Compacting… 241k tokens · 0\.0s/);
});

test("the normal edge comes back after a compaction, and the next one starts at 0", async (t) => {
    const view = mount(t);
    view.compact();
    view.tick(4000);
    view.clear();

    const ended = view.row();
    await Promise.resolve();
    view.compact();

    assert.match(ended, /^ ╭─+ Shift\+Enter newline ──╮ $/);
    assert.match(view.row(), /Compacting… 241k tokens · 0\.0s/);
});

for (const { stage, progress } of [
    { stage: "review", progress: review(29, 61) },
    { stage: "summary", progress: undefined },
]) {
    test(`${stage}: a system clock set back before the start keeps the row its width`, (t) => {
        const view = mount(t);
        view.publish(progress);
        view.compact();
        view.row();
        view.tick(3000);
        view.row();

        view.setClock(START - 60_000);

        for (const width of [24, 60, 100, 160]) {
            const row = view.row(width);
            assert.equal(visibleWidth(row), width, row);
            assert.doesNotMatch(view.raw(width), /undefined|NaN/);
        }
        assert.doesNotMatch(view.row(), /-\d/);
    });
}

test("a clock set back into the review keeps the summary's row its width", (t) => {
    const view = mount(t);
    view.publish(review(1, 2));
    view.compact();
    view.row();
    view.tick(5000);
    view.publish();
    view.row();

    view.setClock(START + 1000);

    const actual = view.row();
    assert.equal(visibleWidth(actual), 100, actual);
    assert.match(actual, /Compacting… 241k tokens · 5\.0s/);
});
