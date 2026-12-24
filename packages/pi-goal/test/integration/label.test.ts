/** The goal without a Dock: on the input box where it draws labels, else in Pi's status row. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
    blocked,
    clock,
    complete,
    createGate,
    fail,
    Harness,
    held,
    MINUTE,
    plainTheme,
    say,
    setWakeup,
    until,
} from "../harness.ts";

const FRAME = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");
const LABELS = Symbol.for("@lune_99/pi-core-theme/composer-labels/v1");
const hosts = globalThis as Record<symbol, unknown>;

interface Label {
    render(width: number, theme: typeof plainTheme): string | undefined;
    onFrameChange(): void;
}

const labels = () => [...(hosts[LABELS] as { labels: Map<string, Label> }).labels.values()];

/** Stands in for Core Theme's input box: it says whether it draws labels and reads them. */
function inputBox(t: TestContext, draws: boolean) {
    const set = (on: boolean) => {
        if (on) hosts[FRAME] = { version: 1, active: true, drawsLabels: true };
        else delete hosts[FRAME];
    };
    set(draws);
    t.after(() => set(false));
    return {
        set(on: boolean) {
            set(on);
            for (const label of labels()) label.onFrameChange();
        },
    };
}

/** What the input box would draw now. */
function label(width = 80): string | undefined {
    const texts = labels().flatMap((item) => item.render(width, plainTheme) ?? []);
    return texts[0];
}

const dueTime = (h: Harness) => new Date(h.pendingWakeup()!.dueAt).toTimeString().slice(0, 5);

test("without Dock and input box the goal is Pi's status text, gone once it is met", async (t) => {
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    assert.equal(h.statuses.at(-1), "Goal: needs you");

    h.script(complete(), say("final reply"));
    await h.prompt("here you are");
    await h.settle(3);
    assert.equal(h.statuses.at(-1), undefined);
});

test("the label tells a working goal, a question, the pause and nothing once met", async (t) => {
    inputBox(t, true);
    const h = await Harness.create(t);
    const gate = createGate();
    h.script(held(gate, blocked()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 1, "the run has started");
    assert.equal(label(), "GOAL ✧");

    gate.open();
    await h.settle(1);
    assert.equal(label(), "GOAL ? needs you");

    await h.prompt("/goal pause");
    assert.equal(label(), "GOAL ✧ paused");

    h.script(complete(), say("final reply"));
    await h.prompt("/goal resume");
    await h.settle(3);
    assert.equal(label(), undefined);
    assert.ok(h.statuses.every((status) => status === undefined));
});

test("the label marks a failed run and tells a stalled goal", async (t) => {
    inputBox(t, true);
    const h = await Harness.create(t);
    h.script(fail("usage limit reached"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    assert.match(label()!, /^GOAL ✕ paused/);

    h.script(say("one"), say("two"), say("three"));
    await h.prompt("/goal resume");
    await h.settle(4, 300);
    assert.equal(label(), "GOAL ✧ stalled");
});

test("the label tells the time waited for, and the wakeup while the agent works", async (t) => {
    inputBox(t, true);
    const h = await Harness.create(t);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    assert.equal(label(), `GOAL ✧ waiting until ${dueTime(h)}`);

    h.script(held(createGate()));
    h.event();
    await until(() => h.requests.length === 2, "the run has started");
    assert.equal(label(), `GOAL ✧ wakeup ${dueTime(h)}`);
});

test("without a goal the label tells a wakeup until it has fired", async (t) => {
    inputBox(t, true);
    const h = await Harness.create(t);
    h.script(setWakeup("STANDALONE-CHECK"));
    await h.prompt("check it later");
    await h.settle(1);
    assert.equal(label(), `WAKEUP ✧ ${dueTime(h)}`);

    h.script(say("checked"));
    clock.advance(61 * MINUTE);
    await h.settle(2);
    assert.equal(label(), undefined);
});

test("a narrow label drops whole parts, the wakeup first, and keeps the mark", async (t) => {
    inputBox(t, true);
    const h = await Harness.create(t);
    h.script(setWakeup("STANDALONE-CHECK", { wait: false }), say("ok"));
    await h.prompt("remind me");
    await h.settle(2);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);

    const full = `GOAL ? needs you · wakeup ${dueTime(h)}`;
    assert.equal(label(full.length), full);
    assert.equal(label(full.length - 1), "GOAL ? needs you");
    assert.equal(label("GOAL ? needs you".length - 1), "GOAL ?");
    assert.equal(label("GOAL ?".length - 1), undefined);
});

test("the text moves between status and label as the input box starts and stops", async (t) => {
    const box = inputBox(t, false);
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    assert.equal(h.statuses.at(-1), "Goal: needs you");

    box.set(true);
    assert.equal(h.statuses.at(-1), undefined);
    assert.equal(label(), "GOAL ? needs you");

    box.set(false);
    assert.equal(h.statuses.at(-1), "Goal: needs you");
});
