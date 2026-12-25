/** The waits of an idle session, on a controlled clock. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { MessageDelivery } from "../../src/delivery/index.ts";
import { createFakePi } from "../harness/fake-pi.ts";

function setup(t: TestContext, quietMs?: number) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const host = createFakePi();
    const waiting: string[] = [];
    const delivery = new MessageDelivery(host.pi, host.ctx, {
        ...(quietMs !== undefined && { quietMs }),
        take: () =>
            waiting
                .splice(0)
                .map((content) => ({ customType: "test:job", content, display: true })),
    });
    const deliver = (text: string) => {
        waiting.push(text);
        delivery.request();
    };
    const pass = (ms: number) => {
        for (let passed = 0; passed < ms; passed += 1) t.mock.timers.tick(1);
    };
    const contents = () => host.sent.map((message) => message.content);
    return { host, delivery, deliver, pass, contents };
}

test("results within the quiet time of each other go out together, 300 ms after the last", (t) => {
    const { host, deliver, pass, contents } = setup(t);

    deliver("A");
    pass(200);
    deliver("B");
    pass(299);
    assert.deepEqual(contents(), []);
    pass(1);

    assert.deepEqual(contents(), ["A", "B"]);
    assert.deepEqual(
        host.sent.map((message) => message.triggerTurn),
        [false, true],
    );
});

test("a stream of results that never pauses is delivered about 1 s after the first", (t) => {
    const { deliver, pass, contents } = setup(t);

    for (let step = 0; step < 5; step++) {
        deliver(`r${step}`);
        pass(step < 4 ? 200 : 199);
    }
    assert.deepEqual(contents(), []);
    pass(1);
    assert.deepEqual(contents(), ["r0", "r1", "r2", "r3", "r4"]);
});

test("the longest wait starts again for the results after a delivery", (t) => {
    const { deliver, pass, contents } = setup(t);
    deliver("first");
    pass(5_000);

    deliver("second");
    pass(299);
    assert.deepEqual(contents(), ["first"]);
    pass(1);

    assert.deepEqual(contents(), ["first", "second"]);
});

test("`quietMs: 0` delivers at once", (t) => {
    const { deliver, pass, contents } = setup(t, 0);

    deliver("A");
    pass(1);

    assert.deepEqual(contents(), ["A"]);
});

test("a busy session is left alone until it is idle", (t) => {
    const { host, deliver, pass, contents } = setup(t);
    host.setIdle(false);

    deliver("A");
    pass(5_000);
    assert.deepEqual(contents(), []);
    host.setIdle(true);
    pass(200);

    assert.deepEqual(contents(), ["A"]);
});

test("dispose() removes every handler and the pending delivery", (t) => {
    const { host, delivery, deliver, pass, contents } = setup(t);
    deliver("A");

    delivery.dispose();
    pass(2_000);

    assert.deepEqual(contents(), []);
    assert.equal(host.listenerCount(), 0);
});

test("a request after dispose() delivers nothing", (t) => {
    const { delivery, deliver, pass, contents } = setup(t);

    delivery.dispose();
    deliver("LATE");
    pass(2_000);

    assert.deepEqual(contents(), []);
});
