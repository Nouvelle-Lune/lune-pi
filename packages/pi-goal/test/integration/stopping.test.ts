import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
    blocked,
    calls,
    clock,
    complete,
    goalCall,
    Harness,
    MINUTE,
    say,
    setWakeup,
    wakeup,
    work,
} from "../harness.ts";

test("an unexplained stop is continued and a finished goal is never continued", async (t) => {
    const h = await Harness.create(t);
    h.script(say("stopped"), complete(), say("final reply"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);

    assert.equal(h.goal()?.state, "finished");
    assert.equal(h.counts().automaticRuns, 1);

    h.script(say("an ordinary answer"));
    await h.prompt("a later question");
    await h.settle(4);
    h.script(say("another ordinary answer"));
    h.event();
    await h.settle(5);
    assert.equal(h.goal()?.state, "finished");
});

test("a waiting goal makes no model call until a message arrives", async (t) => {
    const h = await Harness.create(t);
    h.script(setWakeup("CHECK-BUILD", { wait: true }));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    assert.equal(h.goal()?.stop?.kind, "waiting");

    clock.advance(30 * MINUTE);
    await h.idle(400);
    assert.equal(h.requests.length, 1);

    h.script(complete(), say("final reply"));
    await h.prompt("it is done");
    await h.settle(3);
});

test("set without `wait` waits and ends the run", async (t) => {
    const h = await Harness.create(t);
    h.script(setWakeup("CHECK-BUILD"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);

    assert.equal(h.goal()?.stop?.kind, "waiting");
    assert.deepEqual(h.refused("wakeup"), [false]);
});

test("a blocked report ends the run, shows what is needed and is not continued", async (t) => {
    const h = await Harness.create(t);
    h.script(blocked("NEED-NPM-LOGIN"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);

    assert.equal(h.goal()?.state, "active");
    assert.deepEqual(h.goal()?.stop, { kind: "blocked", need: "NEED-NPM-LOGIN" });
    assert.ok(h.warnings().some((text) => text.includes("NEED-NPM-LOGIN")));
});

test("completion without evidence is refused", async (t) => {
    const h = await Harness.create(t);
    h.script(
        goalCall({ action: "complete" }),
        goalCall({ action: "complete", evidence: [] }),
        blocked(),
    );
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);

    assert.deepEqual(h.refused("goal"), [true, true, false]);
    assert.equal(h.goal()?.state, "active");
});

test("completion is refused while a typed message waits to be read", async (t) => {
    const h = await Harness.create(t);
    h.script(
        async () => {
            await h.type("ALSO-ADD-TESTS");
            return complete();
        },
        complete(),
        say("final reply"),
    );
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);

    assert.deepEqual(h.refused("goal"), [true, false]);
    assert.ok(h.carries(1, "ALSO-ADD-TESTS"));
    assert.equal(h.goal()?.state, "finished");
});

test("a declared wait does not count when a later message arrives in the same run", async (t) => {
    const h = await Harness.create(t);
    h.script(
        async () => {
            await h.session.prompt("ONE-MORE-THING", { streamingBehavior: "followUp" });
            return setWakeup("CHECK-BUILD");
        },
        say("noted"),
        blocked(),
    );
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);

    assert.ok(h.carries(1, "ONE-MORE-THING"));
    assert.equal(h.goal()?.stop?.kind, "blocked");
});

test("a declared wait does not count after a later batch of tool calls", async (t) => {
    const h = await Harness.create(t);
    h.script(
        calls(["wakeup", { action: "set", delay_minutes: 60, message: "M" }], ["work"]),
        work(),
        say("done for now"),
        blocked(),
    );
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(4);

    assert.equal(h.counts().automaticRuns, 1);
});

test("a declaration in a mixed batch still counts after the extra turn", async (t) => {
    const h = await Harness.create(t);
    h.script(
        calls(["wakeup", { action: "set", delay_minutes: 60, message: "M" }], ["work"]),
        say("now waiting"),
    );
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(2);

    assert.equal(h.goal()?.stop?.kind, "waiting");
    assert.equal(h.counts().automaticRuns, 0);
});

test("`wait: false` never silences the goal", async (t) => {
    const h = await Harness.create(t);
    h.script(setWakeup("CHECK-BUILD", { wait: false }), say("stopped"), blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);

    assert.equal(h.counts().automaticRuns, 1);
});

test("a wakeup pending from an earlier run does not explain a stop until `wait`", async (t) => {
    const h = await Harness.create(t);
    h.script(setWakeup("CHECK-BUILD"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    const pending = h.pendingWakeup();

    h.script(say("noted"), wakeup({ action: "wait" }));
    h.event();
    await h.settle(3);

    assert.equal(h.counts().automaticRuns, 1);
    assert.equal(h.goal()?.stop?.kind, "waiting");
    assert.equal(h.pendingWakeup()?.id, pending?.id);
    assert.deepEqual(h.outcomes(), []);
});

test("an automated event lifts a blocked report, so its unexplained stop is continued", async (t) => {
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);

    h.script(say("noted"), blocked());
    h.event();
    await h.settle(3);
    assert.equal(h.counts().automaticRuns, 1);
});

/** Asks once to continue the run, with a message of its own. */
const CONTINUING_EXTENSION = `
export default (pi) => {
    let asked = false;
    pi.on("agent_before_settle", (event) => {
        if (asked) return;
        asked = true;
        const message = { customType: "test:other", content: "OTHER-CONTINUES", display: true };
        return { entries: [...event.entries, { type: "custom_message", ...message }], continue: true };
    });
};
`;

test("a run that another extension continues gets nothing added and is not counted", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-goal-other-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const other = join(dir, "continue.ts");
    writeFileSync(other, CONTINUING_EXTENSION);
    const h = await Harness.create(t, { extensionsBefore: [other] });
    const runsAtRequest: number[] = [];
    const recording = (message: ReturnType<typeof say>) => () => {
        runsAtRequest.push(h.counts().automaticRuns);
        return message;
    };
    h.script(recording(say("a")), recording(say("b")), recording(blocked()));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3, 300);

    const [first, second] = h.requests;
    assert.equal(second!.messages.length, first!.messages.length + 2);
    assert.equal(second!.messages.at(-1)!.text, "OTHER-CONTINUES");
    assert.deepEqual(runsAtRequest, [0, 0, 1]);
});

test("objective and continuation messages state that background shells and subagents require an explicit wakeup wait", async (t) => {
    const h = await Harness.create(t);
    h.script(
        say("stopping without declaring wait"),
        setWakeup("CHECK-BG", { wait: false }),
        say("still no wait"),
        wakeup({ action: "wait" }),
    );
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(4);

    assert.ok(h.carries(0, "background shells or subagents"));
    assert.ok(h.carries(1, 'action: "set"'));
    assert.ok(h.carries(1, "background shells, or subagents"));
    assert.ok(h.carries(3, 'action: "wait"'));
    assert.ok(h.carries(3, "background shells or subagents"));
    assert.equal(h.goal()?.stop?.kind, "waiting");
});
