/** The goal panel, opened from the Dock item and driven by its keys. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { visibleWidth } from "@earendil-works/pi-tui";
import { getDockRegistry } from "@lune_99/pi-lune-extensions-core/dock/host";

import {
    blocked,
    createGate,
    goalCall,
    Harness,
    held,
    say,
    setWakeup,
    until,
    type Overlay,
} from "../harness.ts";

const DOWN = "\x1b[B";
const SCROLL_DOWN = "\x1b[1;2B";
const ESCAPE = "\x1b";
const KEYS = ["g", "p", "e", "c", "x"];

async function docked(t: TestContext) {
    const h = await Harness.create(t);
    const release = getDockRegistry().attachHost(h.ui, { invalidate() {} });
    t.after(release);
    return h;
}

function open(h: Harness): Overlay {
    const mounted = getDockRegistry()
        .getContributions(h.ui)
        .find(({ id }) => id === "goal");
    void mounted!.provider.activate();
    assert.ok(h.overlay, "the panel is open");
    return h.overlay;
}

const screen = (panel: Overlay, width = 88) => panel.render(width).join("\n");

/** The keys of the actions that the footer offers. */
function offered(panel: Overlay): string[] {
    const footer = screen(panel).split("├").at(-1)!;
    return KEYS.filter((key) => new RegExp(`(?:│|  ) ?${key} [a-z]`, "u").test(footer));
}

/** A goal that asked once and now waits for a wakeup after its second run. */
async function waitingGoal(t: TestContext) {
    const h = await docked(t);
    h.script(blocked("NEED-ACCESS"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("you have it now");
    await h.settle(2);
    return h;
}

test("a waiting goal's panel selects the coming run, and another key shows how a run ended", async (t) => {
    const h = await waitingGoal(t);
    const panel = open(h);
    assert.match(screen(panel), /Next run at \d\d:\d\d/);
    assert.match(screen(panel), /GOAL-CHECK/);
    assert.match(screen(panel), /Set by run 2/);
    assert.deepEqual(offered(panel), ["g", "p", "e", "c", "x"]);

    panel.handleInput(DOWN);
    assert.match(screen(panel), /Run 2 stopped to wait/);
    panel.handleInput(DOWN);
    assert.match(screen(panel), /Run 1 stopped to ask you/);
    assert.match(screen(panel), /NEED-ACCESS/);
});

test("c cancels the wakeup, p pauses and g resumes the goal", async (t) => {
    const h = await waitingGoal(t);
    const panel = open(h);

    panel.handleInput("c");
    assert.equal(h.pendingWakeup(), undefined);
    assert.ok(!offered(panel).includes("c"));
    assert.match(screen(panel), /Run 2 stopped to wait/, "the latest run is selected");

    panel.handleInput("p");
    assert.equal(h.goal()?.state, "paused");
    assert.deepEqual(offered(panel), ["g", "e", "x"]);

    h.script(blocked());
    panel.handleInput("g");
    await h.settle(3);
    assert.equal(h.goal()?.state, "active");
    assert.match(screen(panel), /Run 3 stopped to ask you/);
});

test("a question offers no go-on, so g leaves the goal as it is", async (t) => {
    const h = await docked(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    const panel = open(h);
    const before = h.goals();

    assert.deepEqual(offered(panel), ["p", "e", "x"]);
    panel.handleInput("g");
    panel.handleInput("c");
    await h.idle();
    assert.deepEqual(h.goals(), before);
});

test("e closes the panel and saves what the editor returns", async (t) => {
    const h = await docked(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    h.editor = async () => "OBJ-FROM-EDITOR";
    h.script(blocked());

    open(h).handleInput("e");
    await h.settle(2);

    assert.equal(h.overlay, undefined);
    assert.equal(h.goal()?.objective, "OBJ-FROM-EDITOR");
});

test("x ends the goal and closes the panel, and Escape only closes it", async (t) => {
    const h = await docked(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);

    open(h).handleInput(ESCAPE);
    assert.equal(h.overlay, undefined);
    assert.equal(h.goal()?.state, "active");

    open(h).handleInput("x");
    assert.equal(h.overlay, undefined);
    assert.equal(h.goal()?.state, "finished");
});

test("a met goal offers no action, and its long evidence scrolls", async (t) => {
    const h = await docked(t);
    const evidence = Array.from({ length: 40 }, (_, index) => `PROOF-${index + 1};`);
    h.script(goalCall({ action: "complete", evidence }), say("final reply"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(2);
    const panel = open(h);
    const before = h.goals();

    assert.deepEqual(offered(panel), []);
    for (const key of KEYS) panel.handleInput(key);
    assert.deepEqual(h.goals(), before);
    assert.ok(h.overlay, "the panel stays open");

    assert.match(screen(panel), /Run 1 met the goal/);
    assert.match(screen(panel), /PROOF-1;/);
    assert.doesNotMatch(screen(panel), /PROOF-40;/);
    for (let step = 0; step < 60; step++) panel.handleInput(SCROLL_DOWN);
    assert.match(screen(panel), /PROOF-40;/);
});

test("every row is as wide as the panel, side by side and stacked", async (t) => {
    const h = await docked(t);
    const objective = `目标很长 ${"word ".repeat(80)}\tand a tab`;
    h.script(blocked(`需要访问权限 ${"x".repeat(200)}`));
    await h.prompt(`/goal ${objective}`);
    await h.settle(1);
    h.script(setWakeup("GOAL-CHECK ".repeat(30)));
    await h.prompt("go on");
    await h.settle(2);
    const panel = open(h);

    for (const width of [88, 40]) {
        for (const key of ["", DOWN, DOWN]) {
            if (key) panel.handleInput(key);
            const rows = panel.render(width);
            assert.ok(rows.length > 0);
            assert.deepEqual(
                rows.map((row) => visibleWidth(row)),
                rows.map(() => width),
            );
        }
    }
});

test("an open panel redraws on time and on changes, and a closed one on neither", async (t) => {
    const h = await docked(t);
    const gate = createGate();
    h.script(held(gate, blocked()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 1, "the run has started");
    t.mock.timers.enable({ apis: ["setInterval"] });
    let redraws = 0;
    const custom = h.ui.custom.bind(h.ui);
    h.ui.custom = ((factory: (...args: unknown[]) => unknown) =>
        custom((tui: object, ...rest) => {
            const counted = { ...tui, requestRender: () => void redraws++ };
            return factory(counted, ...rest) as never;
        })) as typeof h.ui.custom;
    const panel = open(h);

    t.mock.timers.tick(1_000);
    assert.equal(redraws, 1);
    await h.prompt("/goal pause");
    assert.ok(redraws > 1, "redrawn for the pause");

    panel.handleInput(ESCAPE);
    const closed = redraws;
    t.mock.timers.tick(5_000);
    await h.prompt("/goal clear");
    assert.equal(redraws, closed);
});
