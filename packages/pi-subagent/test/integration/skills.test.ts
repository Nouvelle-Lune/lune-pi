import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { SUBAGENT_GUIDE } from "../../src/run/guide.ts";
import type { Run } from "../../src/run/run.ts";
import { RUN_ENTRY_TYPE } from "../../src/run/types.ts";
import {
    createFixture,
    definition,
    liveSessionOf,
    reportResponse,
    waitForTurns,
    type Fixture,
} from "../harness/fixture.ts";
import { createRepo, git } from "../harness/git.ts";

function writeSkill(fx: Fixture, name: string, text: string): string {
    const dir = join(fx.agentDir, "skills", name);
    const file = join(dir, "SKILL.md");

    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `---\nname: ${name}\ndescription: ONLY-IN-FRONTMATTER\n---\n\n${text}\n`);

    return file;
}

const DEFINITIONS = [
    definition({ name: "skilled", body: "DEFINITION-BODY", skills: ["first", "second"] }),
    definition({ name: "broken", skills: ["first", "absent"], isolation: "worktree" }),
];

async function setup(t: TestContext) {
    const fx = await createFixture(t);
    const file = writeSkill(fx, "first", "FIRST-SKILL-TEXT");

    writeSkill(fx, "second", "SECOND-SKILL-TEXT");

    return { fx, file, manager: fx.createManager(DEFINITIONS) };
}

const systemPrompt = (run: Run) => liveSessionOf(run).session.systemPrompt;

test("a definition's skills are in the system prompt, between its body and the guide", async (t) => {
    const { fx, file, manager } = await setup(t);

    fx.faux.setResponses([reportResponse("done", "ok")]);

    const run = await manager.start({ task: "work", agent: "skilled" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    const prompt = systemPrompt(run);
    const positions = [
        "DEFINITION-BODY",
        "FIRST-SKILL-TEXT",
        "SECOND-SKILL-TEXT",
        SUBAGENT_GUIDE,
    ].map((part) => prompt.indexOf(part));

    assert.ok(!positions.includes(-1), `missing part: ${positions.join()}`);
    assert.deepEqual(
        positions,
        positions.toSorted((a, b) => a - b),
    );
    // The skill's frontmatter is left out; Pi's own skill list holds the description once.
    const loaded = prompt.slice(positions[1]!, positions[3]!);

    assert.ok(!loaded.includes("ONLY-IN-FRONTMATTER"));
    assert.deepEqual(
        run.snapshot?.skills?.map(({ name, text }) => [name, text]),
        [
            ["first", "FIRST-SKILL-TEXT"],
            ["second", "SECOND-SKILL-TEXT"],
        ],
    );
    assert.equal(run.snapshot?.skills?.[0]?.file, file);
});

test("a skill the run cannot find fails the start and leaves no run or worktree behind", async (t) => {
    const { fx, manager } = await setup(t);
    const repo = join(fx.root, "repo");

    createRepo(repo, { "a.txt": "a\n" });

    const ctx = Object.create(fx.ctx, { cwd: { value: repo } });

    await assert.rejects(manager.start({ task: "work", agent: "broken" }, ctx), /absent/);

    const sessions = join(fx.agentDir, "lune-subagents", "sessions", fx.parent.getSessionId());

    assert.equal(manager.branchRuns().length, 0);
    assert.deepEqual(existsSync(sessions) ? readdirSync(sessions) : [], []);
    assert.equal(git(repo, "worktree", "list").split("\n").length, 1);
    assert.ok(
        !fx.parent
            .getEntries()
            .some((entry) => entry.type === "custom" && entry.customType === RUN_ENTRY_TYPE),
    );
});

test("a continued run keeps the skill text of its start when the skill file changes", async (t) => {
    const { fx, manager } = await setup(t);

    fx.faux.setResponses([reportResponse("done", "one")]);

    const run = await manager.start({ task: "work", agent: "skilled" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    const expected = systemPrompt(run);

    await manager.shutdown();
    writeSkill(fx, "first", "CHANGED-SKILL-TEXT");

    const second = fx.createManager(DEFINITIONS);

    second.restore();

    const restored = second.branchRun(run.id);

    fx.faux.setResponses([reportResponse("done", "two")]);
    await second.send(restored, "again", "main-agent");
    await waitForTurns(second, restored, 2);

    const prompt = systemPrompt(restored);

    // Pi's own part lists the skills from disk; the loaded text comes from the snapshot.
    assert.ok(!prompt.includes("CHANGED-SKILL-TEXT"));
    assert.equal(prompt, expected);
});
