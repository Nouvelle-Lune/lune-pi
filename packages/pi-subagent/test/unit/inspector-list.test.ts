import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import { SubagentInspector } from "../../src/inspector/inspector.ts";
import { BODY_TOP, paneGeometry } from "../../src/inspector/layout.ts";
import { definitionsDir, runSessionFile } from "../../src/paths.ts";
import { RUN_ENTRY_TYPE, type SpawnEntryData, type TurnRecord } from "../../src/run/types.ts";
import {
    assistantMessage,
    fakeCtx,
    fakeTheme,
    parentSession,
    tempAgentDir,
    turn,
    userMessage,
    writeRunFile,
    type RunFileSpec,
} from "./support.ts";

const ROWS = 24;
/** The overlay's minimum width, where the list pane is at its narrowest. */
const NARROW = 72;
const WIDE = 140;
const LONG = "abcdefghijklmnopqrstuvwxyz";

interface ListedRun {
    title: string;
    turns?: TurnRecord[];
    /** Set on the restored run: a file cannot describe a turn that is still in progress. */
    running?: boolean;
    /** Spawned by another parent session, as after /fork or /clone. */
    inherited?: boolean;
    /** On an abandoned branch; these runs come first in the list of specs. */
    elsewhere?: boolean;
    /** Started from an agent definition file of this scope; the title is then the agent's title. */
    agent?: "user" | "project";
}

const reported = (status: "done" | "needs_input" | "blocked") =>
    turn({ report: { status, summary: "ok" } });

/** Runs in a real manager, listed by an inspector over a plain or custom theme. */
function panel(
    t: TestContext,
    runs: ListedRun[],
    options: { otherBranch?: boolean; theme?: Theme } = {},
) {
    const agentDir = tempAgentDir(t);
    const session = parentSession(t, agentDir);
    const ids = runs.map((_, index) => `aaaa${String(index + 1).padStart(4, "0")}`);

    runs.forEach(({ title, turns = [reported("done")], inherited, elsewhere, agent }, index) => {
        const id = ids[index]!;

        // The first run after the abandoned ones starts a new branch from the root.
        if (!elsewhere && index > 0 && runs[index - 1]!.elsewhere) {
            session.sessionManager.resetLeaf();
        }

        const spec: RunFileSpec = {
            snapshot: {
                title,
                ...(agent && {
                    definition: {
                        name: "reviewer",
                        body: "Review.",
                        file:
                            agent === "user"
                                ? join(definitionsDir(agentDir), "reviewer.md")
                                : "/work/.pi/lune-subagents/reviewer.md",
                    },
                }),
            },
            // A run without an ended turn has no messages, or it would restore as interrupted.
            messages: turns.length > 0 ? [userMessage("Task."), assistantMessage("Answer.")] : [],
            turns,
        };

        if (!inherited) {
            session.spawn(id, spec);
            return;
        }

        writeRunFile(agentDir, "other-parent", id, spec);

        const data: SpawnEntryData = {
            runId: id,
            sessionFile: runSessionFile("other-parent", id, agentDir),
            parentSessionId: "other-parent",
        };

        session.sessionManager.appendCustomEntry(RUN_ENTRY_TYPE, data);
    });

    const { ctx } = fakeCtx({
        sessionManager: session.sessionManager,
        theme: options.theme ?? fakeTheme(),
    });
    const manager = session.manager();

    const listed = [...manager.branchRuns(), ...manager.otherBranchRuns()];

    runs.forEach(({ running }, index) => {
        if (running) {
            listed.find((run) => run.id === ids[index])!.state = "running";
        }
    });

    if (options.otherBranch) {
        session.sessionManager.resetLeaf();
    }

    const inspector = new SubagentInspector(
        { ctx, manager, onSeen: () => undefined },
        () => undefined,
        () => undefined,
        () => ROWS,
    );

    t.after(() => inspector.dispose());

    const panes = (width: number) =>
        inspector
            .render(width)
            .slice(BODY_TOP, BODY_TOP + paneGeometry(width, ROWS).bodyHeight)
            .map((line) => line.split("│"));

    return {
        inspector,
        manager,
        /** The list cells with their padding, so the right edge of each status is visible. */
        list: (width: number) =>
            panes(width)
                .map((parts) => parts[1]!)
                .filter((cell) => cell.trim() !== ""),
        heading: (width: number) => panes(width)[0]![2]!.trim(),
        screen: (width: number) => inspector.render(width).join("\n"),
    };
}

test("the narrowest list cuts only the title and shows every status whole at the right", (t) => {
    const { list } = panel(t, [
        { title: LONG },
        { title: LONG, turns: [reported("needs_input")] },
        { title: LONG, turns: [reported("blocked")] },
        { title: LONG, turns: [turn({ state: "failed", error: "boom" })] },
        { title: LONG, turns: [turn({ state: "interrupted" })] },
        { title: LONG, turns: [turn({ cutShort: true })] },
        { title: LONG, running: true },
    ]);
    // The running run leads the list; the settled runs keep their start order below it.
    const expected = [
        " › ◐ abcdefg… running ",
        "   ● abcdefghij… done ",
        "   ● abc… needs_input ",
        "   ● abcdefg… blocked ",
        "   ● abcdefgh… failed ",
        "   ○ abc… interrupted ",
        "   ● abcdefghij… idle ",
    ];

    const actual = list(NARROW);

    assert.equal(paneGeometry(NARROW, ROWS).leftWidth, 22);
    assert.deepEqual(actual, expected);
});

test("running runs lead the current branch in start order, then settled runs, then other branches by the same rule", (t) => {
    const { list } = panel(t, [
        { title: "e1", elsewhere: true },
        { title: "e2", elsewhere: true, running: true },
        { title: "h1" },
        { title: "h2", running: true },
        { title: "h3" },
        { title: "h4", running: true },
    ]);
    const expected = ["h2", "h4", "h1", "h3", "e2", "e1"];

    const actual = list(WIDE).map((row) => /[●◐↪] (\S+)/.exec(row)![1]);

    assert.deepEqual(actual, expected);
});

test("a short title is padded so that the status ends at the right edge of a wide list", (t) => {
    const { list } = panel(t, [
        { title: "reviewer" },
        { title: "reviewer", turns: [reported("needs_input")] },
    ]);
    const expected = [
        ` › ● reviewer${" ".repeat(18)}done `,
        `   ● reviewer${" ".repeat(11)}needs_input `,
    ];

    const actual = list(WIDE);

    assert.equal(paneGeometry(WIDE, ROWS).leftWidth, 36);
    assert.deepEqual(actual, expected);
});

test("a title is cut only when it no longer fits one column before the status", (t) => {
    const { list } = panel(t, [{ title: "abcdefghijk" }, { title: "abcdefghijkl" }]);
    const expected = [" › ● abcdefghijk done ", "   ● abcdefghij… done "];

    const actual = list(NARROW);

    assert.deepEqual(actual, expected);
});

test("a title of double-width characters keeps the status at the right edge", (t) => {
    const { list } = panel(t, [{ title: "审查差异并报告所有发现的问题" }]);

    const row = list(NARROW)[0]!;

    assert.equal(visibleWidth(row), 22);
    assert.match(row, /^ › ● 审查差异并… +done $/);
});

test("the list shows the report only for an idle run with an ended turn", (t) => {
    const { list } = panel(t, [
        { title: "running", running: true, turns: [reported("blocked")] },
        {
            title: "failed",
            turns: [
                turn({ state: "failed", error: "boom", report: { status: "done", summary: "ok" } }),
            ],
        },
        {
            title: "stopped",
            turns: [turn({ state: "interrupted", report: { status: "done", summary: "ok" } })],
        },
        { title: "silent", turns: [turn()] },
        { title: "fresh", turns: [] },
    ]);
    const expected = [
        "› ◐ running running",
        "● failed failed",
        "○ stopped interrupted",
        "● silent done",
        "● fresh idle",
    ];

    // The padding has its own tests; here only the words of each row matter.
    const actual = list(WIDE).map((row) => row.trim().replace(/(\S) {2,}/, "$1 "));

    assert.deepEqual(actual, expected);
});

test("a run of another branch has the same row with its own marker", (t) => {
    const { list } = panel(t, [{ title: LONG }], { otherBranch: true });

    const actual = list(NARROW);

    assert.deepEqual(actual, [" › ↪ abcdefghij… done "]);
});

test("a list with a scrollbar still shows every status whole", (t) => {
    const runs = Array.from({ length: 20 }, () => ({
        title: LONG,
        turns: [reported("needs_input")],
    }));
    const { inspector } = panel(t, runs);
    const { bodyHeight, leftWidth } = paneGeometry(NARROW, ROWS);

    // The scrollbar track is drawn with the border's character, so the pane is cut by column.
    const rows = inspector
        .render(NARROW)
        .slice(BODY_TOP, BODY_TOP + bodyHeight)
        .map((line) => line.slice(1, 1 + leftWidth));

    for (const row of rows) {
        assert.match(row, /^ [› ] ● abc… needs_input[│┃]$/);
    }
});

test("an inherited run is labelled read-only in the heading of the selection, not in the list", (t) => {
    const { inspector, list, heading } = panel(t, [
        { title: "inherited", inherited: true },
        { title: "own" },
    ]);
    const expectedList = [` › ● inherited${" ".repeat(17)}done `, `   ● own${" ".repeat(23)}done `];

    assert.deepEqual(list(WIDE), expectedList);
    assert.equal(heading(WIDE), "inherited · aaaa0001 · idle · done · read-only");

    inspector.handleInput("j");

    assert.equal(heading(WIDE), "own · aaaa0002 · idle · done");
});

test("an inherited run of another branch carries both heading labels", (t) => {
    const { heading } = panel(t, [{ title: "inherited", inherited: true }], { otherBranch: true });

    const actual = heading(WIDE);

    assert.equal(actual, "inherited · aaaa0001 · idle · done · other branch · read-only");
});

test("a custom agent's run has the marker of an inline run: filled when settled, ringed when running, for both scopes", (t) => {
    const { list } = panel(t, [
        { title: "user-running", agent: "user", running: true },
        { title: "project-running", agent: "project", running: true },
        { title: "user-settled", agent: "user" },
        { title: "project-settled", agent: "project" },
        { title: "inline-running", running: true },
        { title: "inline-settled" },
    ]);

    const actual = list(WIDE).map((row) => /^ [› ] (\S) (\S+)/.exec(row)!.slice(1, 3));

    assert.deepEqual(actual, [
        ["◐", "user-running"],
        ["◐", "project-running"],
        ["◐", "inline-running"],
        ["●", "user-settled"],
        ["●", "project-settled"],
        ["●", "inline-settled"],
    ]);
});

test("a run of another branch keeps the arrow marker whether or not a custom agent started it", (t) => {
    const { list } = panel(
        t,
        [
            { title: "agent-run", agent: "user" },
            { title: "project-run", agent: "project", running: true },
            { title: "inline-run" },
        ],
        { otherBranch: true },
    );

    const actual = list(WIDE).map((row) => /^ [› ] (\S) (\S+)/.exec(row)!.slice(1, 3));

    assert.deepEqual(actual, [
        ["↪", "project-run"],
        ["↪", "agent-run"],
        ["↪", "inline-run"],
    ]);
});

test("a custom agent's row clips the title and aligns the status exactly like an inline row", (t) => {
    const { list } = panel(t, [
        { title: LONG, agent: "user" },
        { title: LONG, agent: "project", turns: [reported("needs_input")] },
        { title: LONG, agent: "user", running: true },
    ]);
    const expected = [" › ◐ abcdefg… running ", "   ● abcdefghij… done ", "   ● abc… needs_input "];

    const actual = list(NARROW);

    assert.deepEqual(actual, expected);
});

test("each left-pane row colors its marker and status consistently, and dims only the marker when dimmed", (t) => {
    const mark = (name: string, value: string) => `\x1b_${name}\x07${value}\x1b_/${name}\x07`;
    const zeroWidthTaggedTheme = {
        fg: (color: string, value: string) => mark(color, value),
        bg: (_color: string, value: string) => value,
        bold: (value: string) => value,
        italic: (value: string) => value,
        style: (value: string) => value,
        colors: {},
    } as unknown as Theme;

    const fx = panel(
        t,
        [
            { title: "else-done", elsewhere: true },
            { title: "else-wait", elsewhere: true, turns: [reported("needs_input")] },
            { title: "cur-run", running: true },
            { title: "cur-done" },
            { title: "cur-wait", turns: [reported("needs_input")] },
            { title: "cur-block", turns: [reported("blocked")] },
            { title: "cur-fail", turns: [turn({ state: "failed", error: "boom" })] },
            { title: "cur-stop", turns: [turn({ state: "interrupted" })] },
            { title: "arch-done" },
        ],
        { theme: zeroWidthTaggedTheme },
    );
    const archivedRun = fx.manager.branchRuns().find((run) => run.title === "arch-done")!;

    fx.manager.archive([archivedRun], "user");
    fx.manager.inspectorArchiveOpen = true;

    const screen = fx.screen(WIDE).replace(/\x1b_([^\x07]*)\x07/g, "<$1>");

    // Current-branch unarchived rows share one color on marker and status.
    assert.match(
        screen,
        /<warning>◐<\/warning> <text>cur-run<\/text> +<warning>running<\/warning>/,
    );
    assert.match(screen, /<success>●<\/success> <text>cur-done<\/text> +<success>done<\/success>/);
    assert.match(
        screen,
        /<accent>●<\/accent> <text>cur-wait<\/text> +<accent>needs_input<\/accent>/,
    );
    assert.match(screen, /<error>●<\/error> <text>cur-block<\/text> +<error>blocked<\/error>/);
    assert.match(screen, /<error>●<\/error> <text>cur-fail<\/text> +<error>failed<\/error>/);
    assert.match(screen, /<dim>○<\/dim> <text>cur-stop<\/text> +<dim>interrupted<\/dim>/);

    // Dimmed rows (other branch or archived) dim the marker while preserving the status color.
    assert.match(screen, /<dim>↪<\/dim> <muted>else-done<\/muted> +<success>done<\/success>/);
    assert.match(screen, /<dim>↪<\/dim> <muted>else-wait<\/muted> +<accent>needs_input<\/accent>/);
    assert.match(screen, /<dim>●<\/dim> <muted>arch-done<\/muted> +<success>done<\/success>/);
});
