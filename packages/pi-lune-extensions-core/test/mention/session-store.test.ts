import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Stats } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { SessionCatalog } from "../../src/mention/catalog.ts";
import { PiSessions } from "../../src/mention/pi.ts";
import type { LocalSession } from "../../src/mention/session.ts";
import {
    SessionStore,
    sessionStoreFile,
    type SessionFile as StoredFile,
} from "../../src/mention/session-store.ts";
import {
    agyStep,
    agyTranscriptPath,
    agyUser,
    claudeMessage,
    codexMessage,
    codexMeta,
    jsonl,
    writeAgyHome,
} from "../harness/external-session-fixtures.ts";
import { isolateExternalSessions, SessionFile } from "../harness/session-fixtures.ts";

const signal = new AbortController().signal;

interface FakeFile extends StoredFile {
    stats: Stats;
    /** Calls to read(). */
    reads: number;
    text: string;
}

/**
 * A session file held in memory. Its title, project and message text each hold a word of their
 * own, such as `alphatitle`, `alphaproject` and `alphabody`.
 */
function fake(name: string, mtimeMs: number, text = `${name}body`, filePath?: string): FakeFile {
    const file: FakeFile = {
        path: filePath ?? `/sessions/${name}.jsonl`,
        stats: { ino: 1, size: 100, mtimeMs } as Stats,
        label: "Test",
        reads: 0,
        text,
        async read() {
            file.reads++;
            return {
                session: {
                    source: "pi",
                    path: file.path,
                    id: `id-${name}`,
                    cwd: `/work/${name}project`,
                    name: `${name}title`,
                    created: new Date(mtimeMs),
                    modified: new Date(mtimeMs),
                    messageCount: 1,
                    firstRequest: "",
                    lastRequest: "",
                },
                text: file.text,
            };
        },
    };
    return file;
}

const ids = (sessions: readonly { id: string }[]) => sessions.map((session) => session.id);
const reads = (files: readonly FakeFile[]) => files.map((file) => file.reads);
const forget = (files: readonly FakeFile[]) => files.forEach((file) => (file.reads = 0));
const found = (store: SessionStore, sessions: readonly LocalSession[], query: string) =>
    ids(store.search(sessions, query));

/**
 * Sessions with their dates as time values, for comparing whole sessions: Node 22 treats two
 * invalid dates as different.
 */
const comparable = (sessions: readonly LocalSession[]) =>
    sessions.map((session) => {
        const { created, modified } = session;
        assert.ok(created instanceof Date && modified instanceof Date);
        return { ...session, created: created.getTime(), modified: modified.getTime() };
    });

async function storeFixture(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), "session-store-"));
    const stores: SessionStore[] = [];
    t.after(async () => {
        stores.forEach((store) => store.close());
        await rm(root, { recursive: true, force: true });
    });
    const database = path.join(root, "lune-cache", "session-index.db");
    const reports: unknown[] = [];
    /** One store stands for one Pi process. */
    const open = (budget?: number, file = database) => {
        const store = new SessionStore(file, (error) => reports.push(error), budget);
        stores.push(store);
        return store;
    };
    /** A real file on disk, for the behaviors that depend on whether it still exists. */
    const onDisk = async (name: string, mtimeMs: number) => {
        const filePath = path.join(root, `${name}.jsonl`);
        await writeFile(filePath, name);
        return fake(name, mtimeMs, undefined, filePath);
    };
    return { root, database, reports, open, onDisk };
}

test("a second store reads nothing for unchanged files and returns equal sessions", async (t) => {
    const env = await storeFixture(t);
    const plain = fake("alpha", 1);
    const odd = fake("bravo", 2);
    const read = odd.read;
    odd.read = async (readSignal) => {
        const result = (await read(readSignal))!;
        return {
            ...result,
            session: { ...result.session, name: undefined, created: new Date(Number.NaN) },
        };
    };
    const files = [plain, odd];
    const fresh = (await env.open().scan(files, signal)).sessions;
    forget(files);

    const restored = (await env.open().scan(files, signal)).sessions;

    assert.deepEqual(reads(files), [0, 0]);
    assert.deepEqual(comparable(restored), comparable(fresh));
    assert.equal(restored[1]!.name, undefined);
    assert.ok(Number.isNaN(restored[1]!.created.getTime()));
});

test("a file with another inode, size or modification time is read again and its old words are gone", async (t) => {
    const env = await storeFixture(t);
    const files = [fake("alpha", 4), fake("bravo", 3), fake("charlie", 2), fake("delta", 1)];
    const store = env.open();
    await store.scan(files, signal);
    forget(files);
    const [byInode, bySize, byTime] = files as [FakeFile, FakeFile, FakeFile];
    byInode.stats = { ...byInode.stats, ino: 2 } as Stats;
    bySize.stats = { ...bySize.stats, size: 101 } as Stats;
    byTime.stats = { ...byTime.stats, mtimeMs: 9 } as Stats;
    for (const file of files) file.text = file.text.replace("body", "rewritten");

    const { sessions } = await store.scan(files, signal);

    assert.deepEqual(reads(files), [1, 1, 1, 0]);
    assert.deepEqual(found(store, sessions, "alphabody"), []);
    assert.deepEqual(found(store, sessions, "alpharewritten"), ["id-alpha"]);
});

test("a file without a listable session is remembered and not read again", async (t) => {
    const env = await storeFixture(t);
    const empty = fake("alpha", 1);
    empty.read = async () => {
        empty.reads++;
        return undefined;
    };
    await env.open().scan([empty], signal);

    const { sessions } = await env.open().scan([empty], signal);

    assert.deepEqual(sessions, []);
    assert.equal(empty.reads, 1);
});

test("sessions come back in the order of the given files", async (t) => {
    const env = await storeFixture(t);
    const files = [fake("old", 1), fake("new", 3), fake("mid", 2)];

    const { sessions } = await env.open().scan(files, signal);

    assert.deepEqual(ids(sessions), ["id-old", "id-new", "id-mid"]);
});

test("text at the very end of a very long session is searchable and has an excerpt", async (t) => {
    const env = await storeFixture(t);
    const file = fake("alpha", 1, `${"filler words ".repeat(200_000)}zebrafinch`);
    await env.open().scan([file], signal);
    const store = env.open();

    const { sessions } = await store.scan([file], signal);

    assert.deepEqual(found(store, sessions, "zebrafinch"), ["id-alpha"]);
    assert.match(store.excerpt(sessions[0]!, "zebrafinch") ?? "", /zebrafinch/);
});

/** Three sessions of 1000 bytes of text each; a budget of 2500 holds the two newest. */
function threeSessions() {
    const long = (word: string) => `${word} `.padEnd(1_000, ".");
    // Listed oldest first, so that list order cannot stand in for the modification time.
    return [
        fake("charlie", 1, long("charliebody")),
        fake("bravo", 2, long("bravobody")),
        fake("alpha", 3, long("alphabody")),
    ];
}

test("a session beyond the budget stays listed and is found by title and project but not by text", async (t) => {
    const env = await storeFixture(t);
    const store = env.open(2_500);

    const { sessions } = await store.scan(threeSessions(), signal);

    assert.deepEqual(ids(sessions), ["id-charlie", "id-bravo", "id-alpha"]);
    assert.deepEqual(found(store, sessions, "bravobody"), ["id-bravo"]);
    assert.deepEqual(found(store, sessions, "charliebody"), []);
    assert.deepEqual(found(store, sessions, "charlietitle"), ["id-charlie"]);
    assert.deepEqual(found(store, sessions, "charlieproject"), ["id-charlie"]);
    assert.deepEqual(found(store, sessions, "pi"), ids(sessions));
    assert.equal(store.excerpt(sessions[0]!, "charliebody"), undefined);
});

test("an unchanged budget reads nothing, also for the sessions beyond it", async (t) => {
    const env = await storeFixture(t);
    const files = threeSessions();
    await env.open(2_500).scan(files, signal);
    forget(files);

    await env.open(2_500).scan(files, signal);

    assert.deepEqual(reads(files), [0, 0, 0]);
});

test("a smaller budget drops text without reading, and a larger one reads those files again", async (t) => {
    const env = await storeFixture(t);
    const files = threeSessions();
    const store = env.open();
    await store.scan(files, signal);
    forget(files);

    store.budget = 1_500;
    const smaller = (await store.scan(files, signal)).sessions;
    assert.deepEqual(reads(files), [0, 0, 0]);
    assert.deepEqual(found(store, smaller, "bravobody"), []);
    assert.deepEqual(found(store, smaller, "alphabody"), ["id-alpha"]);

    store.budget = 10_000;
    const larger = (await store.scan(files, signal)).sessions;
    assert.deepEqual(reads(files), [1, 1, 0]);
    assert.deepEqual(found(store, larger, "bravobody"), ["id-bravo"]);
    assert.deepEqual(found(store, larger, "charliebody"), ["id-charlie"]);
});

test("a session beyond the budget gets its text once a newer file is deleted", async (t) => {
    const env = await storeFixture(t);
    const newer = await env.onDisk("alpha", 2);
    const older = await env.onDisk("bravo", 1);
    const store = env.open(12);
    await store.scan([newer, older], signal);
    await rm(newer.path);

    const { sessions } = await store.scan([older], signal);

    assert.deepEqual(found(store, sessions, "bravobody"), ["id-bravo"]);
    assert.equal(older.reads, 2);
});

test("the entry of a deleted file is removed with its words", async (t) => {
    const env = await storeFixture(t);
    const kept = await env.onDisk("alpha", 2);
    const deleted = await env.onDisk("bravo", 1);
    const store = env.open();
    const [, removed] = (await store.scan([kept, deleted], signal)).sessions;
    await rm(deleted.path);

    await store.scan([kept], signal);

    assert.deepEqual(found(store, [removed!], "bravobody"), []);
    // The same path and version would be served from a stored entry.
    await env.open().scan([kept, deleted], signal);
    assert.equal(deleted.reads, 2);
});

test("an existing file that a scan did not list keeps its entry", async (t) => {
    const env = await storeFixture(t);
    const listed = await env.onDisk("alpha", 2);
    const unlisted = await env.onDisk("bravo", 1);
    await env.open().scan([listed, unlisted], signal);
    await env.open().scan([listed], signal);

    await env.open().scan([listed, unlisted], signal);

    assert.equal(unlisted.reads, 1);
});

test("a title kept outside the file is applied, stored and searchable without reading again", async (t) => {
    const env = await storeFixture(t);
    const file = fake("alpha", 1);
    const store = env.open();
    await store.scan([file], signal);
    const renamed: StoredFile = {
        ...file,
        current: (session) =>
            session.name === "renamed" ? session : { ...session, name: "renamed" },
    };

    const { sessions } = await store.scan([renamed], signal);

    assert.equal(sessions[0]!.name, "renamed");
    assert.deepEqual(found(store, sessions, "renamed"), ["id-alpha"]);
    assert.deepEqual(found(store, sessions, "alphatitle"), []);
    assert.deepEqual(found(store, sessions, "alphabody"), ["id-alpha"]);
    const [stored] = (await env.open().scan([file], signal)).sessions;
    assert.equal(stored!.name, "renamed");
    assert.equal(file.reads, 1);
});

test("a read error is reported with its label and path and does not stop the scan", async (t) => {
    const env = await storeFixture(t);
    const cause = new Error("boom");
    const broken = fake("alpha", 2);
    broken.read = async () => {
        throw cause;
    };

    const { sessions, errors } = await env.open().scan([broken, fake("bravo", 1)], signal);

    assert.deepEqual(ids(sessions), ["id-bravo"]);
    assert.deepEqual(
        errors.map((error) => [error.message, error.cause]),
        [[`Test: ${broken.path}: boom`, cause]],
    );
});

test("a file that vanished before it was read is skipped without an error", async (t) => {
    const env = await storeFixture(t);
    const gone = fake("alpha", 2);
    gone.read = async () => {
        throw Object.assign(new Error("no such file"), { code: "ENOENT" });
    };

    const { sessions, errors } = await env.open().scan([gone, fake("bravo", 1)], signal);

    assert.deepEqual(ids(sessions), ["id-bravo"]);
    assert.deepEqual(errors, []);
});

test("an aborted scan rejects and the next scan reads only the rest", async (t) => {
    const env = await storeFixture(t);
    const files = [fake("alpha", 3), fake("bravo", 2), fake("charlie", 1)];
    const abort = new AbortController();
    const second = files[1]!;
    const read = second.read;
    second.read = async (readSignal) => {
        abort.abort();
        return read(readSignal);
    };
    await assert.rejects(env.open().scan(files, abort.signal), { name: "AbortError" });
    second.read = read;
    forget(files);

    const { sessions } = await env.open().scan(files, signal);

    assert.deepEqual(reads(files), [0, 1, 1]);
    assert.equal(sessions.length, 3);
});

test("a damaged database is reported once, rebuilt, and every session is returned", async (t) => {
    const env = await storeFixture(t);
    await mkdir(path.dirname(env.database), { recursive: true });
    await writeFile(env.database, "this is not a database ".repeat(500));
    const files = [fake("alpha", 2), fake("bravo", 1)];

    const { sessions } = await env.open().scan(files, signal);

    assert.deepEqual(ids(sessions), ["id-alpha", "id-bravo"]);
    assert.equal(env.reports.length, 1);
    assert.match(String(env.reports[0]), /damaged session index/);
    forget(files);
    await env.open().scan(files, signal);
    assert.deepEqual(reads(files), [0, 0]);
    assert.equal(env.reports.length, 1);
});

test("a database that cannot be opened is reported and the list still works", async (t) => {
    const env = await storeFixture(t);
    const blocker = path.join(env.root, "blocker");
    await writeFile(blocker, "a file where a folder is needed");
    const store = env.open(undefined, path.join(blocker, "session-index.db"));

    const { sessions } = await store.scan([fake("alpha", 1)], signal);

    assert.deepEqual(ids(sessions), ["id-alpha"]);
    assert.deepEqual(found(store, sessions, "alphabody"), ["id-alpha"]);
    assert.equal(env.reports.length, 1);
});

test("a database with another schema version is rebuilt silently", async (t) => {
    const env = await storeFixture(t);
    const file = fake("alpha", 1);
    const first = env.open();
    await first.scan([file], signal);
    first.close();
    const db = new DatabaseSync(env.database);
    db.exec("PRAGMA user_version = 999");
    db.close();

    const { sessions } = await env.open().scan([file], signal);

    assert.deepEqual(ids(sessions), ["id-alpha"]);
    assert.equal(file.reads, 2);
    assert.deepEqual(env.reports, []);
});

test("the database is owner-only and the old JSON index next to it is removed", async (t) => {
    const env = await storeFixture(t);
    const old = path.join(path.dirname(env.database), "session-index.json");
    await mkdir(path.dirname(env.database), { recursive: true });
    await writeFile(old, "{}");

    await env.open().scan([fake("alpha", 1)], signal);

    assert.equal((await stat(env.database)).mode & 0o777, 0o600);
    await assert.rejects(stat(old), { code: "ENOENT" });
});

test("two open stores on one database use what the other stored without reading it", async (t) => {
    const env = await storeFixture(t);
    const [alpha, bravo, charlie] = [fake("alpha", 3), fake("bravo", 2), fake("charlie", 1)];
    const first = env.open();
    const other = env.open();
    await first.scan([alpha], signal);
    await other.scan([alpha], signal);
    const read = bravo.read;
    bravo.read = async (readSignal) => {
        // The other process stores a file while this scan is under way.
        await other.scan([alpha, charlie], signal);
        return read(readSignal);
    };

    await first.scan([alpha, bravo, charlie], signal);
    bravo.read = read;
    const { sessions } = await other.scan([alpha, bravo, charlie], signal);

    assert.deepEqual(reads([alpha, bravo, charlie]), [1, 1, 1]);
    assert.deepEqual(found(other, sessions, "bravobody"), ["id-bravo"]);
    assert.deepEqual(env.reports, []);
});

test("the database file shrinks after most of its text is removed", async (t) => {
    const env = await storeFixture(t);
    // Random words, which deflate and the word index cannot shrink to nearly nothing.
    const files = Array.from({ length: 20 }, (_, n) =>
        fake(`session${n}`, n + 1, randomBytes(40_000).toString("hex").replace(/.{8}/g, "$& ")),
    );
    const store = env.open();
    await store.scan(files, signal);
    store.close();
    const full = (await stat(env.database)).size;

    const smaller = env.open(100_000);
    await smaller.scan(files, signal);
    smaller.close();

    const actual = (await stat(env.database)).size;
    assert.ok(actual < full / 2, `${actual} bytes left of ${full}`);
});

const CODEX_ID = "01a14931-31bb-7000-8000-cccccccccccc";
const CLAUDE_ID = "01a14931-31bb-7000-8000-dddddddddddd";
const AGY_ID = "01a14931-31bb-7000-8000-eeeeeeeeeeee";
/** A whole-millisecond time, so restoring it with utimes reproduces the stored version exactly. */
const PINNED = new Date("2026-02-10T00:00:00.000Z");

async function catalogFixture(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), "session-store-catalog-"));
    const { agentDir, codexHome, claudeHome, agyHome } = isolateExternalSessions(t, root);
    const catalogs: SessionCatalog[] = [];
    t.after(async () => {
        catalogs.forEach((catalog) => catalog.dispose());
        await rm(root, { recursive: true, force: true });
    });
    const customDir = path.join(root, "custom-sessions");
    await mkdir(customDir, { recursive: true });
    const errors: unknown[] = [];
    /** Each catalog stands for one Pi session start; all of them share the database. */
    const open = () => {
        const catalog = new SessionCatalog(customDir, (error) => errors.push(error));
        catalogs.push(catalog);
        return catalog;
    };
    const piFile = (id: string) => path.join(customDir, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
    const write = async (file: string, content: string) => {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, content);
        await utimes(file, PINNED, PINNED);
        return file;
    };
    const writePi = (id: string, text: string, header: object = {}) => {
        const file = new SessionFile(id, `/work/${id}`);
        file.message({ role: "user", content: text, timestamp: PINNED.getTime() });
        const [first, ...rest] = file.jsonl().split("\n");
        const patched = JSON.stringify({ ...JSON.parse(first!), ...header });
        return write(piFile(id), [patched, ...rest].join("\n"));
    };
    const writeCodex = (text: string) =>
        write(
            path.join(codexHome, "sessions", "2026", "02", "02", "rollout-main.jsonl"),
            jsonl([codexMeta(CODEX_ID), codexMessage("user", text)]),
        );
    const writeCodexTitle = (title: string) =>
        writeFile(
            path.join(codexHome, "session_index.jsonl"),
            jsonl([{ id: CODEX_ID, thread_name: title }]),
        );
    const writeClaude = (text: string) =>
        write(
            path.join(claudeHome, "projects", "--work--", `${CLAUDE_ID}.jsonl`),
            jsonl([claudeMessage(CLAUDE_ID, "u", null, "user", text)]),
        );
    const writeAgy = async (text: string, title: string, workspace: string) => {
        await writeAgyHome(agyHome, [
            {
                id: AGY_ID,
                title,
                workspaces: [`file://${workspace}`],
                steps: [agyUser(0, text), agyStep(1, "PLANNER_RESPONSE", "Agy answer")],
            },
        ]);
        const file = agyTranscriptPath(agyHome, AGY_ID);
        await utimes(file, PINNED, PINNED);
        return file;
    };
    /** Replaces text with same-length text in place: same inode and size, then the old mtime. */
    const rewriteSameVersion = async (file: string, from: string, to: string) => {
        assert.equal(from.length, to.length);
        const content = await readFile(file, "utf8");
        assert.ok(content.includes(from));
        await write(file, content.replace(from, to));
    };
    return {
        agentDir,
        customDir,
        errors,
        open,
        piFile,
        writePi,
        writeCodex,
        writeCodexTitle,
        writeClaude,
        writeAgy,
        rewriteSameVersion,
    };
}

const requests = (sessions: readonly LocalSession[]) =>
    sessions.map((session) => session.firstRequest).sort();

test("a later session start reuses unchanged files of every source and restores equal sessions", async (t) => {
    const env = await catalogFixture(t);
    const pi = await env.writePi("pi-session-0000001", "hello pi AAAA");
    await env.writePi("pi-badtime-000002", "hello undated", { timestamp: "not a date" });
    const codex = await env.writeCodex("hello codex AAAA");
    await env.writeCodexTitle("Codex title");
    const claude = await env.writeClaude("hello claude AAAA");
    const agy = await env.writeAgy("hello agy AAAA", "Agy title", "/work/agy-project");
    const fresh = await env.open().reload();
    await env.rewriteSameVersion(pi, "hello pi AAAA", "hello pi BBBB");
    await env.rewriteSameVersion(codex, "hello codex AAAA", "hello codex BBBB");
    await env.rewriteSameVersion(claude, "hello claude AAAA", "hello claude BBBB");
    await env.rewriteSameVersion(agy, "hello agy AAAA", "hello agy BBBB");

    const restored = await env.open().reload();

    // The files now read differently; the old texts can only come from the database.
    assert.deepEqual(comparable(restored), comparable(fresh));
    assert.deepEqual(requests(restored), [
        "hello agy AAAA",
        "hello claude AAAA",
        "hello codex AAAA",
        "hello pi AAAA",
        "hello undated",
    ]);
    assert.deepEqual(env.errors, []);
});

test("an Antigravity title and project changed between session starts apply to the stored transcript", async (t) => {
    const env = await catalogFixture(t);
    const file = await env.writeAgy("agy AAAA", "Old title", "/work/old");
    await env.open().reload();
    await env.writeAgy("agy AAAA", "New title", "/work/new");
    // The transcript keeps its version, so only the database can supply its text.
    await env.rewriteSameVersion(file, "agy AAAA", "agy BBBB");

    const [actual] = await env.open().reload();

    assert.deepEqual(
        [actual!.name, actual!.cwd, actual!.firstRequest],
        ["New title", "/work/new", "agy AAAA"],
    );
    assert.deepEqual(env.errors, []);
});

test("a Codex title renamed between session starts is picked up and searchable", async (t) => {
    const env = await catalogFixture(t);
    await env.writeCodex("codex text");
    await env.writeCodexTitle("Heron");
    await env.open().reload();
    await env.writeCodexTitle("Walrus");
    const catalog = env.open();

    const [actual] = await catalog.reload();

    assert.equal(actual!.name, "Walrus");
    assert.deepEqual(ids(catalog.search("walrus", undefined)), [CODEX_ID]);
    assert.deepEqual(catalog.search("heron", undefined), []);
});

test("Pi sessions match SessionManager.listAll for malformed, headerless, renamed and empty files", async (t) => {
    const env = await catalogFixture(t);
    const session = (id: string, build: (file: SessionFile) => void = () => {}) => {
        const file = new SessionFile(id, `/work/${id}`);
        build(file);
        return file.jsonl();
    };
    const write = (id: string, content: string) => writeFile(env.piFile(id), content);
    const at = (dayOfMonth: number) => Date.UTC(2026, 1, dayOfMonth);
    // The last line was cut off while Pi appended to the file.
    await write(
        "truncated-0000001",
        session("truncated-0000001", (file) =>
            file.message({ role: "user", content: "kept", timestamp: at(2) }),
        ) + '{"type":"message","message":{"role":"assi',
    );
    // The first entry is a message, not the session header.
    await write(
        "headerless-000002",
        jsonl([{ type: "message", message: { role: "user", content: "x", timestamp: at(3) } }]) +
            session("headerless-000002"),
    );
    // A later empty name clears the earlier one; surrounding blanks are trimmed.
    await write(
        "cleared-000000003",
        session("cleared-000000003", (file) => {
            file.message({ role: "user", content: "cleared", timestamp: at(4) });
            file.add({ type: "session_info", name: "Was named" });
            file.add({ type: "session_info", name: "   " });
        }),
    );
    await write(
        "trimmed-000000004",
        session("trimmed-000000004", (file) => {
            file.message({ role: "user", content: "trimmed", timestamp: at(5) });
            file.add({ type: "session_info", name: "  Padded  " });
        }),
    );
    // Only a thinking block and a tool result: no text message.
    await write(
        "no-text-000000005",
        session("no-text-000000005", (file) => {
            file.assistant([{ type: "thinking", thinking: "x" }]);
            file.toolResult("read", "body");
        }),
    );
    // No message with activity: modified falls back to the header timestamp.
    await write("header-only-000006", session("header-only-000006"));
    const shared = (
        entry: Pick<
            LocalSession,
            "path" | "id" | "cwd" | "created" | "modified" | "messageCount"
        > & { name?: string | undefined },
    ) => ({
        path: entry.path,
        id: entry.id,
        cwd: entry.cwd,
        name: entry.name,
        created: entry.created,
        modified: entry.modified,
        messageCount: entry.messageCount,
    });
    const expected = (await SessionManager.listAll(env.customDir)).map(shared);

    const actual = (await env.open().reload()).map(shared);

    assert.equal(expected.length, 5, "every fixture but the headerless one is a session");
    assert.deepEqual(actual, expected);
    assert.deepEqual(env.errors, []);
});

test("a catalog disposed while it reads a file stores nothing and reports nothing", async (t) => {
    const env = await catalogFixture(t);
    const file = await env.writePi("pi-session-0000001", "hello AAAA");
    let started!: () => void;
    let release!: () => void;
    const reading = new Promise<void>((resolve) => (started = resolve));
    const gate = new Promise<void>((resolve) => (release = resolve));
    const list = PiSessions.prototype.list;
    const mocked = t.mock.method(
        PiSessions.prototype,
        "list",
        async function (this: PiSessions, listSignal: AbortSignal) {
            return (await list.call(this, listSignal)).map((found) => ({
                ...found,
                read: async (readSignal: AbortSignal) => {
                    const result = await found.read(readSignal);
                    started();
                    await gate;
                    return result;
                },
            }));
        },
    );
    const catalog = env.open();
    const pending = catalog.reload();
    await reading;

    catalog.dispose();
    release();

    await assert.rejects(pending, { name: "AbortError" });
    mocked.mock.restore();
    await env.rewriteSameVersion(file, "hello AAAA", "hello BBBB");
    assert.deepEqual(requests(await env.open().reload()), ["hello BBBB"]);
    assert.deepEqual(env.errors, []);
});

test("a catalog disposed before its scan does not create the database", async (t) => {
    const env = await catalogFixture(t);
    await env.writePi("pi-session-0000001", "hello");
    const catalog = env.open();

    const pending = catalog.reload();
    catalog.dispose();

    await assert.rejects(pending, { name: "AbortError" });
    await assert.rejects(stat(sessionStoreFile(env.agentDir)), { code: "ENOENT" });
    assert.deepEqual(env.errors, []);
});

test("search and excerpt after dispose do not throw or report", async (t) => {
    const env = await catalogFixture(t);
    await env.writePi("pi-session-0000001", "hello");
    const catalog = env.open();
    const [session] = await catalog.reload();

    catalog.dispose();

    assert.doesNotThrow(() => catalog.search("hello", undefined));
    assert.doesNotThrow(() => catalog.excerpt(session!, "hello"));
    assert.deepEqual(env.errors, []);
});
