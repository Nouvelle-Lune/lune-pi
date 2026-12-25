/** `MessageDelivery` on a real Pi session: what the model reads and what the branch stores. */
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

import {
    createGate,
    fail,
    held,
    openSession,
    say,
    sleep,
    textOf,
    until,
    useWork,
} from "../harness/delivery-session.ts";

type Session = Awaited<ReturnType<typeof openSession>>;

/** Starts a prompt and returns once its model request is open. */
async function busy(s: Session, text = "work on it") {
    const gate = createGate();
    const count = s.requests.length;
    s.script(held(gate));
    const done = s.session.prompt(text);
    await until(() => s.requests.length > count, "the request is open");
    return { gate, done };
}

/** An exchange large enough for a compaction to remove. */
async function withHistory(s: Session) {
    const filler = "filler ".repeat(600);
    s.script(say(filler));
    await s.session.prompt(filler);
}

/** The conversation of the active branch, without the system prompt. */
const roles = (s: Session) =>
    s.branch().flatMap((entry) => {
        if (entry.type === "message")
            return entry.message.role === "system" ? [] : [entry.message.role];
        return entry.type === "custom_message" ? [entry.customType] : [];
    });

test("a result during a tool call is stored after the tool result and read by the next request", async (t) => {
    const s = await openSession(t);
    const whileWorking: string[][] = [];
    s.onWork(() => {
        s.deliver("JOB-A");
        whileWorking.push(s.stored());
    });
    s.script(useWork(), say("done"));

    await s.session.prompt("work on it");
    await s.settle(2);

    assert.deepEqual(whileWorking, [[]]);
    assert.deepEqual(roles(s), ["user", "assistant", "toolResult", "test:job", "assistant"]);
    assert.deepEqual(s.sent(1, "JOB-A"), ["JOB-A"]);
});

test("a result during the last turn makes the run go on for one more request", async (t) => {
    const s = await openSession(t);
    s.script(() => {
        s.deliver("JOB-A");
        return say("last words");
    }, say("read it"));
    let runs = 0;
    s.session.subscribe((event) => {
        if (event.type === "agent_start") runs++;
    });

    await s.session.prompt("work on it");
    await s.settle(2);

    assert.deepEqual(s.sent(1, "JOB-A"), ["JOB-A"]);
    assert.deepEqual(s.stored(), ["JOB-A"]);
    assert.equal(runs, 1);
});

test("Esc while a result waits stores it without a new request, and the next prompt reads it", async (t) => {
    const s = await openSession(t);
    const { done } = await busy(s);
    s.deliver("JOB-A");

    const cleared = s.session.clearQueue();
    await s.session.abort();
    await done;
    await s.settle(1, 800);

    assert.deepEqual(cleared, { steering: [], followUp: [] });
    assert.deepEqual(s.stored(), ["JOB-A"]);

    s.script(say("answer"));
    await s.session.prompt("PROMPT-NEXT");
    await s.settle(2);
    assert.deepEqual(s.sent(1, "JOB-A", "PROMPT-NEXT"), ["JOB-A", "PROMPT-NEXT"]);
});

test("editing the queued messages does not lose a waiting result", async (t) => {
    const s = await openSession(t);
    const { gate, done } = await busy(s);
    s.deliver("JOB-A");
    await s.session.prompt("TYPED-QUEUED", { streamingBehavior: "steer" });

    const cleared = s.session.clearQueue();
    assert.deepEqual(cleared.steering, ["TYPED-QUEUED"]);
    s.script(say("read it"));
    gate.open();
    await done;
    await s.settle(2);

    assert.deepEqual(s.sent(1, "JOB-A"), ["JOB-A"]);
    assert.deepEqual(s.stored(), ["JOB-A"]);
});

test("a result during `/compact` is stored once, after the compaction", async (t) => {
    const s = await openSession(t);
    await withHistory(s);
    const { done } = await busy(s);
    s.deliver("JOB-A");

    const compaction = createGate();
    s.holdCompaction(compaction.opened);
    const compacted = s.session.compact();
    await until(() => s.compactStarted, "the compaction is in progress");
    await sleep(800);
    assert.deepEqual(s.stored(), []);
    assert.equal(s.takes.length, 0);

    compaction.open();
    await compacted;
    await done;
    await s.settle(2, 800);

    const kinds = s.branch().map((entry) => entry.type);
    assert.equal(kinds.filter((kind) => kind === "compaction").length, 1);
    assert.deepEqual(s.stored(), ["JOB-A"]);
    assert.ok(kinds.indexOf("custom_message") > kinds.indexOf("compaction"));

    s.script(say("answer"));
    await s.session.prompt("PROMPT-NEXT");
    await s.settle(3);
    assert.deepEqual(s.sent(2, "JOB-A"), ["JOB-A"]);
});

test("`/tree` during a run takes the results only after the leaf has moved", async (t) => {
    const s = await openSession(t);
    s.script(say("first answer"));
    await s.session.prompt("first question");
    const firstQuestion = s.branch().find((entry) => entry.type === "message")!;
    const firstAnswer = s.branch().at(-1)!.id;
    const { done } = await busy(s, "second question");
    const secondQuestion = s.branch().at(-1)!.id;
    s.deliver("JOB-OLD-BRANCH", secondQuestion);
    s.deliver("JOB-SHARED", firstQuestion.id);

    const tree = createGate();
    s.holdTree(tree.opened);
    // Interactive mode stops the run first and moves afterwards.
    s.session.clearQueue();
    await s.session.abort();
    await done;
    const oldLeaf = s.branch().at(-1)!.id;
    const moved = s.session.navigateTree(firstAnswer);
    await until(() => s.treeStarted, "/tree is in progress");
    await sleep(800);
    assert.equal(s.takes.length, 0);
    tree.open();
    await moved;
    await s.settle(2, 800);

    assert.equal(s.takes.length, 1);
    assert.equal(s.takes[0]!.includes(secondQuestion), false);
    assert.deepEqual(s.stored(), ["JOB-SHARED"]);

    // The owner kept the other result, and asks again when its branch is back.
    s.script(say("read it"));
    await s.session.navigateTree(oldLeaf);
    await s.settle(3);
    assert.deepEqual(s.sent(2, "JOB-OLD-BRANCH"), ["JOB-OLD-BRANCH"]);
});

test("a result for an idle session starts one run", async (t) => {
    const s = await openSession(t);
    s.script(say("read it"));

    s.deliver("JOB-A");
    s.deliver("JOB-B");
    s.deliver("JOB-C");
    await s.settle(1);

    assert.equal(s.takes.length, 1);
    assert.deepEqual(s.sent(0, "JOB-"), ["JOB-A", "JOB-B", "JOB-C"]);
    assert.deepEqual(s.stored(), ["JOB-A", "JOB-B", "JOB-C"]);
});

test("a prompt that starts during the quiet time reads the result before its own text", async (t) => {
    const s = await openSession(t);
    s.script(say("answer"));

    s.deliver("JOB-A");
    await s.session.prompt("PROMPT-NOW");
    await s.settle(1, 800);

    assert.deepEqual(s.sent(0, "JOB-A", "PROMPT-NOW"), ["JOB-A", "PROMPT-NOW"]);
    assert.deepEqual(roles(s), ["test:job", "user", "assistant"]);
});

/** Holds a typed prompt in the `input` event, as an extension that prepares it would. */
function slowInput(release: Promise<void>, seen: () => void): ExtensionFactory {
    return (pi) => {
        pi.on("input", async (event) => {
            if (event.source === "extension") return;
            seen();
            await release;
        });
    };
}

test("a typed prompt still being prepared by a later extension is not rejected", async (t) => {
    const release = createGate();
    const reply = createGate();
    let preparing = false;
    const other = slowInput(release.opened, () => (preparing = true));
    const s = await openSession(t, { after: [other] });
    s.script(held(reply), say("second answer"));

    const done = s.session.prompt("PROMPT-TYPED").then(
        () => undefined,
        (error: Error) => error.message,
    );
    await until(() => preparing, "the prompt is being prepared");
    s.deliver("JOB-A");
    await sleep(800);
    const startedMeanwhile = s.requests.length;
    release.open();
    await sleep(50);
    reply.open();

    const actual = { startedMeanwhile, rejected: await done };
    assert.deepEqual(actual, { startedMeanwhile: 0, rejected: undefined });
    await s.settle(1);
    assert.deepEqual(s.sent(0, "JOB-A", "PROMPT-TYPED"), ["JOB-A", "PROMPT-TYPED"]);
});

test("a turn that ends with a model error leaves the result for a later run, once", async (t) => {
    const s = await openSession(t);
    s.script(() => {
        s.deliver("JOB-A");
        return fail();
    }, say("read it"));

    await s.session.prompt("work on it");
    await s.settle(2, 800);

    assert.deepEqual(s.sent(0, "JOB-A"), []);
    assert.deepEqual(s.sent(1, "JOB-A"), ["JOB-A"]);
    assert.deepEqual(roles(s), ["user", "assistant", "test:job", "assistant"]);
    assert.equal(s.takes.length, 1);
});

test("dispose() ends delivery, also of a result that already waits", async (t) => {
    const s = await openSession(t);
    const { gate, done } = await busy(s);
    s.deliver("JOB-A");

    s.dispose();
    gate.open();
    await done;
    await s.settle(1, 800);

    assert.equal(s.takes.length, 0);
    assert.deepEqual(s.stored(), []);
});

test("a `take()` with nothing neither continues nor starts a run, and a later result arrives", async (t) => {
    const s = await openSession(t);
    s.script(() => {
        s.request();
        return say("done");
    });
    await s.session.prompt("work on it");
    await s.settle(1);

    s.request();
    await s.settle(1);
    assert.equal(s.takes.length, 2);
    assert.deepEqual(s.stored(), []);

    s.script(say("read it"));
    s.deliver("JOB-A");
    await s.settle(2);
    assert.deepEqual(s.sent(1, "JOB-A"), ["JOB-A"]);
});

/** Adds its own entry at the end of the first turn and continues the run. */
function turnEndExtension(): ExtensionFactory {
    return (pi) => {
        let added = false;
        pi.on("turn_end", (event) => {
            if (added) return undefined;
            added = true;
            const draft = {
                type: "custom_message" as const,
                customType: "test:other",
                content: "OTHER",
                display: true,
            };
            return { entries: [...event.entries, draft], continue: true };
        });
    };
}

for (const order of ["before", "after"] as const) {
    test(`an extension loaded ${order} the owner keeps the entry it adds at the end of a turn`, async (t) => {
        const s = await openSession(t, { [order]: [turnEndExtension()] });
        s.script(() => {
            s.deliver("JOB-A");
            return say("done");
        }, say("read both"));

        await s.session.prompt("work on it");
        await s.settle(2);

        const expected = order === "before" ? ["OTHER", "JOB-A"] : ["JOB-A", "OTHER"];
        const actual = s
            .branch()
            .flatMap((entry) => (entry.type === "custom_message" ? [textOf(entry.content)] : []));
        assert.deepEqual(actual, expected);
        assert.deepEqual(s.sent(1, "JOB-A", "OTHER"), expected);
    });
}
