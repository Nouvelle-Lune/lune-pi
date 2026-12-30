import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { MemoryCatalog } from "../src/renderer/memory.ts";
import { MEMORIES } from "../src/renderer/narrative.ts";

const CWD = resolve("/work");
// A made-up home: recognition goes by paths alone, so nothing has to exist there.
const HOME = resolve("/made-up/lune-memory");
const VIEWS = join(HOME, "views");
const TOOLS = ["note_write", "note_update", "note_retract", "memory_location"];
const registered = (names: readonly string[]) => names.map((name) => ({ name }));
const catalog = (names: readonly string[] = TOOLS) =>
    new MemoryCatalog(() => registered(names), HOME);
const called = (name: string, args: Record<string, unknown>) => catalog().called(name, args, CWD);
const bash = (command: string) => called("bash", { command });

test("no call is recognised unless all of Lune Memory's tools are registered", () => {
    const calls: [string, Record<string, unknown>][] = [
        ["note_write", { title: "a note" }],
        ["memory_location", {}],
        ["read", { path: join(VIEWS, "index.md") }],
        ["bash", { command: "lune-memory search release" }],
    ];
    const registrations = [
        [],
        ...TOOLS.map((missing) => TOOLS.filter((name) => name !== missing)),
        ...TOOLS.map((only) => [only]),
    ];

    for (const names of registrations)
        for (const [name, args] of calls)
            assert.equal(
                catalog(names).called(name, args, CWD),
                undefined,
                `${name} with [${names.join(", ")}]`,
            );
});

test("the registered tools are read once and again after a refresh", () => {
    let reads = 0;
    const names: string[] = [];
    const memory = new MemoryCatalog(() => {
        reads++;
        return registered(names);
    }, HOME);
    const recognised = () => !!memory.called("note_write", { title: "a note" }, CWD);

    assert.equal(recognised(), false);
    names.push(...TOOLS);
    assert.equal(recognised(), false);
    assert.equal(reads, 1);
    memory.refresh();
    assert.equal(recognised(), true);
    assert.equal(recognised(), true);
    assert.equal(reads, 2);
    names.length = 0;
    memory.refresh();
    assert.equal(recognised(), false);
});

test("Lune Memory's own tools tell what they did to which note", () => {
    for (const [name, args, phrase, summary] of [
        ["note_write", { title: "Release\nsteps" }, MEMORIES.saved, "Release steps"],
        ["x.note_write", { title: "Namespaced" }, MEMORIES.saved, "Namespaced"],
        ["note_update", { id: "n-1", title: "New title" }, MEMORIES.updated, "New title"],
        ["note_retract", { id: "n-0123456789" }, MEMORIES.retracted, "n-0123456789"],
        ["memory_location", {}, MEMORIES.located, "its files"],
    ] as const)
        assert.deepEqual(called(name, args), { phrase, summary }, name);
});

test("a lookup tool on the memory's pages and transcripts reads or searches memory", () => {
    const page = join(VIEWS, "p", "wiki", "release-steps-i-0123456789.md");
    for (const [name, args, phrase, summary] of [
        ["read", { path: page }, MEMORIES.read, "release-steps"],
        ["fs.read", { file_path: page }, MEMORIES.read, "release-steps"],
        [
            "read",
            { path: join(HOME, ".generations", "7", "lesson-n-abcdef0123.md") },
            MEMORIES.read,
            "lesson",
        ],
        [
            "read",
            { path: join(HOME, "transcripts", "session.jsonl") },
            MEMORIES.read,
            "session.jsonl",
        ],
        ["ls", { path: join(VIEWS, "project") }, MEMORIES.read, "project"],
        ["grep", { path: VIEWS, pattern: "deploy" }, MEMORIES.searched, "deploy"],
        ["find", { path: VIEWS, pattern: "*.md" }, MEMORIES.searched, "*.md"],
    ] as const)
        assert.deepEqual(called(name, args), { phrase, summary }, `${name} ${summary}`);

    for (const [name, args] of [
        ["write", { path: page }],
        ["edit", { path: page }],
        ["read", { path: join(HOME, "config.json") }],
        ["read", { path: HOME }],
        ["read", { path: join(CWD, "views", "index.md") }],
        ["grep", { pattern: "deploy" }],
    ] as const)
        assert.equal(called(name, args), undefined, `${name} ${JSON.stringify(args)}`);
});

test("a command that only looks in memory is told by what it searched or read", () => {
    const { searched, read } = MEMORIES;
    for (const [command, phrase, summary] of [
        ["lune-memory search release steps", searched, "release steps"],
        ["lune-memory search deploy --limit 5 --all --since=2d key", searched, "deploy key"],
        ['timeout 90 lune-memory search "x y"', searched, "x y"],
        [`rg -i 'deploy' ${VIEWS}; lune-memory search deploy steps`, searched, "deploy steps"],
        [`rg -n -C 3 deploy ${VIEWS}`, searched, "deploy"],
        [`cat ${join(VIEWS, "p", "release-i-0123456789.md")}`, read, "release"],
        [`cd ${VIEWS}/p && sed -n 1,40p index.md`, read, "index"],
        [`cd ${VIEWS} && cat a.md notes-n-0123456789.md | head -30`, read, "a, notes"],
        [`cd ${VIEWS} && rg -l deploy .`, searched, "deploy"],
        // Harmless parts around the lookup do not make it other work.
        [`cd /tmp; echo ---; lune-memory search x 2>/dev/null || true`, searched, "x"],
        ["lune-memory search x 2>&1 | head -30", searched, "x"],
        ["command -v lune-memory && lune-memory search x", searched, "x"],
        [`cat ${VIEWS}/index.md | sort | uniq -c | head -3`, read, "index"],
    ] as const)
        assert.deepEqual(bash(command), { phrase, summary }, command);
});

test("other lune-memory subcommands and commands outside memory are not recognised", () => {
    for (const command of [
        "lune-memory dream",
        "lune-memory forget n-0123456789",
        "lune-memory search --help",
        `cat ${join(HOME, "config.json")}`,
        "cat README.md",
        "rg lune-memory src",
    ])
        assert.equal(bash(command), undefined, command);
});

test("a command that also does other work carries no phrase, so its own row still tells it", () => {
    for (const command of [
        "rm -rf build; lune-memory search x",
        "lune-memory search x && npm test",
        "lune-memory search x > out.txt",
        "lune-memory search x >> out.txt",
        "lune-memory search x 2>errors.log",
        "lune-memory search x | tee out.txt",
        `rg -l x ${VIEWS} | xargs rm`,
        'lune-memory search "$(rm x)"',
        'echo "$(rm x)"; lune-memory search x',
        `sed -i s/a/b/ ${VIEWS}/index.md; lune-memory search x`,
        `find ${VIEWS} -name '*.md' -delete; lune-memory search x`,
        "if rm x; then lune-memory search x; fi",
    ]) {
        const actual = bash(command);
        assert.ok(actual, command);
        assert.equal(actual.phrase, undefined, command);
    }
});

test("work run through a wrapper, a trap or a reader's output option is still other work", () => {
    for (const command of [
        "command rm -rf build; lune-memory search x",
        "trap 'rm -rf build' EXIT; lune-memory search x",
        `sort -o out.txt ${VIEWS}/index.md; lune-memory search x`,
        `find ${VIEWS} -fprint out.txt; lune-memory search x`,
        `fd x ${VIEWS} -x rm; lune-memory search x`,
        `/usr/bin/sed -i s/a/b/ ${VIEWS}/index.md`,
        `timeout 9 sed -i s/a/b/ ${VIEWS}/index.md`,
        `sed -ni p ${VIEWS}/index.md`,
        `cat ${VIEWS}/index.md | uniq - out.txt`,
        `cat ${VIEWS}/index.md | sh`,
    ]) {
        const actual = bash(command);
        assert.ok(actual, command);
        assert.equal(actual.phrase, undefined, command);
    }
});

test("relative paths count when the command runs inside a memory folder", () => {
    const run = (cwd: string) => catalog().called("bash", { command: "rg foo ." }, cwd);

    assert.deepEqual(run(join(VIEWS, "projects")), { phrase: MEMORIES.searched, summary: "foo" });
    assert.equal(run(CWD), undefined);
});
