import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { DOCK_TICK_MS } from "@lune_99/pi-lune-extensions-core/dock";
import { getDockRegistry } from "@lune_99/pi-lune-extensions-core/dock/host";

import {
    SUBAGENT_CONTRIBUTION_ID,
    SubagentDockContribution,
} from "../../src/dock/dock-contribution.ts";
import type { RunManager } from "../../src/run/run-manager.ts";
import type { Run } from "../../src/run/run.ts";
import {
    fakeCtx,
    fakeTheme,
    parentSession,
    tempAgentDir,
    turn,
    type RunFileSpec,
} from "./support.ts";

const WIDTH = 200;
/** One second after the shared `turn()` fixture ends: inside the 10 s alert window. */
const SHORTLY_AFTER_TURN = "2026-01-01T00:00:05.000Z";
const ALERT_MS = 10_000;
/** A time at which the moon of a running run shows its first phase, ◐. */
const FIRST_PHASE = "2026-01-01T00:00:08.000Z";

/**
 * Attaches the contribution to a TUI context that has a shared Dock host, then reads its snapshot.
 * With `mode: "print"` no host is attached and the standalone row is drawn instead.
 */
function fixture(
    t: TestContext,
    specs: Record<string, RunFileSpec>,
    options: { mode?: string; now?: string; tag?: boolean; theme?: Theme } = {},
) {
    // A controlled clock keeps the fixed turn times of the specs inside or outside the alert window.
    if (options.now !== undefined) {
        t.mock.timers.enable({
            apis: ["setTimeout", "setInterval", "Date"],
            now: Date.parse(options.now),
        });
    }

    const agentDir = tempAgentDir(t);
    const session = parentSession(t, agentDir);

    for (const [runId, spec] of Object.entries(specs)) {
        session.spawn(runId, spec);
    }

    const manager: RunManager = session.manager();
    const { ctx, ui } = fakeCtx({
        sessionManager: session.sessionManager,
        theme: options.theme ?? fakeTheme({ tag: options.tag }),
        mode: options.mode,
    });
    const dock = new SubagentDockContribution(async () => undefined);
    let invalidations = 0;
    const release =
        options.mode === undefined
            ? getDockRegistry().attachHost(ctx.ui, {
                  invalidate() {
                      invalidations++;
                  },
              })
            : () => undefined;

    dock.attach(ctx, manager);
    t.after(() => {
        dock.detach({ retired: true });
        release();
    });

    const run = (id: string): Run => manager.branchRuns().find((candidate) => candidate.id === id)!;
    const snapshot = () => {
        const mounted = getDockRegistry()
            .getContributions(ctx.ui)
            .find((entry) => entry.id === SUBAGENT_CONTRIBUTION_ID)!;

        // The registry holds the snapshot taken at the last refresh.
        return mounted.snapshot;
    };
    const text = (level: "base" | "detail" | "full", width = WIDTH) =>
        (snapshot()[level] ?? snapshot().base).render(width)[0]!;

    return {
        dock,
        manager,
        run,
        snapshot,
        text,
        ui,
        sessionManager: session.sessionManager,
        invalidations: () => invalidations,
    };
}

const NEEDS_INPUT = { status: "needs_input", summary: "?", question: "Q?" } as const;

test("the base line is only the marker and the title, whatever the runs do", (t) => {
    const { dock, run, text } = fixture(t, {
        a: {},
        b: { turns: [turn({ report: NEEDS_INPUT })] },
    });

    run("a").state = "running";
    dock.refresh();

    assert.equal(text("base"), "? Agents");
});

test("the detail line counts the runs by status in a fixed order", (t) => {
    const { dock, run, text } = fixture(
        t,
        {
            a: {},
            b: {},
            c: { turns: [turn({ report: NEEDS_INPUT })] },
            d: { turns: [turn({ report: { status: "blocked", summary: "No.", reason: "R" } })] },
            e: { turns: [turn({ state: "failed", error: "boom" })] },
            f: {},
            g: { turns: [turn()] },
            h: { turns: [turn({ report: { status: "done", summary: "ok" } })] },
            i: { turns: [turn({ report: { status: "done", summary: "ok" } })] },
            j: {},
        },
        { now: SHORTLY_AFTER_TURN },
    );

    run("a").state = "running";
    run("b").state = "running";
    run("f").state = "interrupted";
    dock.refresh();

    const expected =
        "✕ Agents · 2 running · 1 needs input · 1 blocked · 1 failed · 1 interrupted" +
        " · 3 done · 1 idle";

    assert.equal(text("detail"), expected);
});

test("without runs every level is only the title", (t) => {
    const { text } = fixture(t, {});

    for (const level of ["base", "detail", "full"] as const) {
        assert.equal(text(level), "○ Agents");
    }
});

test("the full line adds the run whose turn ended last", (t) => {
    const { text } = fixture(t, {
        early: {
            turns: [turn({ endedAt: "2026-01-01T00:00:05.000Z", report: NEEDS_INPUT })],
        },
        late: {
            turns: [
                turn({
                    endedAt: "2026-01-01T00:00:09.000Z",
                    report: { status: "done", summary: "ok" },
                }),
            ],
        },
    });

    assert.equal(text("full"), "? Agents · 1 needs input · 1 done · latest: late done");
});

test("a turn without a report counts as done when idle, and failed or idle otherwise", (t) => {
    const { run, dock, text } = fixture(
        t,
        {
            quiet: { turns: [turn()] },
            broken: { turns: [turn({ state: "failed", error: "boom" })] },
            stopped: { turns: [turn()] },
            fresh: {},
        },
        { now: SHORTLY_AFTER_TURN },
    );

    // A stopped run keeps an earlier idle turn without a report; its state decides.
    run("stopped").state = "interrupted";
    dock.refresh();

    assert.equal(text("detail"), "✕ Agents · 1 failed · 1 interrupted · 1 done · 1 idle");
    // The display says done, but the turn itself carries no report.
    assert.equal(run("quiet").lastTurn?.report, undefined);
    assert.equal(run("quiet").needsInput, false);

    for (const level of ["base", "detail", "full"] as const) {
        assert.doesNotMatch(text(level), /unreported/i);
    }
});

test("the latest part names an idle run whose last turn has no report as done", (t) => {
    const { run, text } = fixture(t, {
        quiet: { turns: [turn()] },
    });

    assert.equal(text("full"), "● Agents · 1 done · latest: quiet done");
    assert.equal(run("quiet").needsAttention, false);
});

test("a cut-short turn counts as idle and the latest part does not call it done", (t) => {
    const { run, text } = fixture(
        t,
        {
            cut: { turns: [turn({ cutShort: true })] },
            quiet: { turns: [turn({ endedAt: "2026-01-01T00:00:01.000Z" })] },
        },
        { now: SHORTLY_AFTER_TURN },
    );

    assert.equal(text("detail"), "● Agents · 1 done · 1 idle");
    assert.equal(text("full"), "● Agents · 1 done · 1 idle · latest: cut idle");
    assert.equal(run("cut").lastTurn?.cutShort, true);
});

test("a run without any turn counts from its creation time for the latest part", (t) => {
    const { text } = fixture(t, {
        older: { snapshot: { createdAt: "2026-01-01T00:00:01.000Z" } },
        newer: { snapshot: { createdAt: "2026-01-01T00:00:02.000Z" } },
    });

    assert.equal(text("full"), "● Agents · 2 idle · latest: newer idle");
});

test("a failed run stays red until it is acknowledged, and fails again on a later turn", (t) => {
    const { dock, run, text } = fixture(
        t,
        { a: { turns: [turn({ state: "failed", error: "boom" })] } },
        { now: SHORTLY_AFTER_TURN },
    );

    assert.equal(text("base"), "✕ Agents");

    dock.acknowledge(run("a"));

    assert.equal(text("base"), "● Agents");
    assert.equal(text("detail"), "● Agents · 1 failed");

    // A later failure is a new turn, which the earlier acknowledgement did not cover.
    run("a").turns += 1;
    dock.refresh();

    assert.equal(text("base"), "✕ Agents");
});

test("a blocked run keeps attention until acknowledged even though its session is idle", (t) => {
    const { dock, run, text } = fixture(
        t,
        {
            a: {
                turns: [
                    turn({ report: { status: "blocked", summary: "No.", reason: "No access." } }),
                ],
            },
        },
        { now: SHORTLY_AFTER_TURN },
    );

    assert.equal(run("a").state, "idle");
    assert.equal(text("base"), "✕ Agents");

    dock.acknowledge(run("a"));

    assert.equal(text("base"), "● Agents");
    assert.equal(text("detail"), "● Agents · 1 blocked");
});

test("needs_input is marked separately from attention and is not acknowledged away", (t) => {
    const { dock, run, text } = fixture(t, {
        a: { turns: [turn({ report: NEEDS_INPUT })] },
    });

    dock.acknowledge(run("a"));

    assert.equal(text("base"), "? Agents");
    assert.equal(text("detail"), "? Agents · 1 needs input");
});

test("a running run marks the item when nothing needs the user", (t) => {
    const { dock, run, text } = fixture(t, { a: {} }, { now: FIRST_PHASE });

    run("a").state = "running";
    dock.refresh();

    assert.equal(text("base"), "◐ Agents");
});

test("a run on another branch shows only once its ended turn waits for that branch", (t) => {
    const { dock, manager, text, sessionManager } = fixture(t, {
        a: { turns: [turn({ report: { status: "done", summary: "ok" } })] },
        b: { turns: [turn({ report: { status: "done", summary: "ok" } })] },
    });

    // An empty leaf puts every run on another branch.
    sessionManager.resetLeaf();
    dock.refresh();

    assert.equal(manager.branchRuns().length, 0);
    assert.equal(text("detail"), "○ Agents");

    manager.onTurnEnd(manager.otherBranchRuns()[0]!, turn());
    dock.refresh();

    assert.match(text("detail"), / · 1 on another branch$/);

    for (const other of manager.otherBranchRuns()) {
        manager.onTurnEnd(other, turn());
    }

    dock.refresh();

    assert.match(text("detail"), / · 2 on other branches$/);
});

test("a running run on another branch shows with the running marker and counts, an idle one stays hidden", (t) => {
    const specs = { a: {}, b: {} };
    const { dock, manager, text, sessionManager } = fixture(t, specs, { now: FIRST_PHASE });

    // An empty leaf puts every run on another branch.
    sessionManager.resetLeaf();
    dock.refresh();

    assert.equal(manager.branchRuns().length, 0);
    assert.equal(text("detail"), "○ Agents");

    manager.otherBranchRuns()[0]!.state = "running";
    dock.refresh();

    assert.equal(text("base"), "◐ Agents");
    assert.equal(text("detail"), "◐ Agents · 1 running · 1 on another branch");

    // The idle run without a waiting report adds nothing.
    assert.equal(manager.reportPending(manager.otherBranchRuns()[1]!), false);
});

// A failed, a running and a done run: the full line has every rank-driven part below.
function widthFixture(t: TestContext, options: { mode?: string } = {}) {
    const fx = fixture(
        t,
        {
            x: { turns: [turn({ state: "failed", error: "e", endedAt: "2026-01-01T00:10:00Z" })] },
            y: {
                turns: [
                    turn({
                        endedAt: "2026-01-01T00:11:00Z",
                        report: { status: "done", summary: "" },
                    }),
                ],
            },
            z: {},
        },
        { ...options, now: "2026-01-01T00:10:05.000Z" },
    );

    fx.run("z").state = "running";
    fx.dock.refresh();

    return fx;
}

test("a narrow cell drops whole parts by rank, then the title, and never cuts one", (t) => {
    const { text } = widthFixture(t);
    const steps = [
        "✕ Agents · 1 running · 1 failed · 1 done · latest: y done",
        "✕ Agents · 1 running · 1 failed · 1 done",
        "✕ Agents · 1 running · 1 failed",
        "✕ Agents · 1 failed",
        "✕ Agents",
        "✕",
    ];

    for (const expected of steps) {
        assert.equal(text("full", visibleWidth(expected)), expected);
    }

    // Between two steps the line stays at the richer step that still fits.
    assert.equal(text("full", visibleWidth(steps[0]!) - 1), steps[1]);
});

test("every level fits any width from 1 to 120", (t) => {
    const { text } = widthFixture(t);

    for (const level of ["base", "detail", "full"] as const) {
        for (let width = 1; width <= 120; width++) {
            const line = text(level, width);

            assert.ok(visibleWidth(line) <= width, `${level} at ${width}: "${line}"`);
        }
    }
});

test("the standalone row is a component factory with a space margin that fits its width", (t) => {
    const { ui } = widthFixture(t, { mode: "print" });
    const widget = ui.widgets.at(-1)!;

    assert.equal(widget.key, "pi-subagent");
    assert.deepEqual(widget.options, { placement: "belowEditor" });
    assert.equal(typeof widget.content, "function");

    const component = widget.component!;
    const full = " ✕ Agents · 1 running · 1 failed · 1 done · latest: y done";

    assert.deepEqual(component.render(200), [`${full} · /agents to open`]);
    // The hint has the lowest rank, so it goes before the latest part.
    assert.deepEqual(component.render(visibleWidth(full) + 2), [full]);

    for (let width = 3; width <= 120; width++) {
        const [line] = component.render(width);

        assert.ok(line!.startsWith(" "));
        assert.ok(visibleWidth(line!) <= width, `at ${width}: "${line}"`);
    }
});

test("the standalone row is hidden without runs", (t) => {
    const { ui } = fixture(t, {}, { mode: "print" });

    assert.equal(ui.widgets.at(-1)!.content, undefined);
});

test("the standalone row redraws every tick only while a run is running", (t) => {
    const { dock, run, ui } = fixture(t, { a: {}, b: {} }, { mode: "print", now: FIRST_PHASE });
    const redrawsIn = (ticks: number) => {
        const before = ui.renderRequests;
        t.mock.timers.tick(DOCK_TICK_MS * ticks);

        return ui.renderRequests - before;
    };

    assert.equal(redrawsIn(3), 0, "no run has started");

    run("a").state = "running";
    dock.refresh();
    assert.equal(redrawsIn(3), 3);

    // A replaced row must not keep ticking beside the new one.
    dock.refresh();
    assert.equal(redrawsIn(3), 3);

    run("a").state = "idle";
    dock.refresh();
    assert.equal(redrawsIn(3), 0, "every run is settled");
});

test("the standalone row stops redrawing when Pi disposes it", (t) => {
    const { dock, run, ui } = fixture(t, { a: {} }, { mode: "print", now: FIRST_PHASE });
    run("a").state = "running";
    dock.refresh();

    ui.widgets.at(-1)!.component!.dispose!();
    t.mock.timers.tick(DOCK_TICK_MS * 3);

    assert.equal(ui.renderRequests, 0);
});

const FAILED_TURN = { state: "failed", error: "boom" } as const;
// The shared `turn()` fixture ends at 00:00:04.200.
const TURN_END_MS = Date.parse("2026-01-01T00:00:04.200Z");

test("a failure shows the red marker for 10 seconds, then the dock redraws without it", (t) => {
    const { text, invalidations } = fixture(
        t,
        { a: { turns: [turn(FAILED_TURN)] } },
        { now: SHORTLY_AFTER_TURN },
    );

    assert.equal(text("base"), "✕ Agents");
    const before = invalidations();

    // The turn ended 0.8 s ago, so 9.2 s of the window remain.
    t.mock.timers.tick(TURN_END_MS + ALERT_MS - Date.parse(SHORTLY_AFTER_TURN) - 1);
    assert.equal(invalidations(), before, "no redraw while the window is open");

    t.mock.timers.tick(1);

    assert.equal(invalidations(), before + 1, "the host is invalidated when the window ends");
    assert.equal(text("base"), "● Agents");
    assert.equal(text("detail"), "● Agents · 1 failed");
});

test("acknowledging inside the window clears the marker at once", (t) => {
    const { dock, run, text } = fixture(
        t,
        { a: { turns: [turn(FAILED_TURN)] } },
        { now: SHORTLY_AFTER_TURN },
    );

    assert.equal(text("base"), "✕ Agents");

    dock.acknowledge(run("a"));

    assert.equal(text("base"), "● Agents");
});

test("a later turn that fails again raises a new alert after the first one expired", (t) => {
    const { dock, run, text, invalidations } = fixture(
        t,
        { a: { turns: [turn(FAILED_TURN)] } },
        { now: SHORTLY_AFTER_TURN },
    );

    t.mock.timers.tick(ALERT_MS);
    assert.equal(text("base"), "● Agents");

    // The second failed turn ended just now.
    const lastTurn = run("a").lastTurn!;
    run("a").lastTurn = { ...lastTurn, endedAt: new Date(Date.now()).toISOString() };
    run("a").turns += 1;
    dock.refresh();

    assert.equal(text("base"), "✕ Agents");
    const before = invalidations();

    t.mock.timers.tick(ALERT_MS);

    assert.equal(invalidations(), before + 1);
    assert.equal(text("base"), "● Agents");
});

test("a restored failure whose turn ended long ago is muted and never red", (t) => {
    const { text, invalidations } = fixture(
        t,
        { a: { turns: [turn(FAILED_TURN)] } },
        { now: "2026-01-01T01:00:00.000Z" },
    );
    const before = invalidations();

    assert.equal(text("base"), "● Agents");

    t.mock.timers.tick(ALERT_MS * 3);

    assert.equal(invalidations(), before, "an expired failure schedules no redraw");
    assert.equal(text("base"), "● Agents");
});

test("a failure without a turn time starts its window when the dock first checks it", (t) => {
    const { dock, run, text, invalidations } = fixture(t, { a: {} }, { now: SHORTLY_AFTER_TURN });

    t.mock.timers.tick(60_000);
    run("a").state = "failed";
    dock.refresh();

    assert.equal(run("a").lastTurn, undefined);
    assert.equal(text("base"), "✕ Agents");
    const before = invalidations();

    t.mock.timers.tick(ALERT_MS);

    assert.equal(invalidations(), before + 1);
    assert.equal(text("base"), "● Agents");
});

test("needs-input outranks a settled failure but not a failure inside its window", (t) => {
    const { text } = fixture(
        t,
        {
            a: { turns: [turn(FAILED_TURN)] },
            b: { turns: [turn({ report: NEEDS_INPUT })] },
        },
        { now: SHORTLY_AFTER_TURN },
    );

    assert.equal(text("base"), "✕ Agents");

    t.mock.timers.tick(ALERT_MS);

    assert.equal(text("base"), "? Agents");
});

test("a settled failure beside a done run keeps the muted marker", (t) => {
    const done = { status: "done", summary: "ok" } as const;
    const { text } = fixture(
        t,
        { a: { turns: [turn(FAILED_TURN)] }, b: { turns: [turn({ report: done })] } },
        { now: "2026-01-01T01:00:00.000Z", tag: true },
    );

    assert.equal(text("base"), "<muted:●> Agents");
});

test("nothing redraws after the dock detaches", (t) => {
    const { dock, text } = fixture(
        t,
        { a: { turns: [turn(FAILED_TURN)] } },
        { now: SHORTLY_AFTER_TURN },
    );

    assert.equal(text("base"), "✕ Agents");
    dock.detach({ retired: true });
    const redraw = t.mock.method(dock, "refresh");

    t.mock.timers.tick(ALERT_MS * 2);

    assert.equal(redraw.mock.callCount(), 0);
});

test("the marker colors follow the priority: error in the window, accent for needs_input, warning for running, muted for settled failure, then success", (t) => {
    const done = { status: "done", summary: "ok" } as const;
    const failing = fixture(
        t,
        { a: { turns: [turn(FAILED_TURN)] } },
        { now: SHORTLY_AFTER_TURN, tag: true },
    );

    assert.equal(failing.text("base"), "<error:✕> Agents");

    t.mock.timers.tick(ALERT_MS);

    assert.equal(failing.text("base"), "<muted:●> Agents");

    const waiting = fixture(t, { w: { turns: [turn({ report: NEEDS_INPUT })] } }, { tag: true });
    assert.equal(waiting.text("base"), "<accent:?> Agents");

    const running = fixture(t, { r: {} }, { tag: true });
    running.run("r").state = "running";
    running.dock.refresh();
    // The clock ran ALERT_MS past SHORTLY_AFTER_TURN, which is the last moon phase.
    assert.equal(running.text("base"), "<warning:◒> Agents");

    const healthy = fixture(t, { b: { turns: [turn({ report: done })] } }, { tag: true });

    assert.equal(healthy.text("base"), "<success:●> Agents");
});

test("archived runs are not counted, and the Dock looks as without runs when all are archived", (t) => {
    const specs = { a: {}, b: {}, c: {} };
    const { dock, manager, run, text } = fixture(t, specs, { now: FIRST_PHASE });

    run("a").state = "running";
    dock.refresh();
    assert.equal(text("detail"), "◐ Agents · 1 running · 2 idle");

    manager.archive([run("b")], "user");
    dock.refresh();
    assert.equal(text("detail"), "◐ Agents · 1 running · 1 idle");

    manager.archive([run("a"), run("c")], "user");
    dock.refresh();

    for (const level of ["base", "detail", "full"] as const) {
        assert.equal(text(level), "○ Agents");
    }

    manager.unarchive([run("c")], "user");
    dock.refresh();
    assert.equal(text("detail"), "● Agents · 1 idle");
});

test("an archived run on another branch that still works is not shown", (t) => {
    const specs = { a: {}, b: {} };
    const { dock, manager, text, sessionManager } = fixture(t, specs, { now: FIRST_PHASE });

    // An empty leaf puts every run on another branch.
    sessionManager.resetLeaf();
    manager.otherBranchRuns()[0]!.state = "running";
    dock.refresh();

    assert.equal(text("detail"), "◐ Agents · 1 running · 1 on another branch");

    manager.archive([manager.otherBranchRuns()[0]!], "user");
    dock.refresh();

    assert.equal(text("detail"), "○ Agents");
});

test("archiving a failed run ends its alert, and restoring it does not raise the alert again", (t) => {
    const { dock, manager, run, text } = fixture(
        t,
        { a: { turns: [turn(FAILED_TURN)] }, b: {} },
        { now: SHORTLY_AFTER_TURN },
    );

    assert.equal(text("base"), "✕ Agents");

    manager.archive([run("a")], "main-agent");
    dock.refresh();

    assert.equal(text("base"), "● Agents");
    assert.equal(text("detail"), "● Agents · 1 idle");

    manager.unarchive([run("a")], "user");
    dock.refresh();

    assert.equal(text("detail"), "● Agents · 1 failed · 1 idle");
    assert.equal(text("base"), "● Agents");
});

/** Gives a run a turn in progress, which only a live session would otherwise start. */
function startedAt(run: Run, time: string): void {
    run.state = "running";
    Object.defineProperty(run, "turnStartedAt", { value: time });
}

test("one running run goes by its title and clock, both read at render time", (t) => {
    const { dock, run, text } = fixture(t, { worker: {} }, { now: FIRST_PHASE });
    startedAt(run("worker"), FIRST_PHASE);
    dock.refresh();

    assert.equal(text("detail"), "◐ Agents · worker · 0s");
    t.mock.timers.setTime(Date.parse(FIRST_PHASE) + 5_000);

    assert.equal(text("detail"), "◓ Agents · worker · 5s");
});

const MUTED = "\x1b[95m";
/** Paints only muted text, so the colour in force at a character can be read off the line. */
const mutedTheme = {
    ...fakeTheme(),
    fg: (color: string, text: string) => (color === "muted" ? `${MUTED}${text}\x1b[39m` : text),
} as unknown as Theme;
/** The last style sequence before `text`, which is the one it is drawn in. */
const styleAt = (line: string, text: string) =>
    line
        .slice(0, line.indexOf(text))
        .match(/\x1b\[[\d;]*m/g)
        ?.at(-1);

test("the title of the one running run is cut to 28 columns with a muted ellipsis", (t) => {
    const specs = { a: { snapshot: { title: "review every package of the workspace" } } };
    const { dock, run, text } = fixture(t, specs, { now: FIRST_PHASE, theme: mutedTheme });
    startedAt(run("a"), FIRST_PHASE);
    dock.refresh();

    const line = text("detail");

    const actual = stripVTControlCharacters(line);
    assert.equal(actual, "◐ Agents · review every package of the… · 0s");
    assert.equal(styleAt(line, "review"), MUTED);
    assert.equal(styleAt(line, "…"), MUTED);
});

test("the full line does not repeat the one running run as latest", (t) => {
    const { dock, run, text } = fixture(t, { worker: {} }, { now: FIRST_PHASE });
    startedAt(run("worker"), FIRST_PHASE);
    dock.refresh();

    assert.equal(text("full"), "◐ Agents · worker · 0s");
});

test("the full line adds the latest run when it is not the one running run", (t) => {
    const specs = { worker: {}, other: { turns: [turn()] } };
    const { dock, run, text } = fixture(t, specs, { now: FIRST_PHASE });
    // It started before the other run's turn ended.
    startedAt(run("worker"), "2026-01-01T00:00:02.000Z");
    dock.refresh();

    assert.equal(text("full"), "◐ Agents · worker · 6s · 1 done · latest: other done");
});

test("a running run without a start time is counted and named as latest", (t) => {
    const { dock, run, text } = fixture(t, { worker: {} }, { now: FIRST_PHASE });
    run("worker").state = "running";
    dock.refresh();

    assert.equal(text("full"), "◐ Agents · 1 running · latest: worker running");
});

test("two running runs are counted and the later one is named as latest", (t) => {
    const { dock, run, text } = fixture(t, { a: {}, b: {} }, { now: FIRST_PHASE });
    startedAt(run("a"), FIRST_PHASE);
    startedAt(run("b"), FIRST_PHASE);
    dock.refresh();

    assert.equal(text("detail"), "◐ Agents · 2 running");
    assert.equal(text("full"), "◐ Agents · 2 running · latest: b running");
});

test("the item is idle without runs, running while one runs and neither otherwise", (t) => {
    const empty = fixture(t, {});
    assert.equal(empty.snapshot().state, "idle");

    const { dock, run, snapshot } = fixture(t, { a: {} });
    assert.equal(snapshot().state, undefined);

    run("a").state = "running";
    dock.refresh();

    assert.equal(snapshot().state, "running");
});

test("a run of another branch leaves the Dock once its waiting report was delivered", (t) => {
    const { dock, manager, text, sessionManager } = fixture(t, { a: {} }, { now: FIRST_PHASE });
    const own = sessionManager.getLeafId()!;

    sessionManager.resetLeaf();
    manager.onTurnEnd(manager.otherBranchRuns()[0]!, turn());
    t.mock.timers.tick(10_000);
    dock.refresh();

    assert.match(text("detail"), / · 1 on another branch$/);

    sessionManager.branch(own);
    manager.afterTree(null);
    t.mock.timers.tick(10_000);
    sessionManager.resetLeaf();
    dock.refresh();

    assert.equal(text("detail"), "○ Agents");
});
