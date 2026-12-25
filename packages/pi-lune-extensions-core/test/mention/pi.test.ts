import assert from "node:assert/strict";
import { errorMonitor, getEventListeners } from "node:events";
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { SessionCatalog } from "../../src/mention/catalog.ts";
import { PiSessions } from "../../src/mention/pi.ts";
import { isolateExternalSessions, SessionFile } from "../harness/session-fixtures.ts";

const session = new SessionFile();
const inputs = [
    { kind: "complete", data: session.jsonl(), expected: session.id },
    { kind: "headerless", data: `{"type":"message"}\n${session.jsonl()}`, expected: undefined },
];

async function listed(t: TestContext, data = session.jsonl()) {
    const dir = await mkdtemp(join(tmpdir(), "pi-read-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    isolateExternalSessions(t, dir);
    const path = join(dir, "one.jsonl");
    await writeFile(path, data);
    const controller = new AbortController();
    const { signal } = controller;
    const [file] = await new PiSessions(dir).list(signal);
    assert.ok(file);

    // Keep Node's real stream and its event ordering. Only this file gets controllable I/O.
    const io = { open: fs.open, read: fs.read, close: fs.close };
    const events: (NodeJS.ErrnoException | "close")[] = [];
    const create = fs.createReadStream;
    const observe: typeof create = (name, options) => {
        if (name !== path) return create(name, options);
        const config = typeof options === "string" ? { encoding: options } : options;
        const stream = create(name, { ...config, fs: io });
        // A normal error listener here would hide an unhandled error in production.
        stream.on(errorMonitor, (error: Error) => events.push(error));
        stream.once("close", () => events.push("close"));
        return stream;
    };
    const mock = t.mock.method(fs, "createReadStream", observe);
    syncBuiltinESMExports();
    t.after(() => {
        mock.mock.restore();
        syncBuiltinESMExports();
    });
    return { file, controller, signal, io, events };
}

for (const { kind, data, expected } of inputs) {
    test(`a ${kind} Pi file is closed and detached before immediate shutdown`, async (t) => {
        const { file, controller, signal, events } = await listed(t, data);
        const result = await file.read(signal);
        const listeners = getEventListeners(signal, "abort");
        controller.abort();

        assert.deepEqual(events, ["close"]);
        assert.deepEqual(listeners, []);
        assert.equal(result?.session.id, expected);
    });

    test(`a ${kind} Pi file reports a close failure instead of returning a result`, async (t) => {
        const { file, signal, io, events } = await listed(t, data);
        const failure = Object.assign(new Error("close failed"), { code: "EIO" });
        t.mock.method(io, "close", (fd: number, done: fs.NoParamCallback) => {
            fs.close(fd, (error) => done(error ?? failure));
        });

        await assert.rejects(file.read(signal), (error) => error === failure);
        assert.deepEqual(events, [failure, "close"]);
        assert.deepEqual(getEventListeners(signal, "abort"), []);
    });
}

test("a Pi file removed after listing preserves ENOENT for the store", async (t) => {
    const { file, signal, events } = await listed(t);
    await rm(file.path);

    await assert.rejects(file.read(signal), { code: "ENOENT", path: file.path });
    assert.equal(events.at(-1), "close");
    assert.deepEqual(getEventListeners(signal, "abort"), []);
});

test("cancellation wins over a pending open failure without leaving a late error", async (t) => {
    const { file, controller, signal, events } = await listed(t);
    await rm(file.path);

    const pending = file.read(signal);
    controller.abort();

    await assert.rejects(pending, { name: "AbortError" });
    assert.ok(events[0] instanceof Error);
    assert.equal(events[0].code, "ENOENT");
    assert.equal(events[1], "close");
});

test("disposing a catalog while a listed file disappears closes the stream without reporting", async (t) => {
    const { file, io, events } = await listed(t);
    const reports: unknown[] = [];
    const catalog = new SessionCatalog(dirname(file.path), (error) => reports.push(error));
    t.after(() => catalog.dispose());
    // The scan has already statted the file. Shut down before the open callback runs.
    t.mock.method(io, "open", (...args: Parameters<typeof fs.open>) => {
        fs.renameSync(file.path, `${file.path}.moved`);
        fs.open(...args);
        catalog.dispose();
    });

    await assert.rejects(catalog.reload(), { name: "AbortError" });
    assert.ok(events[0] instanceof Error);
    assert.equal(events[0].code, "ENOENT");
    assert.equal(events[1], "close");
    assert.deepEqual(reports, []);
});

test("a failed in-flight read closes before rejecting with the cancellation reason", async (t) => {
    const { file, controller, signal, io, events } = await listed(t);
    const reason = new Error("session replaced");
    const failure = new Error("read failed");
    // Hold the callback until the reader is waiting for its first line.
    type FailRead = (error: Error) => void;
    const reading = new Promise<FailRead>((started) => {
        t.mock.method(
            io,
            "read",
            (...args: [number, Buffer, number, number, number | null, FailRead]) =>
                started(args[5]),
        );
    });
    const pending = file.read(signal);
    const finish = await reading;
    controller.abort(reason);
    setImmediate(finish, failure);

    await assert.rejects(pending, (error) => error === reason);
    assert.deepEqual(events, [failure, "close"]);
});
