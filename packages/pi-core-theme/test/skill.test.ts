import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { SlashCommandInfo } from "@earendil-works/pi-coding-agent";
import { SkillCatalog } from "../src/renderer/skill.ts";

const CWD = resolve("/work");
const command = (
    name: string,
    path: string,
    source: SlashCommandInfo["source"] = "skill",
    description?: string,
) => ({ name, description, source, sourceInfo: { path } }) as SlashCommandInfo;

test("a read of a loaded skill's file goes by the skill's own name and description", () => {
    const catalog = new SkillCatalog(() => [
        command("skill:ship", resolve("/skills/release/guide.md"), "skill", "Ship a\nrelease"),
        command("skill:local", resolve(CWD, "docs/local.md")),
        command("skill:home", join(homedir(), "notes/home.md")),
    ]);
    const called = (name: string, args: Record<string, unknown>) => catalog.called(name, args, CWD);

    assert.deepEqual(called("read", { path: resolve("/skills/release/guide.md") }), {
        name: "ship",
        description: "Ship a release",
    });
    assert.equal(called("fs.read", { file_path: "docs/local.md" })?.name, "local");
    assert.equal(called("read", { path: "~/notes/home.md" })?.name, "home");
});

test("a SKILL.md Pi has not loaded goes by its folder, and nothing else is a skill", () => {
    const catalog = new SkillCatalog(() => [
        command("review", resolve("/prompts/review.md"), "prompt"),
    ]);
    const called = (name: string, args: Record<string, unknown>) => catalog.called(name, args, CWD);

    assert.deepEqual(called("read", { path: "/skills/gone/SKILL.md" }), { name: "gone" });
    for (const [name, args] of [
        ["read", { path: "/skills/gone/README.md" }],
        ["read", { path: "/skills/gone/MY-SKILL.md" }],
        ["read", { path: "/prompts/review.md" }],
        ["write", { path: "/skills/gone/SKILL.md" }],
        ["bash", { command: "cat /skills/gone/SKILL.md" }],
    ] as const)
        assert.equal(called(name, args), undefined, `${name} ${JSON.stringify(args)}`);
});

test("the loaded skills are read once and again after a refresh", () => {
    let reads = 0;
    const commands: SlashCommandInfo[] = [];
    const catalog = new SkillCatalog(() => {
        reads++;
        return [...commands];
    });
    const called = () => catalog.called("read", { path: "/skills/late.md" }, CWD)?.name;

    assert.equal(called(), undefined);
    commands.push(command("skill:late", resolve("/skills/late.md")));
    assert.equal(called(), undefined);
    assert.equal(reads, 1);
    catalog.refresh();
    assert.equal(called(), "late");
    assert.equal(reads, 2);
});
