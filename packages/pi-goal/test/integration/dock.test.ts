/** The goal as a Dock item, with a stand-in Dock host on the session's UI. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { getDockRegistry } from "@lune_99/pi-lune-extensions-core/dock/host";

import {
    blocked,
    complete,
    createGate,
    fail,
    Harness,
    held,
    say,
    setWakeup,
    until,
} from "../harness.ts";

const FRAME = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");
const LABELS = Symbol.for("@lune_99/pi-core-theme/composer-labels/v1");
const hosts = globalThis as Record<symbol, unknown>;

async function docked(t: TestContext) {
    const h = await Harness.create(t);
    const release = getDockRegistry().attachHost(h.ui, { invalidate() {} });
    t.after(release);
    return h;
}

/** The item as a host reads it now. */
function item(h: Harness) {
    const mounted = getDockRegistry()
        .getContributions(h.ui)
        .find(({ id }) => id === "goal");
    assert.ok(mounted, "a Dock item for the goal");
    const { snapshot } = mounted;
    const draw = (level: "base" | "detail" | "full", width = 80) =>
        snapshot[level]!.render(width).join("\n");
    return { state: snapshot.state, draw };
}

const dueTime = (h: Harness) => new Date(h.pendingWakeup()!.dueAt).toTimeString().slice(0, 5);

test("with a Dock the goal is an item, not a label or a status text", async (t) => {
    hosts[FRAME] = { version: 1, active: true, drawsLabels: true };
    t.after(() => {
        delete hosts[FRAME];
    });
    const h = await docked(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);

    const { labels } = hosts[LABELS] as {
        labels: Map<string, { render(width: number, theme: object): string | undefined }>;
    };
    assert.equal(labels.get("goal")!.render(80, {}), undefined);
    assert.equal(h.statuses.at(-1), undefined);
    assert.equal(item(h).draw("detail"), "? Goal · needs you");
});

test("the item is idle without a goal, runs while the agent works and stays met", async (t) => {
    const h = await docked(t);
    assert.equal(item(h).state, "idle");
    assert.equal(item(h).draw("base"), "○ Goal");

    const gate = createGate();
    h.script(held(gate, complete()), say("final reply"));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 1, "the run has started");
    assert.equal(item(h).state, "running");
    assert.match(item(h).draw("detail"), /^[◐◓◑◒] Goal · \d+s$/);

    gate.open();
    await h.settle(2);
    assert.equal(item(h).state, "idle");
    assert.equal(item(h).draw("detail"), "✸ Goal · met");
});

test("the item tells a failed run, a pause and a stall", async (t) => {
    const h = await docked(t);
    h.script(fail("usage limit reached"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    assert.equal(item(h).draw("detail"), "✕ Goal · run failed");
    assert.equal(item(h).state, undefined);

    h.script(say("one"), say("two"), say("three"));
    await h.prompt("/goal resume");
    await h.settle(4, 300);
    assert.equal(item(h).draw("detail"), "✧ Goal · stalled");

    await h.prompt("/goal pause");
    assert.equal(item(h).draw("detail"), "✧ Goal · paused");
});

test("the item tells the time waited for and keeps how the goal stands when narrow", async (t) => {
    const h = await docked(t);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);

    const waiting = `✧ Goal · until ${dueTime(h)}`;
    assert.equal(item(h).draw("detail"), waiting);
    assert.equal(item(h).draw("full", waiting.length), waiting);
    assert.equal(item(h).draw("full", waiting.length - 1), "✧ Goal");
    assert.equal(item(h).draw("full", 1), "✧");
});

test("an ended goal gives way to a wakeup, which is not idle", async (t) => {
    const h = await docked(t);
    h.script(setWakeup("STANDALONE-CHECK"));
    await h.prompt("check it later");
    await h.settle(1);

    assert.equal(item(h).draw("detail"), `✧ Wakeup · ${dueTime(h)}`);
    assert.equal(item(h).state, undefined);
});
