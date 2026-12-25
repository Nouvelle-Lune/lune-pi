import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { fauxAssistantMessage, fauxToolCall, type AssistantMessage } from "@earendil-works/pi-ai";

import { requestLimitMessage } from "../../src/run/guide.ts";
import type { RunManager } from "../../src/run/run-manager.ts";
import type { Run } from "../../src/run/run.ts";
import {
    createFixture,
    definition,
    readJsonl,
    reportResponse,
    waitForTurns,
    type Fixture,
} from "../harness/fixture.ts";

const LIMIT = 3;

const work = (): AssistantMessage =>
    fauxAssistantMessage(fauxToolCall("bash", { command: "true" }), { stopReason: "toolUse" });
const working = (count: number) => Array.from({ length: count }, work);

/** `null` sets no limit; a default parameter would replace an `undefined`. */
async function setup(t: TestContext, limit: number | null = LIMIT) {
    const fx = await createFixture(t);
    const manager = fx.createManagerWith({ requestLimit: async () => limit ?? undefined });

    return { fx, manager };
}

async function turn(fx: Fixture, manager: RunManager, responses: AssistantMessage[]): Promise<Run> {
    fx.faux.setResponses(responses);

    const run = await manager.start({ task: "work" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    return run;
}

/** How often the run file holds the message that tells the run to wrap up. */
function wrapUpMessages(run: Run): number {
    const expected = requestLimitMessage(LIMIT);

    return readJsonl(run.file).filter(
        (entry) => entry["type"] === "custom_message" && entry["content"] === expected,
    ).length;
}

const warnings = (run: Run) =>
    run.diagnostics.filter((diagnostic) => diagnostic.level === "warning").length;

test("a turn that reports after being told at the limit records it once", async (t) => {
    const { fx, manager } = await setup(t);
    const run = await turn(fx, manager, [
        ...working(LIMIT),
        reportResponse("blocked", "half", { reason: "limit" }),
    ]);

    assert.equal(run.state, "idle");
    assert.equal(run.lastTurn?.requestLimit, LIMIT);
    assert.equal(run.lastTurn?.stoppedBy, undefined);
    assert.equal(run.lastTurn?.report?.status, "blocked");
    assert.equal(wrapUpMessages(run), 1);
    assert.equal(warnings(run), 1);
});

test("the message at the limit reaches the model in the same turn", async (t) => {
    const { fx, manager } = await setup(t);
    let seen = "";

    fx.faux.setResponses([
        ...working(LIMIT),
        (context) => {
            seen = JSON.stringify(context.messages.at(-1));

            return reportResponse("done", "ok");
        },
    ]);

    const run = await manager.start({ task: "work" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    assert.ok(seen.includes(JSON.stringify(requestLimitMessage(LIMIT))));
    assert.equal(run.turns, 1);
});

test("a turn that reports with its limit-th request was in time", async (t) => {
    const { fx, manager } = await setup(t);
    const run = await turn(fx, manager, [...working(LIMIT - 1), reportResponse("done", "ok")]);

    assert.equal(run.lastTurn?.requestLimit, undefined);
    assert.equal(wrapUpMessages(run), 0);
    assert.equal(warnings(run), 0);
});

test("a turn that keeps working three requests past the limit is stopped and reported", async (t) => {
    const { fx, manager } = await setup(t);
    let requests = 0;
    const counted = () => {
        requests += 1;

        return work();
    };

    fx.faux.setResponses(Array.from({ length: 12 }, () => counted));

    const run = await manager.start({ task: "work" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    const [sent] = await fx.pi.waitForMessages(1);
    const details = sent!.message.details as { runs: Array<Record<string, unknown>> };

    assert.equal(requests, LIMIT + 3);
    assert.equal(run.state, "interrupted");
    assert.equal(run.lastTurn?.stoppedBy, "limit");
    assert.equal(run.lastTurn?.requestLimit, LIMIT);
    assert.equal(wrapUpMessages(run), 1);
    assert.deepEqual(
        [
            details.runs[0]!["runId"],
            details.runs[0]!["stoppedBy"],
            details.runs[0]!["requestLimit"],
        ],
        [run.id, "limit", LIMIT],
    );
});

test("each turn counts its requests from zero", async (t) => {
    const { fx, manager } = await setup(t);
    const run = await turn(fx, manager, [...working(LIMIT - 1), reportResponse("done", "one")]);

    fx.faux.setResponses([...working(LIMIT - 1), reportResponse("done", "two")]);
    await manager.send(run, "again", "main-agent");
    await waitForTurns(manager, run, 2);

    assert.equal(run.lastTurn?.requestLimit, undefined);
    assert.equal(wrapUpMessages(run), 0);
});

test("a definition's own limit wins over the default, which applies without one", async (t) => {
    const fx = await createFixture(t);
    const manager = fx.createManagerWith({
        definitions: [definition({ name: "own", maxRequests: 7 }), definition({ name: "plain" })],
        requestLimit: async () => LIMIT,
    });
    const limits: Array<number | undefined> = [];

    for (const agent of ["own", "plain", undefined]) {
        fx.faux.setResponses([reportResponse("done", "ok")]);

        const run = await manager.start({ task: "work", agent }, fx.ctx);

        await waitForTurns(manager, run, 1);
        limits.push(run.snapshot?.maxRequests);
    }

    assert.deepEqual(limits, [7, LIMIT, LIMIT]);
});

test("without any limit a long turn is not interrupted", async (t) => {
    const { fx, manager } = await setup(t, null);
    const run = await turn(fx, manager, [...working(10), reportResponse("done", "ok")]);

    assert.equal(run.snapshot?.maxRequests, undefined);
    assert.equal(run.state, "idle");
    assert.equal(run.lastTurn?.requestLimit, undefined);
});
