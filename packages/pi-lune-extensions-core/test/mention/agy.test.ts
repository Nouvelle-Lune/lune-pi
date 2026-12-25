import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import { parseExternalSession } from "../../src/mention/external.ts";
import { parseAgySession } from "../../src/mention/agy.ts";
import { SessionCatalog } from "../../src/mention/catalog.ts";
import {
    agyStep,
    agyTranscriptPath,
    agyUser,
    jsonl,
    writeAgyHome,
} from "../harness/external-session-fixtures.ts";
import { isolateExternalSessions } from "../harness/session-fixtures.ts";

const ID = "01a14931-31bb-7000-8000-eeeeeeeeeeee";
const ID_2 = "01a14931-31bb-7000-8000-ffffffffffff";
const PATH = "/agy/transcript_full.jsonl";

const parse = (steps: Record<string, unknown>[]) => parseAgySession(jsonl(steps), PATH, ID);

test("Antigravity keeps user requests and assistant text and skips every other step type", () => {
    const parsed = parse([
        agyUser(0, "Question", true),
        agyStep(1, "PLANNER_RESPONSE", "Answer"),
        agyStep(2, "PLANNER_RESPONSE"),
        agyStep(3, "GENERIC", "TOOL-OUTPUT"),
        agyStep(4, "SYSTEM_MESSAGE", "SYSTEM-REMINDER"),
        agyStep(5, "ERROR_MESSAGE", "API-ERROR"),
    ])!;

    assert.deepEqual(parsed.messages, [
        { role: "user", text: "Question" },
        { role: "assistant", text: "Answer" },
    ]);
    assert.equal(parsed.session.source, "agy");
    assert.equal(parsed.session.id, ID);
    assert.equal(parsed.session.path, PATH);
    assert.equal(parsed.session.firstRequest, "Question");
    assert.equal(parsed.session.messageCount, 2);
    assert.doesNotMatch(parsed.text, /TOOL-OUTPUT|SYSTEM-REMINDER|API-ERROR/);
});

test("Antigravity unwraps a multi-line request, strips trailing blocks and keeps unwrapped text as is", () => {
    const parsed = parse([
        agyUser(0, "Line one\nLine two"),
        agyStep(1, "USER_INPUT", "Plain text from an older CLI"),
    ])!;

    assert.deepEqual(parsed.messages, [
        { role: "user", text: "Line one\nLine two" },
        { role: "user", text: "Plain text from an older CLI" },
    ]);
});

test("Antigravity rewind drops the steps the new branch replaced", () => {
    const parsed = parse([
        agyUser(0, "First"),
        agyStep(1, "PLANNER_RESPONSE", "Kept answer"),
        agyUser(2, "Discarded request"),
        agyStep(3, "PLANNER_RESPONSE", "Discarded answer"),
        agyUser(2, "Replacement request"),
        agyStep(3, "PLANNER_RESPONSE", "Replacement answer"),
    ])!;

    assert.deepEqual(
        parsed.messages.map((message) => message.text),
        ["First", "Kept answer", "Replacement request", "Replacement answer"],
    );
    assert.doesNotMatch(parsed.text, /Discarded/);
    assert.equal(parsed.leafId, "3");
});

test("Antigravity rewind to an index before an earlier kept step removes every later step", () => {
    const parsed = parse([
        agyUser(0, "First"),
        agyStep(1, "PLANNER_RESPONSE", "Answer"),
        agyUser(2, "Second"),
        agyUser(1, "Branch from one"),
    ])!;

    assert.deepEqual(
        parsed.messages.map((message) => message.text),
        ["First", "Branch from one"],
    );
});

test("Antigravity compaction copies the last summary and later messages while the whole conversation stays searchable", () => {
    const parsed = parse([
        agyUser(0, "Ancient request"),
        agyStep(1, "PLANNER_RESPONSE", "Ancient answer"),
        agyStep(2, "CHECKPOINT", "First summary"),
        agyUser(3, "Middle request"),
        agyStep(4, "CHECKPOINT", "Second summary"),
        agyUser(5, "Latest request"),
        agyStep(6, "PLANNER_RESPONSE", "Latest answer"),
    ])!;

    assert.deepEqual(parsed.messages, [
        { role: "summary", text: "Second summary" },
        { role: "user", text: "Latest request" },
        { role: "assistant", text: "Latest answer" },
    ]);
    assert.equal(parsed.session.messageCount, 5);
    assert.equal(parsed.session.firstRequest, "Ancient request");
    assert.equal(parsed.session.lastRequest, "Latest request");
    assert.equal(
        parsed.text,
        "Ancient request\nAncient answer\nMiddle request\nLatest request\nLatest answer",
    );
});

test("Antigravity counts a summary as text only when the transcript starts with it", () => {
    const parsed = parse([agyStep(0, "CHECKPOINT", "Carried summary"), agyUser(1, "Continue")])!;

    assert.equal(parsed.text, "Carried summary\nContinue");
    assert.equal(parsed.session.messageCount, 1);
    assert.equal(parsed.session.firstRequest, "Continue");
});

test("Antigravity rewinding past a checkpoint discards the checkpoint", () => {
    const parsed = parse([
        agyUser(0, "Request"),
        agyStep(1, "PLANNER_RESPONSE", "Answer"),
        agyStep(2, "CHECKPOINT", "Discarded summary"),
        agyStep(2, "PLANNER_RESPONSE", "Other answer"),
    ])!;

    assert.deepEqual(
        parsed.messages.map((message) => message.role),
        ["user", "assistant", "assistant"],
    );
});

test("Antigravity dates are the earliest and latest step times and the leaf is the last line's index", () => {
    const parsed = parse([
        agyStep(0, "USER_INPUT", "A", "2026-02-04T00:10:00.000Z"),
        agyStep(1, "PLANNER_RESPONSE", "B", "2026-02-04T00:05:00.000Z"),
        agyStep(2, "GENERIC", "C", "2026-02-04T00:30:00.000Z"),
        agyStep(3, "PLANNER_RESPONSE", undefined, "2026-02-04T00:20:00.000Z"),
    ])!;

    assert.equal(parsed.session.created.toISOString(), "2026-02-04T00:05:00.000Z");
    assert.equal(parsed.session.modified.toISOString(), "2026-02-04T00:30:00.000Z");
    assert.equal(parsed.leafId, "3");
    assert.equal(parsed.session.cwd, "");
    assert.equal(parsed.session.name, undefined);
});

test("Antigravity returns nothing for an empty transcript and rejects invalid steps and ids", () => {
    assert.equal(parseAgySession("", PATH, ID), undefined);
    assert.throws(() => parse([{ ...agyUser(0, "Q"), step_index: "0" }]), /step_index/);
    assert.throws(() => parse([{ ...agyUser(0, "Q"), step_index: -1 }]), /step_index/);
    assert.throws(() => parse([{ ...agyUser(0, "Q"), created_at: "yesterday" }]));
    assert.throws(() => parse([{ ...agyUser(0, "Q"), created_at: undefined }]));
    assert.throws(() => parseAgySession(jsonl([agyUser(0, "Q")]) + "broken\n", PATH, ID), /JSONL/);
    assert.throws(
        () => parseAgySession(jsonl([agyUser(0, "Q")]), PATH, "../x"),
        /Invalid session id/,
    );
});

test("parseExternalSession reaches Antigravity, returns undefined for a bad file and needs the id", () => {
    const content = jsonl([agyUser(0, "Question")]);

    assert.equal(parseExternalSession("agy", content, PATH, ID)?.session.firstRequest, "Question");
    assert.equal(parseExternalSession("agy", "broken\n", PATH, ID), undefined);
    assert.throws(() => parseExternalSession("agy", content, PATH), /needs its conversation id/);
});

async function catalogFixture(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), "mention-agy-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const { agyHome, agyIdeHome } = isolateExternalSessions(t, root);
    const piDir = path.join(root, "pi-sessions");
    await mkdir(piDir);
    const errors: Error[] = [];
    const catalog = new SessionCatalog(piDir, (error) => errors.push(error as Error));
    t.after(() => catalog.dispose());
    return {
        root,
        agyHome,
        agyIdeHome,
        errors,
        catalog,
        database: path.join(agyHome, "conversation_summaries.db"),
    };
}

const steps = (request: string) => [agyUser(0, request), agyStep(1, "PLANNER_RESPONSE", "Answer")];

test("the catalog lists main Antigravity conversations with their title and first local workspace", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [
        {
            id: ID,
            title: "Named conversation",
            workspaces: ["vscode-remote://host/srv/app", "file:///Users/x/my%20project"],
            steps: steps("Question"),
        },
        { id: ID_2, title: "", workspaces: [], steps: steps("Unnamed question") },
        {
            id: "sub-conversation-0001",
            parent: ID,
            depth: 1,
            workspaces: ["file:///Users/x/project"],
            steps: steps("Subagent work"),
        },
        { id: "null-depth-conversation", depth: null, steps: steps("Null depth") },
    ]);

    const sessions = await env.catalog.reload();

    const byId = new Map(sessions.map((session) => [session.id, session]));
    assert.deepEqual([...byId.keys()].sort(), [ID, ID_2, "null-depth-conversation"].sort());
    assert.equal(byId.get(ID)!.source, "agy");
    assert.equal(byId.get(ID)!.name, "Named conversation");
    assert.equal(byId.get(ID)!.cwd, "/Users/x/my project");
    assert.equal(byId.get(ID)!.path, agyTranscriptPath(env.agyHome, ID));
    assert.equal(byId.get(ID_2)!.name, undefined);
    assert.equal(byId.get(ID_2)!.firstRequest, "Unnamed question");
    assert.equal(byId.get(ID_2)!.cwd, "");
    assert.deepEqual(env.errors, []);
});

test("without the conversation database there are no Antigravity sessions and no error", async (t) => {
    const env = await catalogFixture(t);
    await mkdir(env.agyHome, { recursive: true });

    assert.deepEqual(await env.catalog.reload(), []);
    assert.deepEqual(env.errors, []);
});

test("a conversation without a transcript file is skipped silently", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [
        { id: ID, title: "No steps yet" },
        { id: ID_2, steps: steps("Has steps") },
    ]);

    const sessions = await env.catalog.reload();

    assert.deepEqual(
        sessions.map((session) => session.id),
        [ID_2],
    );
    assert.deepEqual(env.errors, []);
});

test("a bad conversation row is reported with the database path and the other rows are still listed", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [
        { id: ID, steps: steps("Good") },
        { id: "../x", steps: [] },
        { id: "bad-workspaces-0001", workspaces: '{"not":"an array"}' },
        { id: "bad-depth-0000001", depth: "deep" },
    ]);

    const sessions = await env.catalog.reload();

    assert.deepEqual(
        sessions.map((session) => session.id),
        [ID],
    );
    // The catalog reports one aggregate per reload.
    assert.equal(env.errors.length, 1);
    const messages = (env.errors[0] as AggregateError).errors.map((error) => error.message).sort();
    assert.equal(messages.length, 3);
    assert.ok(
        messages.every((message) =>
            message.startsWith(`Antigravity: ${env.database}: conversation `),
        ),
        messages.join("\n"),
    );
    assert.ok(messages.some((message) => message.includes("conversation ../x: ")));
    assert.ok(messages.some((message) => message.includes("conversation bad-workspaces-0001: ")));
    assert.ok(messages.some((message) => message.includes("conversation bad-depth-0000001: ")));
});

test("a title or workspace change in the database shows on the next reload without a transcript change", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [
        { id: ID, title: "Old title", workspaces: ["file:///work/old"], steps: steps("Question") },
    ]);
    const first = (await env.catalog.reload())[0]!;
    assert.equal(first.name, "Old title");
    assert.equal(first.cwd, "/work/old");

    await writeAgyHome(env.agyHome, [
        { id: ID, title: "New title", workspaces: ["file:///work/new"] },
    ]);
    const second = (await env.catalog.reload())[0]!;

    assert.equal(second.name, "New title");
    assert.equal(second.cwd, "/work/new");
    assert.equal(second.firstRequest, "Question");
    assert.deepEqual(env.errors, []);
});

test("an unchanged conversation list keeps the same session objects across reloads", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [{ id: ID, title: "Title", steps: steps("Question") }]);
    const first = (await env.catalog.reload())[0]!;

    const second = (await env.catalog.reload())[0]!;

    assert.strictEqual(second, first);
});

// Another thread must hold the lock: the read blocks this one.
async function lockList(t: TestContext, database: string, ms: number): Promise<void> {
    const holder = new Worker(
        `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(workerData.database);
db.exec("BEGIN EXCLUSIVE");
parentPort.postMessage("locked");
setTimeout(() => db.close(), workerData.ms);
`,
        { eval: true, workerData: { database, ms } },
    );
    const exited = new Promise((resolve) => holder.once("exit", resolve));
    t.after(() => exited);
    await once(holder, "message");
}

test("a conversation list that is locked for a moment is still read without an error", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [{ id: ID, steps: steps("Question") }]);
    await lockList(t, env.database, 300);

    const sessions = await env.catalog.reload();

    assert.deepEqual(
        sessions.map((session) => session.id),
        [ID],
    );
    assert.deepEqual(env.errors, []);
});

test("removing the conversation database removes the Antigravity sessions on the next reload", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [{ id: ID, steps: steps("Question") }]);
    assert.equal((await env.catalog.reload()).length, 1);

    await rm(env.database);

    assert.deepEqual(await env.catalog.reload(), []);
    assert.deepEqual(env.errors, []);
});

test("an unreadable transcript is silently excluded and read again after it is repaired", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [{ id: ID, steps: steps("Question") }]);
    const transcript = agyTranscriptPath(env.agyHome, ID);
    await writeFile(transcript, "broken\n");
    assert.deepEqual(await env.catalog.reload(), []);

    await writeFile(transcript, jsonl(steps("Repaired")));

    assert.equal((await env.catalog.reload())[0]!.firstRequest, "Repaired");
    assert.deepEqual(env.errors, []);
});

test("a conversation in both lists with its transcript only in the CLI folder is listed once from the CLI", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [{ id: ID, title: "Shared", steps: steps("Question") }]);
    // The IDE's list repeats the CLI conversation but holds no transcript for it.
    await writeAgyHome(env.agyIdeHome, [{ id: ID, title: "Shared" }]);

    const sessions = await env.catalog.reload();

    assert.deepEqual(
        sessions.map((session) => ({ id: session.id, path: session.path })),
        [{ id: ID, path: agyTranscriptPath(env.agyHome, ID) }],
    );
    assert.deepEqual(env.errors, []);
});

test("a conversation only in the IDE list is read from the IDE folder", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [{ id: ID, steps: steps("CLI question") }]);
    await writeAgyHome(env.agyIdeHome, [
        { id: ID },
        {
            id: ID_2,
            title: "IDE conversation",
            workspaces: ["file:///Users/x/ide-project"],
            steps: steps("IDE question"),
        },
    ]);

    const sessions = await env.catalog.reload();

    const ide = sessions.find((session) => session.id === ID_2)!;
    assert.equal(sessions.length, 2);
    assert.equal(ide.source, "agy");
    assert.equal(ide.name, "IDE conversation");
    assert.equal(ide.cwd, "/Users/x/ide-project");
    assert.equal(ide.path, agyTranscriptPath(env.agyIdeHome, ID_2));
    assert.deepEqual(env.errors, []);
});

test("the IDE folder alone lists its conversations when the CLI folder is absent", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyIdeHome, [{ id: ID_2, steps: steps("IDE question") }]);

    const sessions = await env.catalog.reload();

    assert.deepEqual(
        sessions.map((session) => session.id),
        [ID_2],
    );
    assert.deepEqual(env.errors, []);
});

test("an unreadable list in one folder is reported once and the other folder is still listed", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [{ id: ID, steps: steps("CLI question") }]);
    await mkdir(env.agyIdeHome, { recursive: true });
    const ideDatabase = path.join(env.agyIdeHome, "conversation_summaries.db");
    await writeFile(ideDatabase, "not a sqlite database, just garbage bytes".repeat(20));

    const sessions = await env.catalog.reload();

    assert.deepEqual(
        sessions.map((session) => session.id),
        [ID],
    );
    assert.equal(env.errors.length, 1);
    const reported = env.errors[0] as AggregateError;
    const messages = reported.errors
        ? reported.errors.map((error) => error.message)
        : [reported.message];
    assert.equal(messages.length, 1);
    assert.match(messages[0]!, /Antigravity/);
    assert.ok(messages[0]!.includes(env.agyIdeHome), messages[0]);
    assert.ok(!messages[0]!.includes(env.database), messages[0]);
});

test("a title change in one folder shows on the next reload and the other folder stays correct", async (t) => {
    const env = await catalogFixture(t);
    await writeAgyHome(env.agyHome, [{ id: ID, title: "CLI title", steps: steps("CLI question") }]);
    await writeAgyHome(env.agyIdeHome, [
        { id: ID },
        { id: ID_2, title: "IDE old", steps: steps("IDE question") },
    ]);
    const first = await env.catalog.reload();
    assert.equal(first.find((session) => session.id === ID_2)!.name, "IDE old");

    await writeAgyHome(env.agyIdeHome, [{ id: ID }, { id: ID_2, title: "IDE new" }]);
    const second = await env.catalog.reload();

    const byId = new Map(second.map((session) => [session.id, session]));
    assert.equal(byId.get(ID_2)!.name, "IDE new");
    assert.equal(byId.get(ID)!.name, "CLI title");
    assert.equal(byId.get(ID)!.path, agyTranscriptPath(env.agyHome, ID));
    assert.deepEqual(env.errors, []);
});
