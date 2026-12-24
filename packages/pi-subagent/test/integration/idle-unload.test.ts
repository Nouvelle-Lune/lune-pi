import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Context } from "@earendil-works/pi-ai";

import type { RunManager } from "../../src/run/run-manager.ts";
import type { Run } from "../../src/run/run.ts";
import {
    createFixture,
    gatedResponse,
    readJsonl,
    reportResponse,
    waitForTurns,
    type Fixture,
} from "../harness/fixture.ts";
import { createGate, until, within } from "../harness/wait.ts";

const DELAY_MS = 20;

const unloaded = (run: Run) => until(() => !run.isLive, `run ${run.id} to be unloaded`);

async function settled(fx: Fixture, manager: RunManager, tools?: string[]): Promise<Run> {
    fx.faux.setResponses([reportResponse("done", "one")]);

    const run = await manager.start({ task: "first task", tools }, fx.ctx);

    await waitForTurns(manager, run, 1);

    return run;
}

async function setup(t: TestContext, delay: number | undefined = DELAY_MS) {
    const fx = await createFixture(t);
    const manager = fx.createManagerWith({ unloadAfterMs: () => delay });

    return { fx, manager };
}

test("a settled run is unloaded, keeps its transcript and reopens with its conversation", async (t) => {
    const { fx, manager } = await setup(t);
    const run = await settled(fx, manager);
    const before = run.transcript().length;

    await unloaded(run);

    assert.equal(run.transcript().length, before);

    let seen: Context | undefined;

    fx.faux.setResponses([
        (context) => {
            seen = context;

            return reportResponse("done", "two");
        },
    ]);

    const outcome = await manager.send(run, "second message", "main-agent");

    await waitForTurns(manager, run, 2);

    const history = JSON.stringify(seen?.messages);

    assert.equal(outcome, "started");
    assert.ok(history.includes("first task"));
    assert.ok(history.includes("second message"));
    await unloaded(run);
});

test("without a delay a settled run stays loaded", async (t) => {
    const fx = await createFixture(t);
    const keeping = fx.createManagerWith({ unloadAfterMs: () => undefined });
    const unloading = fx.createManagerWith({ unloadAfterMs: () => DELAY_MS });
    const kept = await settled(fx, keeping);
    // A run that settles later and is unloaded shows that the delay has passed.
    const sentinel = await settled(fx, unloading);

    await unloaded(sentinel);

    assert.equal(kept.isLive, true);
});

test("a new turn cancels the unload and a running run is never unloaded", async (t) => {
    const { fx, manager } = await setup(t);
    const run = await settled(fx, manager);
    const gate = createGate();
    const reached = createGate();

    fx.faux.setResponses([gatedResponse(gate, reached.open)]);
    await manager.send(run, "again", "main-agent");
    await within(reached.opened, "the second turn");

    const sentinel = await settled(fx, manager);

    await unloaded(sentinel);

    assert.equal(run.isLive, true);
    assert.equal(run.state, "running");

    gate.open();
    await waitForTurns(manager, run, 2);
    await unloaded(run);
});

for (const { handler, live } of [
    { handler: true, live: true },
    { handler: false, live: false },
]) {
    test(`a run with an extension tool ${handler ? "whose extension has" : "without"} a shutdown handler ${live ? "stays loaded" : "is unloaded"}`, async (t) => {
        const fx = await createFixture(t);
        const path = join(fx.root, "ext.js");

        writeFileSync(
            path,
            `export default function (pi) {
    ${handler ? 'pi.on("session_shutdown", () => {});' : ""}
    pi.registerTool({
        name: "ext_tool",
        label: "ext_tool",
        description: "A tool.",
        parameters: { type: "object", properties: {} },
        async execute() { return { content: [{ type: "text", text: "x" }], details: {} }; },
    });
}
`,
        );

        const manager = fx.createManagerWith({
            unloadAfterMs: () => DELAY_MS,
            extensionTools: () => [{ name: "ext_tool", description: "A tool.", path }],
        });
        const run = await settled(fx, manager, ["ext_tool"]);
        const sentinel = await settled(fx, manager);

        await unloaded(sentinel);

        assert.equal(run.isLive, live);
    });
}

test("sends that race with unloads all succeed, once each, in one unbroken run file", async (t) => {
    const { fx, manager } = await setup(t, 1);
    const sends = 12;

    fx.faux.setResponses(
        Array.from({ length: sends + 1 }, (_, i) => reportResponse("done", `r${i}`)),
    );

    const run = await manager.start({ task: "first task" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    for (let i = 0; i < sends; i += 1) {
        // Varies where in the unload the send arrives: before the timer, during it, and after.
        await new Promise((resolve) => setTimeout(resolve, i % 4));
        assert.equal(await manager.send(run, `message-${i}`, "main-agent"), "started");
        await waitForTurns(manager, run, i + 2);
    }

    await unloaded(run);

    const entries = readJsonl(run.file).slice(1);
    const userTexts = entries
        .map((entry) => entry["message"] as { role?: string; content?: unknown } | undefined)
        .filter((message) => message?.role === "user")
        .map((message) => JSON.stringify(message!.content));

    assert.equal(userTexts.length, sends + 1);

    for (let i = 0; i < sends; i += 1) {
        assert.equal(userTexts.filter((text) => text.includes(`message-${i}"`)).length, 1);
    }

    // One chain: every entry follows the one written before it.
    assert.deepEqual(
        entries.slice(1).map((entry) => entry["parentId"]),
        entries.slice(0, -1).map((entry) => entry["id"]),
    );
});
