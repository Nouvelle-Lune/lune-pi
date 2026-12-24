import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { TuiMouseEvent } from "@earendil-works/pi-tui";

import { SubagentInspector } from "../../src/inspector/inspector.ts";
import { BODY_TOP, paneGeometry } from "../../src/inspector/layout.ts";
import { ARCHIVE_ENTRY_TYPE } from "../../src/run/types.ts";
import { createRepo, git } from "../harness/git.ts";
import { until } from "../harness/wait.ts";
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
const WIDE = 140;
const NARROW = 72;
const TITLES = ["Alpha", "Beta", "Gamma"] as const;
const done = turn({ report: { status: "done", summary: "ok" } });

/** Three settled runs, started in the order of `TITLES`, in a real manager. */
function fixture(t: TestContext, titles: readonly string[] = TITLES) {
    const session = parentSession(t, tempAgentDir(t));

    titles.forEach((title, index) => {
        session.spawn(`aaaa000${index + 1}`, {
            snapshot: { title },
            messages: [userMessage("Task."), assistantMessage("Answer.")],
            turns: [done],
        });
    });

    const { ctx } = fakeCtx({ sessionManager: session.sessionManager, theme: fakeTheme() });
    const manager = session.manager();
    const run = (title: string) =>
        manager.branchRuns().find((candidate) => candidate.title === title)!;
    const open = () => {
        const inspector = new SubagentInspector(
            { ctx, manager, onSeen: () => undefined },
            () => undefined,
            () => undefined,
            () => ROWS,
        );

        t.after(() => inspector.dispose());

        const frame = (width = WIDE) => inspector.render(width);
        const list = (width = WIDE) =>
            frame(width)
                .slice(BODY_TOP, BODY_TOP + paneGeometry(width, ROWS).bodyHeight)
                .map((line) => line.split("│")[1]!.slice(1).trimEnd())
                .filter((row) => row !== "");
        const right = (width = WIDE) =>
            frame(width)
                .slice(BODY_TOP, BODY_TOP + paneGeometry(width, ROWS).bodyHeight)
                .map((line) => line.split("│")[2]!.trim())
                .join(" ");
        const has = (text: string, width = WIDE) =>
            frame(width).some((line) => line.includes(text));
        const click = (row: number) =>
            inspector.handleMouse({
                type: "press",
                button: "left",
                x: 3,
                y: BODY_TOP + row,
            } as TuiMouseEvent);

        return {
            inspector,
            frame,
            list,
            right,
            has,
            click,
            /** The list as `[marker, name]` pairs: `›` for the selected row. */
            rows: (width = WIDE) =>
                list(width).map((row) => {
                    const name = [...TITLES, "archived"].find((title) => row.includes(title));

                    return `${row.startsWith("›") ? "›" : " "}${name}`;
                }),
            header: (width = WIDE) =>
                frame(width)
                    .find((line) => line.includes("Subagents"))!
                    .replace(/[│╭╮]/g, "")
                    .trim(),
            footer: (width = WIDE) =>
                frame(width)
                    .find((line) => line.includes("Esc close"))!
                    .replace(/│/g, "")
                    .trim(),
        };
    };
    const archiveEntries = () =>
        session.pi.entries.filter((entry) => entry.customType === ARCHIVE_ENTRY_TYPE);

    return { session, manager, run, open, archiveEntries };
}

test("a archives the selected settled run by the user and shows the fold row in its place", (t) => {
    const { open, archiveEntries, manager } = fixture(t);
    const view = open();

    view.frame();
    view.inspector.handleInput("a");

    assert.deepEqual(view.rows(), ["›Beta", " Gamma", " archived"]);
    assert.equal(view.has("Archived Alpha."), true);
    assert.deepEqual(
        archiveEntries().map((entry) => entry.data),
        [{ runIds: ["aaaa0001"], archived: true, by: "user" }],
    );
    assert.equal(manager.inspectorArchiveOpen, false);
});

test("the fold row shows the count and show or hide, and Enter on it toggles the archived runs", (t) => {
    const { open, manager, run } = fixture(t);

    manager.archive([run("Alpha"), run("Gamma")], "user");

    const view = open();

    assert.deepEqual(view.rows(), ["›Beta", " archived"]);
    assert.match(view.list()[1]!, /^ {4}2 archived +show$/);

    view.inspector.handleInput("j");
    view.inspector.handleInput("\r");

    assert.equal(manager.inspectorArchiveOpen, true);
    assert.deepEqual(view.rows(), [" Beta", "›archived", " Alpha", " Gamma"]);
    assert.match(view.list()[1]!, /^› {3}2 archived +hide$/);

    view.inspector.handleInput("\r");

    assert.equal(manager.inspectorArchiveOpen, false);
    assert.deepEqual(view.rows(), [" Beta", "›archived"]);
});

test("a click on the fold row selects and toggles it, and a new inspector keeps the open state", (t) => {
    const { open, manager, run } = fixture(t);

    assert.equal(manager.inspectorArchiveOpen, false);
    manager.archive([run("Beta")], "main-agent");

    const first = open();

    first.frame();
    // Rows: Alpha, Gamma, fold.
    const result = first.click(2);

    assert.deepEqual(result, { handled: true });
    assert.deepEqual(first.rows(), [" Alpha", " Gamma", "›archived", " Beta"]);

    first.inspector.dispose();

    const second = open();

    assert.deepEqual(second.rows().includes(" Beta"), true);
    assert.equal(manager.inspectorArchiveOpen, true);
});

test("archived runs are listed in start order after the fold row and read in the right pane", (t) => {
    const { open, manager, run } = fixture(t);

    manager.archive([run("Gamma"), run("Alpha")], "user");
    manager.inspectorArchiveOpen = true;

    const view = open();

    assert.deepEqual(view.rows(), ["›Beta", " archived", " Alpha", " Gamma"]);

    view.inspector.handleInput("j");
    view.inspector.handleInput("j");

    assert.deepEqual(view.rows(), [" Beta", " archived", "›Alpha", " Gamma"]);
    assert.match(view.right(), /aaaa0001/);
});

test("a on an archived run restores it and tells so", (t) => {
    const { open, manager, run, archiveEntries } = fixture(t);

    manager.archive([run("Alpha")], "main-agent");
    manager.inspectorArchiveOpen = true;

    const view = open();

    // Rows: Beta, Gamma, fold, Alpha.
    view.inspector.handleInput("j");
    view.inspector.handleInput("j");
    view.inspector.handleInput("j");
    view.inspector.handleInput("a");

    assert.equal(manager.archivedBy(run("Alpha")), undefined);
    assert.equal(view.has("Restored Alpha."), true);
    assert.deepEqual(archiveEntries().at(-1)!.data, {
        runIds: ["aaaa0001"],
        archived: false,
        by: "user",
    });
    assert.deepEqual(view.rows(), ["›Alpha", " Beta", " Gamma"]);
});

test("a on a running run warns and changes nothing", (t) => {
    const { open, run, archiveEntries } = fixture(t);

    run("Alpha").state = "running";

    const view = open();

    view.frame();
    view.inspector.handleInput("a");

    assert.equal(view.has("A running run cannot be archived."), true);
    assert.deepEqual(archiveEntries(), []);
    assert.deepEqual(view.rows(), ["›Alpha", " Beta", " Gamma"]);
});

test("A archives every settled run in one entry and keeps the running one", (t) => {
    const { open, run, archiveEntries } = fixture(t);

    run("Beta").state = "running";

    const view = open();

    view.frame();
    view.inspector.handleInput("A");

    assert.equal(view.has("Archived 2 runs. 1 kept: running or report not yet delivered."), true);
    assert.deepEqual(
        archiveEntries().map((entry) => entry.data),
        [{ runIds: ["aaaa0001", "aaaa0003"], archived: true, by: "user" }],
    );
    assert.deepEqual(view.rows(), ["›Beta", " archived"]);
});

test("A keeps a settled run whose report is not yet delivered and says how many it kept", (t) => {
    const { open, run, manager, archiveEntries } = fixture(t);

    // The ended turn of Beta is queued for the main agent.
    manager.onTurnEnd(run("Beta"), done);
    assert.equal(manager.reportPending(run("Beta")), true);

    const view = open();

    view.frame();
    view.inspector.handleInput("A");

    assert.equal(view.has("Archived 2 runs. 1 kept: running or report not yet delivered."), true);
    assert.deepEqual(
        archiveEntries().map((entry) => (entry.data as { runIds: string[] }).runIds),
        [["aaaa0001", "aaaa0003"]],
    );
    assert.equal(manager.archivedBy(run("Beta")), undefined);
});

test("A says so when no run is settled with a delivered report, and writes nothing", (t) => {
    const { open, run, manager, archiveEntries } = fixture(t, ["Alpha", "Beta"]);

    run("Alpha").state = "running";
    manager.onTurnEnd(run("Beta"), done);

    const view = open();

    view.frame();
    view.inspector.handleInput("A");

    assert.equal(view.has("No settled runs with a delivered report to archive."), true);
    assert.deepEqual(archiveEntries(), []);
});

test("A archives one run with the singular notice", (t) => {
    const { open } = fixture(t, ["Alpha"]);
    const view = open();

    view.frame();
    view.inspector.handleInput("A");

    assert.equal(view.has("Archived 1 run."), true);
});

test("after a row leaves, the row that took its place is selected, else the previous one, else the fold row", (t) => {
    const { open } = fixture(t);
    const view = open();

    view.frame();
    view.inspector.handleInput("j");
    view.inspector.handleInput("a");

    // Beta left; Gamma took its place.
    assert.deepEqual(view.rows(), [" Alpha", "›Gamma", " archived"]);

    view.inspector.handleInput("a");

    // Gamma was last; the previous row is selected.
    assert.deepEqual(view.rows(), ["›Alpha", " archived"]);

    view.inspector.handleInput("a");

    assert.deepEqual(view.rows(), ["›archived"]);
    assert.match(view.right(), /^Archived runs are hidden from the Dock/);
});

test("the right pane explains the fold row, and archive keys that need a run do nothing on it", (t) => {
    const { open, manager, run, archiveEntries } = fixture(t);

    manager.archive([run("Alpha")], "user");

    const view = open();

    view.frame();
    view.inspector.handleInput("j");
    view.inspector.handleInput("j");

    assert.equal(view.rows().at(-1), "›archived");
    assert.match(view.right(), /Archived runs are hidden from the Dock and from the main agent's/);

    const before = archiveEntries().length;

    view.inspector.handleInput("a");

    assert.equal(archiveEntries().length, before);
});

test("the header counts only unarchived runs and adds the archived count", (t) => {
    const { open, manager, run } = fixture(t);
    const view = open();

    assert.match(view.header(), /3 on this branch$/);

    manager.archive([run("Alpha")], "user");

    assert.match(view.header(), /2 on this branch · 1 archived$/);

    manager.inspectorArchiveOpen = true;

    assert.match(view.header(), /2 on this branch · 1 archived$/);
});

test("the footer offers a archive on a settled run, a restore on an archived one, and none on a running one", (t) => {
    const { open, manager, run } = fixture(t);

    run("Gamma").state = "running";

    const view = open();

    // Running runs lead the list, so Gamma is selected.
    assert.deepEqual(view.rows()[0], "›Gamma");
    assert.doesNotMatch(view.footer(), /a archive(?! settled)/);
    assert.match(view.footer(), /A archive settled/);

    view.inspector.handleInput("j");

    assert.match(view.footer(), / {2}a archive {2}/);

    manager.archive([run("Alpha")], "user");
    manager.inspectorArchiveOpen = true;
    // Rows: Gamma, Beta, fold, Alpha.
    view.inspector.handleInput("j");
    view.inspector.handleInput("j");

    assert.match(view.footer(), /a restore/);
    assert.doesNotMatch(view.footer(), /a archive(?! settled)/);
});

test("the footer on the fold row offers Enter show or hide", (t) => {
    const { open, manager, run } = fixture(t, ["Alpha"]);

    manager.archive([run("Alpha")], "user");

    const view = open();

    assert.match(view.footer(), /Enter show/);
    assert.doesNotMatch(view.footer(), /A archive settled/);

    view.inspector.handleInput("\r");

    assert.match(view.footer(), /Enter hide/);
});

test("a narrow footer drops whole hints and never cuts one", (t) => {
    const { open } = fixture(t);
    const view = open();
    const hints = [
        "↑↓ run",
        "⇧↑↓ scroll",
        "Home/End",
        "Enter chat",
        "d details",
        "x stop",
        "a archive",
        "A archive settled",
        "Esc close",
    ];
    const wide = view.footer(WIDE).split("  ");
    const narrow = view.footer(NARROW).split("  ");

    assert.deepEqual(wide, hints);
    assert.equal(narrow.length < wide.length, true);

    for (const hint of narrow) {
        assert.equal(hints.includes(hint), true, `cut hint: ${hint}`);
    }

    assert.equal(narrow.includes("a archive"), true);
});

test("footer hints color keys with text and actions with muted", (t) => {
    const session = parentSession(t, tempAgentDir(t));
    session.spawn("aaaa0001", {
        snapshot: { title: "Alpha" },
        messages: [userMessage("Task."), assistantMessage("Answer.")],
        turns: [done],
    });
    const { ctx } = fakeCtx({
        sessionManager: session.sessionManager,
        theme: fakeTheme({ tag: true }),
    });
    const inspector = new SubagentInspector(
        { ctx, manager: session.manager(), onSeen: () => undefined },
        () => undefined,
        () => undefined,
        () => ROWS,
    );
    t.after(() => inspector.dispose());

    const footer = inspector.render(260).at(-2)!;
    assert.match(
        footer,
        /<text:↑↓> <muted:run> {2}<text:⇧↑↓> <muted:scroll> {2}<text:Home\/End> {2}<text:Enter> <muted:chat>/,
    );
    assert.match(
        footer,
        /<text:a> <muted:archive> {2}<text:A> <muted:archive settled> {2}<text:Esc> <muted:close>/,
    );
});

for (const key of ["a", "A"]) {
    test(`${key} removes an unchanged worktree and keeps a changed one`, async (t) => {
        const agentDir = tempAgentDir(t);
        const session = parentSession(t, agentDir);
        const repo = join(agentDir, "..", "repo");
        const baseCommit = createRepo(repo, { "a.txt": "a\n" });
        const worktrees = ["clean", "dirty"].map((name, index) => {
            const path = join(agentDir, "..", name);

            git(repo, "worktree", "add", "--quiet", "--detach", path, baseCommit);
            session.spawn(`aaaa000${index + 1}`, {
                snapshot: {
                    title: name,
                    isolation: "worktree",
                    cwd: path,
                    worktree: { path, repoRoot: repo, baseCommit },
                },
                turns: [done],
            });

            return path;
        });
        const [clean, dirty] = worktrees as [string, string];

        writeFileSync(join(dirty, "new.txt"), "work\n");

        const { ctx } = fakeCtx({ sessionManager: session.sessionManager });
        const manager = session.manager();
        const inspector = new SubagentInspector(
            { ctx, manager, onSeen: () => undefined },
            () => undefined,
            () => undefined,
            () => ROWS,
        );

        t.after(() => inspector.dispose());
        const has = (text: string) => inspector.render(WIDE).some((line) => line.includes(text));

        inspector.render(WIDE);
        inspector.handleInput(key);

        // The second run is archived next, so `a` covers both. Each release ends with its own
        // notice and the later one wins, so the first must be out before the second starts.
        if (key === "a") {
            await until(() => has("Removed 1 worktree"), "the removed worktree notice");
            inspector.handleInput("a");
        }

        await until(() => !existsSync(clean), "the unchanged worktree to be removed");
        // The notice that names what happened to the worktrees replaces the archive notice.
        await until(() => has("Kept a worktree"), "the kept worktree notice");

        assert.ok(existsSync(dirty));
    });
}
