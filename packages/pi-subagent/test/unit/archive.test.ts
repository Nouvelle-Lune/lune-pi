import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { fauxToolCall, validateToolArguments, type Tool } from "@earendil-works/pi-ai";

import { SUBAGENT_TOOL_NAMES, createSubagentTools } from "../../src/tools/subagent-tools.ts";
import { ARCHIVE_ENTRY_TYPE } from "../../src/run/types.ts";
import {
    assistantMessage,
    parentSession,
    tempAgentDir,
    turn,
    userMessage,
    type RunFileSpec,
} from "./support.ts";

const done = (summary: string) => turn({ report: { status: "done", summary } });

/** Runs `aaaa0001`... titled by `titles`, all settled with a done report, in one parent session. */
function fixture(t: TestContext, titles: string[] = ["Alpha", "Beta", "Gamma"]) {
    const session = parentSession(t, tempAgentDir(t));
    const ids = titles.map((_, index) => `aaaa000${index + 1}`);

    titles.forEach((title, index) => {
        const spec: RunFileSpec = {
            snapshot: { title },
            messages: [userMessage("Task."), assistantMessage("Answer.")],
            turns: [done(`Finished ${title}.`)],
        };

        session.spawn(ids[index]!, spec);
    });

    const manager = session.manager();
    const tools = createSubagentTools({
        manager,
        definitions: [],
        models: [],
        autoOnly: false,
        catalog: { tools: [], errors: [] },
    });
    const call = async (name: string, params: Record<string, unknown>) => {
        const tool = tools.find((candidate) => candidate.name === name)!;
        // Pi validates a call against the schema before it reaches the tool.
        const args = validateToolArguments(
            tool as unknown as Tool,
            fauxToolCall(name, params as Parameters<typeof fauxToolCall>[1]),
        );
        const result = await tool.execute(
            "call-1",
            args as never,
            undefined,
            undefined,
            undefined as never,
        );

        return result.content.map((part) => ("text" in part ? part.text : "")).join("");
    };
    const archiveEntries = () =>
        session.pi.entries.filter((entry) => entry.customType === ARCHIVE_ENTRY_TYPE);

    return { session, manager, tools, call, ids, archiveEntries };
}

test("the archive tool is declared and asks for at least one run ID", async (t) => {
    const { tools, call } = fixture(t);
    const names = tools.map((tool) => tool.name);

    assert.equal(names.includes("subagent_archive"), true);
    assert.deepEqual(names, [...SUBAGENT_TOOL_NAMES]);
    await assert.rejects(call("subagent_archive", { runIds: [] }));
});

test("archiving settled runs says so per run and writes one entry by the main agent", async (t) => {
    const { call, ids, archiveEntries, manager } = fixture(t);

    const actual = await call("subagent_archive", { runIds: [ids[0], ids[1]] });
    const expected = `Archived ${ids[0]} "Alpha".\nArchived ${ids[1]} "Beta".`;

    assert.equal(actual, expected);
    assert.deepEqual(
        archiveEntries().map((entry) => entry.data),
        [{ runIds: [ids[0], ids[1]], archived: true, by: "main-agent" }],
    );
    assert.deepEqual(
        [...manager.runsByBranch().archive],
        [
            [ids[0], "main-agent"],
            [ids[1], "main-agent"],
        ],
    );
});

test("repeated run IDs are told once, in the order of their first appearance", async (t) => {
    const { call, ids, archiveEntries } = fixture(t);

    const actual = await call("subagent_archive", { runIds: [ids[1], ids[0], ids[1]] });
    const expected = `Archived ${ids[1]} "Beta".\nArchived ${ids[0]} "Alpha".`;

    assert.equal(actual, expected);
    assert.deepEqual(
        archiveEntries().map((entry) => (entry.data as { runIds: string[] }).runIds),
        [[ids[1], ids[0]]],
    );
});

test("a running run is refused while the settled ones in the same call are archived", async (t) => {
    const { call, ids, manager, archiveEntries } = fixture(t);

    manager.branchRun(ids[1]!).state = "running";

    const actual = await call("subagent_archive", { runIds: [ids[0], ids[1], "nope0000"] });
    const lines = actual.split("\n");

    assert.equal(lines[0], `Archived ${ids[0]} "Alpha".`);
    assert.equal(lines[1], `Not archived: ${ids[1]} "Beta" is running.`);
    assert.match(lines[2]!, /^Not archived: No subagent run "nope0000" on the current branch\./);
    assert.deepEqual(
        archiveEntries().map((entry) => (entry.data as { runIds: string[] }).runIds),
        [[ids[0]]],
    );
});

test("when every run is refused the call throws the same lines and writes nothing", async (t) => {
    const { call, ids, manager, archiveEntries } = fixture(t);

    manager.branchRun(ids[0]!).state = "running";

    await assert.rejects(
        call("subagent_archive", { runIds: [ids[0], "nope0000"] }),
        (error: Error) => {
            const lines = error.message.split("\n");

            return (
                lines.length === 2 &&
                lines[0] === `Not archived: ${ids[0]} "Alpha" is running.` &&
                /^Not archived: No subagent run "nope0000"/.test(lines[1]!)
            );
        },
    );
    assert.deepEqual(archiveEntries(), []);
});

test("archiving only archived runs succeeds, says so, and writes no entry", async (t) => {
    const { call, ids, archiveEntries } = fixture(t);

    await call("subagent_archive", { runIds: [ids[0]] });

    const actual = await call("subagent_archive", { runIds: [ids[0]] });

    assert.equal(actual, `Already archived: ${ids[0]} "Alpha".`);
    assert.equal(archiveEntries().length, 1);
});

test("the status list leaves archived runs out and names them in a note", async (t) => {
    const { call, ids } = fixture(t);

    await call("subagent_archive", { runIds: [ids[0], ids[2]] });

    const actual = await call("subagent_status", {});

    assert.match(actual, new RegExp(`Run ${ids[1]}:`));
    assert.doesNotMatch(actual, new RegExp(`Run ${ids[0]}:`));
    assert.doesNotMatch(actual, new RegExp(`Run ${ids[2]}:`));
    assert.match(actual, new RegExp(`Archived, not listed: ${ids[0]}, ${ids[2]}\\.`));
});

test("the status list of a branch with only archived runs names them and points to runId", async (t) => {
    const { call, ids } = fixture(t, ["Alpha", "Beta"]);

    await call("subagent_archive", { runIds: ids });

    const actual = await call("subagent_status", {});

    assert.doesNotMatch(actual, /Run aaaa/);
    assert.match(
        actual,
        new RegExp(
            `Every run on the current branch is archived: ${ids[0]}, ${ids[1]}\\. ` +
                "Pass a runId to read one\\.",
        ),
    );
});

test("status with a runId reads an archived run and says who archived it", async (t) => {
    const { call, ids, manager } = fixture(t);

    await call("subagent_archive", { runIds: [ids[0]] });
    manager.archive([manager.branchRun(ids[1]!)], "user");

    const byAgent = await call("subagent_status", { runId: ids[0] });
    const byUser = await call("subagent_status", { runId: ids[1] });
    const unarchived = await call("subagent_status", { runId: ids[2] });

    assert.match(byAgent, /Finished Alpha\./);
    assert.match(byAgent, /^Archived by you\.$/m);
    assert.match(byUser, /Finished Beta\./);
    assert.match(byUser, /^Archived by the user\.$/m);
    assert.doesNotMatch(unarchived, /Archived by/);
});

test("the last entry that names a run decides, and a restore leaves no actor", (t) => {
    const { manager, ids } = fixture(t);
    const [first, second] = [manager.branchRun(ids[0]!), manager.branchRun(ids[1]!)];

    manager.archive([first, second], "user");
    manager.unarchive([first], "main-agent");
    manager.archive([first], "main-agent");
    manager.unarchive([second], "user");

    const actual = manager.runsByBranch();

    assert.deepEqual([...actual.archive], [[ids[0], "main-agent"]]);
    assert.deepEqual(
        actual.archived.map((run) => run.id),
        [ids[0]],
    );
    assert.equal(manager.archivedBy(first), "main-agent");
    assert.equal(manager.archivedBy(second), undefined);
});

test("archive and unarchive write one entry per call, none for an empty list, and emit state", (t) => {
    const { manager, ids, archiveEntries } = fixture(t);
    const changes: string[] = [];

    manager.subscribe((change) => changes.push(change));

    manager.archive([], "user");
    manager.unarchive([], "user");

    assert.deepEqual(archiveEntries(), []);
    assert.deepEqual(changes, []);

    manager.archive([manager.branchRun(ids[0]!), manager.branchRun(ids[1]!)], "user");
    manager.unarchive([manager.branchRun(ids[0]!)], "main-agent");

    assert.deepEqual(
        archiveEntries().map((entry) => entry.data),
        [
            { runIds: [ids[0], ids[1]], archived: true, by: "user" },
            { runIds: [ids[0]], archived: false, by: "main-agent" },
        ],
    );
    assert.deepEqual(changes, ["state", "state"]);
});

test("runsByBranch lists archived runs in start order from both lists, without hiding them", (t) => {
    const { manager, ids } = fixture(t);

    manager.archive([manager.branchRun(ids[2]!), manager.branchRun(ids[0]!)], "user");

    const actual = manager.runsByBranch();

    assert.deepEqual(
        actual.here.map((run) => run.id),
        ids,
    );
    assert.deepEqual(
        actual.archived.map((run) => run.id),
        [ids[0], ids[2]],
    );
});

test("an archive entry on another branch does not archive the run on this one", (t) => {
    const { session, manager, ids } = fixture(t, ["Alpha"]);
    const base = session.sessionManager.getLeafId()!;

    manager.archive([manager.branchRun(ids[0]!)], "user");
    assert.equal(manager.archivedBy(manager.branchRun(ids[0]!)), "user");

    // Back before the entry: the run was started on this path, the archive entry was not.
    session.sessionManager.branch(base);

    const actual = manager.runsByBranch();

    assert.equal(actual.archive.size, 0);
    assert.deepEqual(
        actual.here.map((run) => run.id),
        [ids[0]],
    );
    assert.equal(manager.archivedBy(manager.branchRun(ids[0]!)), undefined);
});

test("a run archived on one branch stays archived on a later branch that holds the entry", (t) => {
    const { session, manager, ids } = fixture(t, ["Alpha"]);

    manager.archive([manager.branchRun(ids[0]!)], "user");

    const entry = session.sessionManager.getLeafId()!;

    session.sessionManager.appendMessage({ role: "user", content: "later", timestamp: 1 });
    session.sessionManager.branch(entry);

    assert.equal(manager.archivedBy(manager.branchRun(ids[0]!)), "user");
});

test("malformed archive entries are ignored and valid ones around them still apply", (t) => {
    const { session, manager, ids } = fixture(t);
    const append = (data: unknown) =>
        session.sessionManager.appendCustomEntry(ARCHIVE_ENTRY_TYPE, data);

    append({ runIds: [ids[0]], archived: true, by: "user" });
    append(undefined);
    append("text");
    append({ runIds: ids[1], archived: true, by: "user" });
    append({ runIds: [ids[1], 7], archived: true, by: "user" });
    append({ runIds: [ids[1]], archived: "yes", by: "user" });
    append({ runIds: [ids[1]], archived: true, by: "somebody" });
    // A malformed restore must not restore the run that the first entry archived.
    append({ runIds: [ids[0]], archived: false, by: "robot" });
    append({ runIds: [ids[2]], archived: true, by: "main-agent" });

    const actual = [...manager.runsByBranch().archive];

    assert.deepEqual(actual, [
        [ids[0], "user"],
        [ids[2], "main-agent"],
    ]);
});

test("an archive entry that names an unknown run archives nothing else", (t) => {
    const { session, manager, ids } = fixture(t, ["Alpha"]);

    session.sessionManager.appendCustomEntry(ARCHIVE_ENTRY_TYPE, {
        runIds: ["ghost000"],
        archived: true,
        by: "user",
    });

    assert.equal(manager.archivedBy(manager.branchRun(ids[0]!)), undefined);
    assert.deepEqual(manager.runsByBranch().archived, []);
});
