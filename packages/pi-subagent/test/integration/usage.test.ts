/**
 * What each turn of a run adds to the main session's totals: `usage` entries in the parent session,
 * as Pi's footer and `/session` count them.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";

import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";

import type { Run } from "../../src/run/run.ts";
import { TURN_ENTRY_TYPE } from "../../src/run/types.ts";
import {
    createFixture,
    gatedResponse,
    readJsonl,
    reportResponse,
    treeEvent,
    waitForTurns,
    type Fixture,
} from "../harness/fixture.ts";
import { createGate, within } from "../harness/wait.ts";

/** The usage of `requests` model requests, each priced as `createPricedFixture` prices them. */
function usageOfRequests(requests: number): Usage {
    return {
        input: 100 * requests,
        output: 10 * requests,
        cacheRead: 20 * requests,
        cacheWrite: 5 * requests,
        totalTokens: 135 * requests,
        cost: {
            input: 0.5 * requests,
            output: 0.25 * requests,
            cacheRead: 0.125 * requests,
            cacheWrite: 0.125 * requests,
            total: requests,
        },
    };
}

/**
 * The faux provider estimates tokens from the text and prices nothing, so each answered request gets
 * fixed figures instead. An aborted request has none, as with a provider that had not answered.
 * `responseModels` names, request by request, the model that a router says it answered with.
 */
async function createPricedFixture(t: TestContext, responseModels: string[] = []) {
    const fx = await createFixture(t);
    const { provider } = fx.faux;
    const price = (message: AssistantMessage) => {
        const answered = message.stopReason !== "aborted";

        message.usage = usageOfRequests(answered ? 1 : 0);

        const responseModel = answered ? responseModels.shift() : undefined;

        if (responseModel) {
            message.responseModel = responseModel;
        }
    };

    fx.runtime.registerNativeProvider({
        ...provider,
        streamSimple: (...args) => {
            const stream = provider.streamSimple(...args);

            // Registered before the session awaits the result, so it sees the priced message.
            void stream.result().then(price);

            return stream;
        },
    });

    return fx;
}

function recorded(fx: Fixture) {
    return fx.parent.getEntries().flatMap((entry) => {
        if (entry.type !== "usage") {
            return [];
        }

        const { kind, provider, model, usage, note } = entry;

        return [{ kind, provider, model, usage, note }];
    });
}

function entryFor(run: Run, requests: number, model = "faux-1") {
    return {
        kind: "subagent",
        provider: "faux",
        model,
        usage: usageOfRequests(requests),
        note: run.title,
    };
}

/** A report without the required reason is rejected, so the turn goes on with another request. */
function rejectedReport(): AssistantMessage {
    return reportResponse("blocked", "Cannot.");
}

/** Starts a run that has had one answered request and waits in its second. */
async function startInSecondRequest(fx: Fixture, manager: ReturnType<Fixture["createManager"]>) {
    const gate = createGate();
    const reached = createGate();

    fx.faux.setResponses([rejectedReport(), gatedResponse(gate, reached.open)]);

    const run = await manager.start({ task: "work" }, fx.ctx);

    await within(reached.opened, "the second request to reach the model");

    return run;
}

test("a turn with several model requests adds one usage entry with their sum", async (t) => {
    const fx = await createPricedFixture(t);
    const manager = fx.createManager();

    fx.faux.setResponses([rejectedReport(), rejectedReport(), reportResponse("done", "ok")]);

    const run = await manager.start({ task: "work", title: "Audit the cache" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    const actual = recorded(fx);
    const expected = [{ ...entryFor(run, 3), note: "Audit the cache" }];

    assert.deepEqual(actual, expected);
});

test("a second turn records only its own usage", async (t) => {
    const fx = await createPricedFixture(t);
    const manager = fx.createManager();

    fx.faux.setResponses([rejectedReport(), reportResponse("done", "one")]);
    const run = await manager.start({ task: "work" }, fx.ctx);
    await waitForTurns(manager, run, 1);

    fx.faux.setResponses([reportResponse("done", "two")]);
    await manager.send(run, "again", "main-agent");
    await waitForTurns(manager, run, 2);

    const actual = recorded(fx);
    const expected = [entryFor(run, 2), entryFor(run, 1)];

    assert.deepEqual(actual, expected);
});

test("a run restored from its file records only the new turn", async (t) => {
    const fx = await createPricedFixture(t);
    const first = fx.createManager();

    fx.faux.setResponses([rejectedReport(), reportResponse("done", "one")]);
    const original = await first.start({ task: "work" }, fx.ctx);
    await waitForTurns(first, original, 1);
    await first.shutdown();

    const second = fx.createManager();

    second.restore();

    const run = second.branchRun(original.id);

    fx.faux.setResponses([reportResponse("done", "two")]);
    await second.send(run, "again", "main-agent");
    await waitForTurns(second, run, 2);

    const actual = recorded(fx);
    const expected = [entryFor(run, 2), entryFor(run, 1)];

    assert.deepEqual(actual, expected);
});

/** What a crash leaves: the turn's messages without the record of its end, which is written last. */
function dropLastTurnRecord(file: string): void {
    const last = readJsonl(file).at(-1)!;

    assert.equal(last["customType"], TURN_ENTRY_TYPE);

    const lines = readFileSync(file, "utf8").trimEnd().split("\n");

    writeFileSync(file, `${lines.slice(0, -1).join("\n")}\n`);
}

test("a turn that was cut off without an end counts with the run's next turn", async (t) => {
    const fx = await createPricedFixture(t);
    const first = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "one")]);
    const original = await first.start({ task: "work" }, fx.ctx);
    await waitForTurns(first, original, 1);

    fx.faux.setResponses([rejectedReport(), reportResponse("done", "two")]);
    await first.send(original, "again", "main-agent");
    await waitForTurns(first, original, 2);
    await first.shutdown();
    dropLastTurnRecord(original.file);

    const second = fx.createManager();

    second.restore();

    const run = second.branchRun(original.id);
    // A crash would have left no entry for the second turn; only what comes now is compared.
    const before = recorded(fx).length;

    fx.faux.setResponses([reportResponse("done", "three")]);
    await second.send(run, "go on", "main-agent");
    await waitForTurns(second, run, 2);

    const actual = recorded(fx).slice(before);
    const expected = [entryFor(run, 3)];

    assert.deepEqual(actual, expected);
});

test("a turn answered by two models adds one entry for each", async (t) => {
    // The first request is answered by the model that was asked, the second by a routed one.
    const fx = await createPricedFixture(t, ["faux-1", "faux-routed"]);
    const manager = fx.createManager();

    fx.faux.setResponses([rejectedReport(), reportResponse("done", "ok")]);

    const run = await manager.start({ task: "work" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    const actual = recorded(fx);
    const expected = [entryFor(run, 1), entryFor(run, 1, "faux-routed")];

    assert.deepEqual(actual, expected);
});

test("a turn stopped before the model answered records nothing", async (t) => {
    const fx = await createPricedFixture(t);
    const manager = fx.createManager();
    const reached = createGate();

    fx.faux.setResponses([gatedResponse(createGate(), reached.open)]);

    const run = await manager.start({ task: "work" }, fx.ctx);

    await within(reached.opened, "the request to reach the model");
    await run.stop("user");

    assert.equal(run.turns, 1);
    assert.deepEqual(recorded(fx), []);
});

test("a turn that the main session's shutdown ends is recorded", async (t) => {
    const fx = await createPricedFixture(t);
    const manager = fx.createManager();
    const run = await startInSecondRequest(fx, manager);

    await manager.shutdown();

    assert.equal(run.lastTurn?.stoppedBy, "shutdown");
    assert.deepEqual(recorded(fx), [entryFor(run, 1)]);
});

test("a turn stopped because the user leaves its branch is recorded", async (t) => {
    const fx = await createPricedFixture(t);
    const manager = fx.createManager();
    const base = fx.parent.appendMessage({ role: "user", content: "hello", timestamp: 1 });
    const run = await startInSecondRequest(fx, manager);

    fx.state.selectAnswer = "Stop them";
    await manager.beforeTree(
        treeEvent({ oldLeafId: fx.parent.getLeafId(), commonAncestorId: base }),
        fx.ctx,
    );

    assert.equal(run.lastTurn?.stoppedBy, "branch");
    assert.deepEqual(recorded(fx), [entryFor(run, 1)]);
});

test("when the usage cannot be added, the turn ends, the report arrives and a diagnostic says why", async (t) => {
    const fx = await createPricedFixture(t);
    const manager = fx.createManager();

    fx.pi.appendUsage = () => {
        throw new Error("usage rejected by the session");
    };
    fx.faux.setResponses([reportResponse("done", "the findings")]);

    const run = await manager.start({ task: "work" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    const [sent] = await fx.pi.waitForMessages(1);

    assert.equal(run.state, "idle");
    assert.equal(run.lastTurn?.report?.summary, "the findings");
    assert.match(String(sent!.message.content), /the findings/);
    assert.match(
        run.diagnostics.map((diagnostic) => diagnostic.message).join("\n"),
        /usage rejected by the session/,
    );
});
