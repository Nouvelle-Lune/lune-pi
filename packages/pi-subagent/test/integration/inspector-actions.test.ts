import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test, type TestContext } from "node:test";

import { type FauxResponseFactory } from "@earendil-works/pi-ai";
import { SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";

import { SubagentInspector } from "../../src/inspector/inspector.ts";
import type { RunManager } from "../../src/run/run-manager.ts";
import { RUN_ENTRY_TYPE } from "../../src/run/types.ts";
import {
    createFixture,
    reportResponse,
    startGated,
    textResponse,
    waitForState,
    waitForTurns,
    type Fixture,
} from "../harness/fixture.ts";
import { until } from "../harness/wait.ts";

const ENTER = "\r";
const ESCAPE = "\u001b";
const WIDTH = 120;
const INPUT_LINE = /\bTo Alpha:/;

/** The panel as `/agents` shows it: keys go in, the footer row and the close request come out. */
function openPanel(t: TestContext, ctx: ExtensionContext, manager: RunManager) {
    const state = { closed: 0 };
    const inspector = new SubagentInspector(
        { ctx, manager, onSeen: () => undefined },
        () => undefined,
        () => {
            state.closed += 1;
        },
        () => 30,
    );
    const footer = (): string => inspector.render(WIDTH).at(-2)!;

    t.after(() => inspector.dispose());
    inspector.render(WIDTH);

    return {
        state,
        footer,
        press(...keys: string[]): void {
            for (const key of keys) {
                inspector.handleInput(key);
            }
        },
        type(text: string): void {
            for (const character of text) {
                inspector.handleInput(character);
            }
        },
        footerShows(pattern: RegExp): Promise<void> {
            return until(() => pattern.test(footer()), `footer to match ${pattern}: ${footer()}`);
        },
    };
}

/** A model response that records the user messages the run had sent to the model, then reports. */
function recordingReport(requests: string[][]): FauxResponseFactory {
    return (context) => {
        requests.push(
            context.messages.flatMap((message) =>
                message.role !== "user"
                    ? []
                    : [
                          typeof message.content === "string"
                              ? message.content
                              : message.content
                                    .map((part) => (part.type === "text" ? part.text : ""))
                                    .join(""),
                      ],
            ),
        );

        return reportResponse("done", "answered");
    };
}

/** A run named Alpha whose first turn has ended and reached the main agent. */
async function idleRun(fx: Fixture, manager: RunManager, summary = "first answer") {
    fx.faux.setResponses([reportResponse("done", summary)]);

    const run = await manager.start({ task: "work", title: "Alpha" }, fx.ctx);

    await waitForTurns(manager, run, 1);
    await fx.pi.waitForMessages(1);

    return run;
}

/** A run named Alpha whose first turn waits at the model until the gate opens. */
function runningRun(fx: Fixture, manager: RunManager, params: { task?: string } = {}) {
    return startGated(
        fx,
        manager,
        { task: params.task ?? "work", title: "Alpha" },
        textResponse("working"),
    );
}

/** Leaves the branch that holds every run started after this call. */
function branchPoint(fx: Fixture): () => void {
    const base = fx.parent.appendMessage({ role: "user", content: "hello", timestamp: 1 });

    return () => fx.parent.branch(base);
}

/** A forked session: it carries the run entries but has an ID of its own. */
async function forkedPanel(t: TestContext) {
    const fx = await createFixture(t);
    const first = fx.createManager();
    const original = await idleRun(fx, first);

    await first.shutdown();

    const forked = SessionManager.create(fx.cwd, `${fx.root}/forked-sessions`);

    for (const entry of fx.parent.getEntries()) {
        if (entry.type === "custom" && entry.customType === RUN_ENTRY_TYPE) {
            forked.appendCustomEntry(entry.customType, entry.data);
        }
    }

    const ctx = Object.create(fx.ctx, { sessionManager: { value: forked } }) as ExtensionContext;
    const manager = fx.createManager([], ctx);

    manager.restore();

    return { run: manager.branchRun(original.id), panel: openPanel(t, ctx, manager) };
}

function errorNotifications(fx: Fixture): string[] {
    return fx.state.notifications
        .filter((notification) => notification.type === "error")
        .map((notification) => notification.message);
}

test("a message written to a running run steers its turn as a message from the user", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const { run, gate } = await runningRun(fx, manager);
    const panel = openPanel(t, fx.ctx, manager);
    const requests: string[][] = [];

    fx.faux.appendResponses([recordingReport(requests)]);
    panel.press(ENTER);
    panel.type("also check B");
    panel.press(ENTER);
    await panel.footerShows(/Alpha.*steer/);

    gate.open();
    await waitForTurns(manager, run, 1);

    assert.equal(run.turns, 1);
    assert.equal(requests.length, 1);
    assert.match(requests[0]!.at(-1)!, /^\[From the user\][\s\S]*also check B/);
    assert.deepEqual(run.lastTurn?.userMessages, ["also check B"]);
});

test("a message written to an idle run starts a new turn with it", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const run = await idleRun(fx, manager);
    const panel = openPanel(t, fx.ctx, manager);
    const requests: string[][] = [];

    fx.faux.setResponses([recordingReport(requests)]);
    panel.press(ENTER);
    panel.type("now check C");
    panel.press(ENTER);
    await panel.footerShows(/Alpha.*new turn/);
    await waitForTurns(manager, run, 2);

    assert.match(requests[0]!.at(-1)!, /^\[From the user\][\s\S]*now check C/);
    assert.deepEqual(run.lastTurn?.userMessages, ["now check C"]);
});

test("Esc on the input line sends nothing and keeps the panel open; a second Esc closes it", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const run = await idleRun(fx, manager);
    const panel = openPanel(t, fx.ctx, manager);

    panel.press(ENTER);
    panel.type("never mind");
    assert.match(panel.footer(), INPUT_LINE);

    panel.press(ESCAPE);

    assert.equal(panel.state.closed, 0);
    assert.doesNotMatch(panel.footer(), INPUT_LINE);
    assert.doesNotMatch(panel.footer(), /Send|Sent/);
    assert.equal(run.state, "idle");
    assert.equal(run.turns, 1);

    panel.press(ESCAPE);

    assert.equal(panel.state.closed, 1);
});

test("an empty or blank input line sends nothing", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const run = await idleRun(fx, manager);
    const panel = openPanel(t, fx.ctx, manager);

    for (const text of ["", "   "]) {
        panel.press(ENTER);
        panel.type(text);
        panel.press(ENTER);

        assert.doesNotMatch(panel.footer(), INPUT_LINE);
        assert.doesNotMatch(panel.footer(), /Send|Sent/);
    }

    assert.equal(run.state, "idle");
    assert.equal(run.turns, 1);
    assert.equal(panel.state.closed, 0);
});

test("action letters typed into the input line are text of the message", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const { run, gate } = await runningRun(fx, manager);
    const panel = openPanel(t, fx.ctx, manager);
    const requests: string[][] = [];

    fx.faux.appendResponses([recordingReport(requests)]);
    panel.press(ENTER);
    panel.type("xacdj");

    assert.match(panel.footer(), /To Alpha:.*xacdj/);
    assert.equal(run.state, "running");

    panel.press(ENTER);
    await panel.footerShows(/Alpha.*steer/);
    gate.open();
    await waitForTurns(manager, run, 1);

    assert.equal(run.state, "idle");
    assert.deepEqual(run.lastTurn?.userMessages, ["xacdj"]);
    assert.equal(manager.archivedBy(run), undefined);
});

test("a run of another branch cannot be written to", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const leave = branchPoint(fx);
    const run = await idleRun(fx, manager);

    leave();

    const panel = openPanel(t, fx.ctx, manager);

    panel.press(ENTER);

    assert.match(panel.footer(), /Alpha.*another branch/);
    assert.doesNotMatch(panel.footer(), INPUT_LINE);
    assert.equal(run.turns, 1);

    // With no input line open, the first Esc closes the panel.
    panel.press(ESCAPE);
    assert.equal(panel.state.closed, 1);
});

test("a read-only run cannot be written to", async (t) => {
    const { run, panel } = await forkedPanel(t);

    panel.press(ENTER);

    assert.match(panel.footer(), /Alpha.*read-only/);
    assert.doesNotMatch(panel.footer(), INPUT_LINE);
    assert.equal(run.turns, 1);

    panel.press(ESCAPE);
    assert.equal(panel.state.closed, 1);
});

test("x stops a running run as the user", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const { run } = await runningRun(fx, manager);
    const panel = openPanel(t, fx.ctx, manager);

    panel.press("x");
    await panel.footerShows(/Stopped.*Alpha/);
    await waitForState(manager, run, "interrupted");

    assert.equal(run.lastTurn?.stoppedBy, "user");
});

test("x leaves a run that is not running unchanged", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const run = await idleRun(fx, manager);
    const panel = openPanel(t, fx.ctx, manager);
    const lastTurn = run.lastTurn;

    panel.press("x");

    assert.match(panel.footer(), /Alpha.*not running/);
    assert.equal(run.state, "idle");
    assert.deepEqual(run.lastTurn, lastTurn);
});

test("x leaves a read-only run unchanged", async (t) => {
    const { run, panel } = await forkedPanel(t);
    const lastTurn = run.lastTurn;

    panel.press("x");

    // A restored run is never running, so that is the reason the footer gives.
    assert.match(panel.footer(), /Alpha.*not running/);
    assert.equal(run.state, "idle");
    assert.deepEqual(run.lastTurn, lastTurn);
});

test("x does not stop a running run of another branch", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const leave = branchPoint(fx);
    const { run, gate } = await runningRun(fx, manager);

    leave();

    const panel = openPanel(t, fx.ctx, manager);

    panel.press("x");

    assert.match(panel.footer(), /Alpha.*cannot be stopped/);

    assert.equal(run.state, "running");
    gate.open();
    await waitForTurns(manager, run, 1);

    assert.equal(run.state, "idle");
    assert.equal(run.lastTurn?.stoppedBy, undefined);
});

test("c copies the last report of a run on another branch without starting the agent", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const leave = branchPoint(fx);

    await idleRun(fx, manager, "the findings");
    leave();

    const panel = openPanel(t, fx.ctx, manager);

    panel.press("c");

    assert.match(panel.footer(), /Copied.*Alpha/);
    assert.equal(fx.pi.sent.length, 2);
    assert.match(String(fx.pi.sent[1]!.message.content), /the findings/);
    assert.equal(fx.pi.sent[1]!.message.display, true);
    assert.deepEqual(fx.pi.sent[1]!.options, { triggerTurn: false });
});

test("c on a run of this branch says there is nothing to copy", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();

    await idleRun(fx, manager);

    const panel = openPanel(t, fx.ctx, manager);

    panel.press("c");

    assert.match(panel.footer(), /another branch.*copy/);
    assert.equal(fx.pi.sent.length, 1);
    assert.deepEqual(errorNotifications(fx), []);
});

test("a failed send shows its reason in the footer and as an error notification", async (t) => {
    const fx = await createFixture(t);
    const first = fx.createManager();
    const original = await idleRun(fx, first);

    await first.shutdown();

    const manager = fx.createManager();

    manager.restore();
    // Without its working directory the run's session cannot be opened again.
    rmSync(fx.cwd, { recursive: true });

    const run = manager.branchRun(original.id);
    const panel = openPanel(t, fx.ctx, manager);

    panel.press(ENTER);
    panel.type("go on");
    panel.press(ENTER);
    await panel.footerShows(/Alpha.*failed.*working directory is missing/);

    assert.equal(errorNotifications(fx).length, 1);
    assert.match(errorNotifications(fx)[0]!, /Alpha.*failed.*working directory is missing/);
    assert.equal(run.turns, 1);

    // The panel still takes keys.
    panel.press(ENTER);
    assert.match(panel.footer(), INPUT_LINE);
});

test("a send that fails after the panel closed still reaches the notifications", async (t) => {
    const fx = await createFixture(t);
    const first = fx.createManager();

    await idleRun(fx, first);
    await first.shutdown();

    const manager = fx.createManager();

    manager.restore();
    rmSync(fx.cwd, { recursive: true });

    const panel = openPanel(t, fx.ctx, manager);

    panel.press(ENTER);
    panel.type("go on");
    panel.press(ENTER, ESCAPE);

    assert.equal(panel.state.closed, 1);
    await until(() => errorNotifications(fx).length > 0, "the error notification");
    assert.match(errorNotifications(fx)[0]!, /Alpha.*failed.*working directory is missing/);
});

test("a failed stop shows its reason in the footer and as an error notification", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const { run } = await runningRun(fx, manager);
    // An abort that rejects cannot be provoked through a real session.
    t.mock.method(manager, "stop", async () => {
        throw new Error("abort refused");
    });
    const panel = openPanel(t, fx.ctx, manager);

    panel.press("x");
    await panel.footerShows(/Alpha.*failed.*abort refused/);

    assert.equal(errorNotifications(fx).length, 1);
    assert.match(errorNotifications(fx)[0]!, /Alpha.*failed.*abort refused/);
    assert.equal(run.state, "running");

    panel.press(ENTER);
    assert.match(panel.footer(), INPUT_LINE);
});

test("a failed copy shows its reason in the footer and as an error notification", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManager();
    const leave = branchPoint(fx);

    // Its first turn has not ended, so there is no report to copy yet.
    await runningRun(fx, manager);
    leave();

    const panel = openPanel(t, fx.ctx, manager);

    panel.press("c");

    assert.match(panel.footer(), /Alpha.*failed.*no ended turn/);
    assert.equal(errorNotifications(fx).length, 1);
    assert.match(errorNotifications(fx)[0]!, /Alpha.*failed.*no ended turn/);
    assert.equal(fx.pi.sent.length, 0);

    panel.press(ESCAPE);
    assert.equal(panel.state.closed, 1);
});
