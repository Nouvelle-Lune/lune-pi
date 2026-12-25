/** A message that another extension adds while the agent is stopping, and what it does to the stop. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { blocked, Harness, say, setWakeup, work } from "../harness.ts";

const OTHER = "test:other";

/** Another extension, which continues the run once after a turn that called `tool`. */
function continueAfter(h: Harness, tool: string, message?: string): void {
    let done = false;
    h.pi.on("turn_end", (event) => {
        if (done || !event.toolResults.some((result) => result.toolName === tool)) return;
        done = true;
        const drafts = message
            ? [
                  {
                      type: "custom_message" as const,
                      customType: OTHER,
                      content: message,
                      display: true,
                  },
              ]
            : [];
        return { entries: [...event.entries, ...drafts], continue: true };
    });
}

for (const [name, tool, explanation] of [
    ["a wait", "wakeup", setWakeup("CHECK-BUILD", { wait: true })],
    ["a blocked report", "goal", blocked("NEED-LOGIN")],
] as const) {
    test(`${name} no longer counts once another extension adds a message and continues`, async (t) => {
        const h = await Harness.create(t);
        continueAfter(h, tool, "OTHER-RESULT");
        h.script(explanation, say("noted"), blocked("NEED-AGAIN"));
        await h.prompt("/goal OBJ-ALPHA");
        await h.settle(3, 300);

        assert.ok(h.carries(1, "OTHER-RESULT"));
        assert.equal(h.counts().automaticRuns, 1);
        assert.deepEqual(h.goal()?.stop, { kind: "blocked", need: "NEED-AGAIN" });
    });
}

test("a message added before the agent explains its stop leaves the explanation standing", async (t) => {
    const h = await Harness.create(t);
    continueAfter(h, "work", "OTHER-RESULT");
    // The stopping turn is continued too, with nothing new for the agent.
    continueAfter(h, "goal");
    h.script(work(), blocked("NEED-LOGIN"), say("noted"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3, 300);

    assert.ok(h.carries(1, "OTHER-RESULT"));
    assert.equal(h.counts().automaticRuns, 0);
    assert.deepEqual(h.goal()?.stop, { kind: "blocked", need: "NEED-LOGIN" });
});

test("the goal's own objective message, stored after the stop, leaves it standing", async (t) => {
    const h = await Harness.create(t);
    // A goal set during a run is introduced with the next request and stored after its turn.
    h.onWork = async () => {
        if (!h.goal()) await h.prompt("/goal OBJ-ALPHA");
        return "worked";
    };
    continueAfter(h, "goal");
    h.script(work(), blocked("NEED-LOGIN"), say("noted"));
    await h.prompt("an ordinary task");
    await h.settle(3, 300);

    const stored = h.session.sessionManager
        .getBranch()
        .map((entry) => (entry.type === "custom_message" ? entry.customType : entry.type));
    const reply = h.session.sessionManager
        .getBranch()
        .findIndex((entry) => JSON.stringify(entry).includes("NEED-LOGIN"));
    assert.ok(stored.indexOf("pi-goal:objective", reply) > reply, "the objective follows it");
    assert.equal(h.counts().automaticRuns, 0);
    assert.deepEqual(h.goal()?.stop, { kind: "blocked", need: "NEED-LOGIN" });
});
