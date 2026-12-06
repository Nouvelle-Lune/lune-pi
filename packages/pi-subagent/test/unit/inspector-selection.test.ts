import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";

import { SubagentInspector } from "../../src/inspector/inspector.ts";
import {
    BODY_TOP,
    paintScrollbar,
    paintSelectedRow,
    paneGeometry,
} from "../../src/inspector/layout.ts";
import type { RunManager } from "../../src/run/run-manager.ts";
import {
    assistantMessage,
    fakeCtx,
    fakeTheme,
    parentSession,
    tempAgentDir,
    turn,
    userMessage,
} from "./support.ts";

const ROWS = 24;
const WIDTH = 120;
const IDS = ["aaaa0001", "aaaa0002", "aaaa0003"] as const;
const ESCAPE = "\x1b";

/**
 * Marks styles with zero-width APC sequences: visible `<color:text>` tags would count as columns
 * and truncate the narrow list rows.
 */
function markedTheme(): Theme {
    const mark = (name: string, text: string) => `\x1b_${name}\x07${text}\x1b_/${name}\x07`;

    return {
        ...fakeTheme(),
        fg: (color: string, text: string) => mark(color, text),
        bg: (color: string, text: string) => mark(`bg-${color}`, text),
        bold: (text: string) => mark("bold", text),
    } as unknown as Theme;
}

/** Three runs in one parent session; `open` creates an inspector as `/agents` does. */
function fixture(t: TestContext, theme: Theme = fakeTheme()) {
    const agentDir = tempAgentDir(t);
    const session = parentSession(t, agentDir);

    for (const id of IDS) {
        session.spawn(id, {
            messages: [userMessage("Task."), assistantMessage("Answer.")],
            turns: [turn()],
        });
    }

    const { ctx } = fakeCtx({ sessionManager: session.sessionManager, theme });
    const manager = session.manager();
    const open = (target: RunManager = manager) => {
        const inspector = new SubagentInspector(
            { ctx, manager: target, onSeen: () => undefined },
            () => undefined,
            () => undefined,
            () => ROWS,
        );

        t.after(() => inspector.dispose());

        const panes = () =>
            inspector
                .render(WIDTH)
                .slice(BODY_TOP, BODY_TOP + paneGeometry(WIDTH, ROWS).bodyHeight)
                // The frame and inner divider are styled too; their marks would stay in both panes.
                .map((line) => line.replace(/\x1b_\/?(?:border|borderMuted)\x07/g, "").split("│"));

        return {
            inspector,
            /** The list rows without the cell padding. */
            list: () =>
                panes()
                    .map((parts) => parts[1]!.slice(1).trimEnd())
                    .filter((row) => row !== ""),
            heading: () => panes()[0]![2]!.trim(),
        };
    };

    return { session, manager, open };
}

/** The run the list marks and the run the right pane shows. */
function selection(view: { list(): string[]; heading(): string }) {
    return {
        marked: view
            .list()
            .filter((row) => row.startsWith("›"))
            .map((row) => IDS.find((id) => row.includes(id))),
        shown: view.heading().split(" · ")[0],
    };
}

/** The listed run IDs from top to bottom. */
const listed = (view: { list(): string[] }) =>
    view.list().map((row) => IDS.find((id) => row.includes(id)));

const selected = (id: string) => ({ marked: [id], shown: id });

test("reopening after the inspector was disposed returns to the run selected at that time", (t) => {
    const { open } = fixture(t);
    const first = open();

    first.inspector.render(WIDTH);
    first.inspector.handleInput("j");
    first.inspector.dispose();

    const actual = selection(open());

    assert.deepEqual(actual, selected("aaaa0002"));
});

test("reopening after Esc closed the inspector returns to the run selected at that time", (t) => {
    const { open } = fixture(t);
    const first = open();

    first.inspector.render(WIDTH);
    first.inspector.handleInput("j");
    first.inspector.handleInput("j");
    first.inspector.handleInput(ESCAPE);

    const actual = selection(open());

    assert.deepEqual(actual, selected("aaaa0003"));
});

test("a manager with nothing remembered opens the first listed run", (t) => {
    const { session, open } = fixture(t);
    const first = open();

    first.inspector.render(WIDTH);
    first.inspector.handleInput("j");
    first.inspector.dispose();

    // A new session gets a new manager, so the selection does not carry over.
    const actual = selection(open(session.manager()));

    assert.deepEqual(actual, selected("aaaa0001"));
});

test("a remembered run that is no longer listed falls back to the first listed run", (t) => {
    const { manager, open } = fixture(t);

    manager.inspectorRunId = "gone0000";

    const view = open();
    const actual = selection(view);

    assert.deepEqual(actual, selected("aaaa0001"));

    // The fallback is a real selection: the keys move on from it.
    view.inspector.handleInput("j");
    assert.deepEqual(selection(view), selected("aaaa0002"));
});

test("only the selected list row has an accent arrow, bold title, and userMessageBg background", (t) => {
    const { open } = fixture(t, markedTheme());
    const view = open();

    view.inspector.render(WIDTH);
    view.inspector.handleInput("j");

    // Read the left pane cells before any slice(1) so leading background APC tags stay intact.
    const rows = view.inspector
        .render(WIDTH)
        .slice(BODY_TOP, BODY_TOP + paneGeometry(WIDTH, ROWS).bodyHeight)
        .map((line) =>
            line
                .replace(/\x1b_\/?(?:border|borderMuted)\x07/g, "")
                .split("│")[1]!
                .replace(/\x1b_([^\x07]*)\x07/g, "<$1>"),
        )
        .filter((row) => row.trim() !== "");

    assert.equal(rows.length, 3);

    for (const [index, row] of rows.entries()) {
        const title = `<text>${IDS[index]}</text>`;

        if (index === 1) {
            assert.match(row, /^<bg-userMessageBg> <accent>›<\/accent>/);
            assert.ok(row.includes(`<bold>${title}</bold>`), row);
            assert.match(row, /<\/bg-userMessageBg> $/);
        } else {
            assert.doesNotMatch(row, /<bg-/, row);
            assert.ok(row.startsWith("   <"), row);
            assert.ok(row.includes(title), row);
            assert.doesNotMatch(row, /›|<bold>/, row);
        }
    }
});

test("a first open without a remembered run selects the first row, a running run when one exists", (t) => {
    const { manager, open } = fixture(t);

    manager.branchRun("aaaa0003").state = "running";

    const view = open();

    assert.deepEqual(listed(view), ["aaaa0003", "aaaa0001", "aaaa0002"]);
    assert.deepEqual(selection(view), selected("aaaa0003"));
});

test("the selected run stays selected while its row moves as it starts and ends a turn", (t) => {
    const { manager, open } = fixture(t);
    const view = open();

    view.inspector.render(WIDTH);
    view.inspector.handleInput("j");

    manager.branchRun("aaaa0003").state = "running";

    assert.deepEqual(listed(view), ["aaaa0003", "aaaa0001", "aaaa0002"]);
    assert.deepEqual(selection(view), selected("aaaa0002"));

    manager.branchRun("aaaa0002").state = "running";

    assert.deepEqual(listed(view), ["aaaa0002", "aaaa0003", "aaaa0001"]);
    assert.deepEqual(selection(view), selected("aaaa0002"));

    manager.branchRun("aaaa0002").state = "idle";

    assert.deepEqual(listed(view), ["aaaa0003", "aaaa0001", "aaaa0002"]);
    assert.deepEqual(selection(view), selected("aaaa0002"));
});

test("a click selects the run its row showed in the last frame, even when the order changed after it", (t) => {
    const { manager, open } = fixture(t);
    const view = open();
    view.inspector.render(WIDTH);

    // No render follows, so the user still sees aaaa0001, aaaa0002, aaaa0003.
    manager.branchRun("aaaa0003").state = "running";

    const result = view.inspector.handleMouse({
        type: "press",
        button: "left",
        x: 3,
        y: BODY_TOP + 1,
    } as TuiMouseEvent);

    assert.deepEqual(result, { handled: true });
    assert.deepEqual(selection(view), selected("aaaa0002"));
});

test("inspector frame uses rounded corners in border and inner rules/divider in borderMuted", (t) => {
    const { open } = fixture(t, markedTheme());
    const view = open();
    const lines = view.inspector
        .render(WIDTH)
        .map((line) => line.replace(/\x1b_([^\x07]*)\x07/g, "<$1>"));
    const bodyRows = lines.slice(BODY_TOP, BODY_TOP + paneGeometry(WIDTH, ROWS).bodyHeight);

    assert.match(lines[0]!, /^<border>╭─+╮<\/border>$/);
    assert.match(lines.at(-1)!, /^<border>╰─+╯<\/border>$/);
    assert.match(
        lines[2]!,
        /^<border>├<\/border><borderMuted>─+┬─+<\/borderMuted><border>┤<\/border>$/,
    );
    assert.match(
        lines.at(-3)!,
        /^<border>├<\/border><borderMuted>─+┴─+<\/borderMuted><border>┤<\/border>$/,
    );
    assert.ok(bodyRows.every((line) => line.includes("<borderMuted>│</borderMuted>")));
});

test("paintSelectedRow reapplies userMessageBg across ANSI resets and leaves the scrollbar column unpainted", () => {
    const theme = {
        ...fakeTheme(),
        bg: (color: string, value: string) => `[${color}:${value}]`,
    } as unknown as Theme;

    const row = " \x1b[33m›\x1b[39m \x1b[1maaaa0001\x1b[0m    ";
    const actual = paintSelectedRow(theme, row);

    assert.equal(
        actual,
        "[userMessageBg: ]\x1b[33m[userMessageBg:›]\x1b[39m[userMessageBg: ]\x1b[1m[userMessageBg:aaaa0001]\x1b[0m[userMessageBg:   ] ",
    );
});

test("paintScrollbar replaces the last column safely when a row ends with an ANSI reset", () => {
    const theme = {
        ...fakeTheme(),
        fg: (color: string, value: string) =>
            color === "scrollbarThumb" ? `\x1b[37m${value}\x1b[39m` : `\x1b[90m${value}\x1b[39m`,
    } as unknown as Theme;

    const rows = ["\x1b[48;5;236mselected\x1b[49m", "plain     ", "tail      "];
    const actual = paintScrollbar(theme, rows, 0, 3, 10);

    assert.equal(visibleWidth(actual[0]!), visibleWidth(rows[0]!));
    assert.equal(visibleWidth(actual[1]!), visibleWidth(rows[1]!));
    assert.equal(visibleWidth(actual[2]!), visibleWidth(rows[2]!));
    assert.ok(actual[0]!.endsWith("\x1b[37m┃\x1b[39m"));
    assert.ok(actual[1]!.endsWith("\x1b[37m┃\x1b[39m"));
    assert.ok(actual[2]!.endsWith("\x1b[90m│\x1b[39m"));
    assert.doesNotMatch(actual[0]!, /\x1b\[48;5;236mselecte[^\x1b]*\x1b\[49/);
});
