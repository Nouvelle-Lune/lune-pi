import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { StartGate } from "../../src/delivery/index.ts";
import { createFakePi } from "../harness/fake-pi.ts";

function setup(t: TestContext) {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const host = createFakePi();
    const state = { wanted: true, ready: true, opened: 0, looked: 0 };
    const gate = new StartGate(host.pi, {
        wanted: () => state.wanted,
        ready: () => {
            state.looked++;
            return state.ready;
        },
        open: () => {
            state.opened++;
        },
    });
    /** Advances in small steps, as timers that arm further timers need. */
    const pass = (ms: number) => {
        for (let passed = 0; passed < ms; passed += 1) t.mock.timers.tick(1);
    };
    return { host, gate, state, pass };
}

test("opens in a task of its own, once, when something is wanted and Pi is ready", (t) => {
    const { gate, state, pass } = setup(t);

    gate.request();
    assert.equal(state.opened, 0);
    pass(1);
    assert.equal(state.opened, 1);
    pass(1_000);
    assert.equal(state.opened, 1);
});

test("looks no sooner than the delay of the latest request", (t) => {
    const { gate, state, pass } = setup(t);

    gate.request(100);
    pass(60);
    gate.request(100);
    pass(99);
    assert.equal(state.opened, 0);
    pass(1);
    assert.equal(state.opened, 1);
});

test("while not ready it tries again every 200 ms, and opens once ready", (t) => {
    const { gate, state, pass } = setup(t);
    state.ready = false;

    gate.request();
    pass(1);
    assert.equal(state.looked, 1);
    pass(199);
    assert.equal(state.looked, 1);
    pass(1);
    assert.equal(state.looked, 2);

    state.ready = true;
    pass(200);
    assert.equal(state.opened, 1);
    pass(1_000);
    assert.equal(state.opened, 1);
});

test("stops looking when nothing is wanted any more", (t) => {
    const { gate, state, pass } = setup(t);
    state.ready = false;
    gate.request();
    pass(1);

    state.wanted = false;
    pass(200);
    state.wanted = true;
    state.ready = true;
    pass(2_000);

    assert.equal(state.opened, 0);
});

test("close() stops it until the next request", (t) => {
    const { gate, state, pass } = setup(t);

    gate.request(100);
    gate.close();
    pass(2_000);
    assert.equal(state.opened, 0);

    gate.request();
    pass(1);
    assert.equal(state.opened, 1);
});

test("a typed message holds it for 3 s", (t) => {
    const { host, gate, state, pass } = setup(t);
    host.emit("input", { source: "interactive", text: "hello" });

    gate.request();
    pass(2_900);
    assert.equal(state.opened, 0);
    pass(300);
    assert.equal(state.opened, 1);
});

test("the run of a typed message releases the hold", (t) => {
    const { host, gate, state, pass } = setup(t);
    host.emit("input", { source: "interactive", text: "hello" });
    gate.request();
    pass(500);
    assert.equal(state.opened, 0);

    host.emit("before_agent_start");
    pass(200);

    assert.equal(state.opened, 1);
});

test("a message from an extension does not hold it", (t) => {
    const { host, gate, state, pass } = setup(t);
    host.emit("input", { source: "extension", text: "hello" });

    gate.request();
    pass(1);

    assert.equal(state.opened, 1);
});

test("dispose() removes its listeners and its timer", (t) => {
    const { host, gate, state, pass } = setup(t);
    gate.request(100);

    gate.dispose();
    pass(2_000);

    assert.equal(state.opened, 0);
    assert.equal(host.listenerCount(), 0);
});

test("a request after dispose() never opens it", (t) => {
    const { gate, state, pass } = setup(t);

    gate.dispose();
    gate.request();
    pass(2_000);

    assert.equal(state.opened, 0);
});
