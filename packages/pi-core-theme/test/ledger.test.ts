import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { activityCalls } from "../src/renderer/activity-card.ts";
import { CALLS, MEMORIES, SKILLS, toldPhrase } from "../src/renderer/narrative.ts";
import { createPalette } from "../src/palette.ts";
import {
    ledgerLine,
    ledgerRows,
    liveRow,
    REPEAT_MARK,
    type LedgerCall,
} from "../src/renderer/ledger.ts";
import { inkText, moonlightColor, stageText, type Stage } from "../src/ui/style.ts";

function theme() {
    initTheme("dark");
    return getThemeByName("dark")!;
}
const plain = (text: string) => stripTerminalSequences(text);
/** A row at 64 columns or more: the label pads to 20 columns, then a two-space gap. */
const padded = (label: string, names: string) => ` ● ${label.padEnd(20)}  ${names}`;
const call = (name: string, summary = "", extra: Partial<LedgerCall> = {}): LedgerCall => ({
    name,
    status: "done",
    summary,
    ...extra,
});
test("calls of one kind share a row however they took turns, in the order kinds first came", () => {
    const rows = ledgerRows([
        call("read", "a"),
        call("bash", "x"),
        call("fs.read", "b"),
        call("bash", "y"),
    ]);
    const actual = rows.map((row) => row.calls.map((entry) => entry.summary));
    const expected = [
        ["a", "b"],
        ["x", "y"],
    ];
    assert.deepEqual(actual, expected);
});

test("a settled call and a running call of one kind do not merge", () => {
    const rows = ledgerRows([
        call("bash", "a"),
        { ...call("bash", "b"), status: "running" },
        { ...call("bash", "c"), status: "waiting" },
    ]);
    assert.equal(rows.length, 2, "Running and waiting share the live tense");
    assert.equal(rows[0]!.live, false);
    assert.equal(rows[1]!.live, true);
    assert.equal(rows[1]!.calls.length, 2);
});

test("a call that carries a detail keeps its own row while the rest of its kind merge", () => {
    const rows = ledgerRows([
        call("read", "a"),
        call("read", "b", { detail: "2 lines" }),
        call("read", "c"),
    ]);
    assert.deepEqual(
        rows.map((row) => row.calls.map((entry) => entry.summary)),
        [["a", "c"], ["b"]],
    );
});

test("a background shell call does not merge with a foreground command", () => {
    const rows = ledgerRows([call("bash", "a"), call("bash", "b", { background: true })]);
    assert.equal(rows.length, 2);
});

const line = (calls: LedgerCall[], width = 100) =>
    ledgerRows(calls).map((row) => plain(ledgerLine(theme(), row, width)));
const about = (
    name: string,
    subjects: LedgerCall["subjects"],
    extra: Partial<LedgerCall> = {},
): LedgerCall => call(name, "", { subjects, ...extra });
const start = (id: string, label?: string) => about("bash", [{ id, label }], { background: true });
const finished = (id: string, extra: object = {}) =>
    about("bash", [{ id, status: "done", ...extra }], {
        phrase: toldPhrase({ verb: "Finished", one: "shell" }),
    });

test("every call and notice about shells shares one row that tells each shell once", () => {
    const actual = line([
        start("s1", "build"),
        call("read", "a.ts"),
        about("background_shell", [{ id: "s1", status: "running", detail: "running" }]),
        finished("s1", { detail: "exit 0", durationMs: 2000 }),
    ]);
    // The later report replaces the earlier one, and the label outlives a report without one.
    assert.match(actual[0]!, /^ ● Ran 1 shell +build +exit 0 · 2\.0s$/);
    assert.equal(actual.length, 2, "The read keeps its own row");
});

test("a shell only started and reported running is still told as started", () => {
    const actual = line([
        start("s1", "serve"),
        about("background_shell", [{ id: "s1", status: "running", detail: "running" }]),
    ]);
    assert.equal(actual.length, 1);
    assert.match(actual[0]!, /^ ● Started 1 shell +serve +running$/);
});

test("calls of several kinds about settled agents read as worked with them", () => {
    const actual = line([
        about("subagent_start", [{ id: "r1", label: "review" }]),
        about("subagent_status", [{ id: "r1", status: "done" }]),
        about("subagent_start", [{ id: "r2", label: "fix" }]),
    ]);
    assert.equal(actual.length, 1);
    assert.match(actual[0]!, /^ ● Worked with 2 agents +review, fix +1 running$/);
});

test("an agent messaged after it reported is under way again, and the row still worked with it", () => {
    const actual = line([
        about("subagent_start", [{ id: "r1", label: "review" }]),
        about("subagent_status", [{ id: "r1", status: "done", detail: "done" }]),
        about("subagent_send", [{ id: "r1" }]),
    ]);
    assert.match(actual[0]!, /^ ● Worked with 1 agent +review$/);
});

test("in a row of several subjects only one set to work counts as running without a status", () => {
    const actual = line([
        start("s1", "a"),
        start("s2", "b"),
        about("kill_background_shell", [{ id: "s3", label: "c" }]),
        finished("s2", { status: "failed" }),
    ]);
    assert.match(actual[0]!, /^ ● Ran 3 shells +a, b, c +1 running · 1 failed$/);
    const paint = theme();
    const [row] = ledgerRows([
        start("s1", "a"),
        start("s2", "b"),
        finished("s2", { status: "failed" }),
    ]);
    const painted = ledgerLine(paint, row!, 100);
    assert.ok(painted.includes(paint.fg("error", "b")), painted);
    assert.ok(painted.includes(paint.fg("muted", "a")), painted);
});

test("one subject reads with what it said, several with their names alone", () => {
    const report = (id: string) =>
        about("notice", [{ id, label: `agent-${id}`, said: "All good.", status: "done" }], {
            phrase: toldPhrase({ verb: "Heard from", one: "agent" }),
        });
    assert.match(line([report("r1")])[0]!, /1 agent +agent-r1: All good\.$/);
    assert.match(line([report("r1"), report("r2")])[0]!, /2 agents +agent-r1, agent-r2$/);
});

test("a row is marked failed only when everything in it failed", () => {
    const paint = theme();
    const marks = (calls: LedgerCall[]) =>
        ledgerLine(paint, ledgerRows(calls)[0]!, 80).startsWith(` ${paint.fg("error", "✕")} `);
    const failed = call("bash", "x", { status: "failed" });
    assert.equal(marks([failed, { ...failed, summary: "y" }]), true);
    assert.equal(marks([failed, call("bash", "y")]), false);
    assert.match(line([failed, call("bash", "y")])[0]!, /^ ● Ran 2 commands +x, y +1 failed$/);
});

test("a row of file calls counts distinct files and marks a repeat", () => {
    const actual = line([call("read", "a.ts"), call("read", "a.ts")]);
    assert.deepEqual(actual, [padded("Read 1 file", `a.ts ${REPEAT_MARK}2`)]);
});

test("several different calls go by their brief names and a lone call by its summary", () => {
    const npm = call("bash", "npm test -- --watch", { brief: "npm test" });
    const git = call("bash", "git log --oneline", { brief: "git log" });
    assert.deepEqual(line([npm]), [padded("Ran 1 command", "npm test -- --watch")]);
    assert.deepEqual(line([npm, git]), [padded("Ran 2 commands", "npm test, git log")]);
});

test("two files that share a brief name are told by their summaries, two commands are not", () => {
    const files = line([
        call("read", "a/index.ts", { brief: "index.ts" }),
        call("read", "b/index.ts", { brief: "index.ts" }),
    ]);
    const commands = line([
        call("bash", "git log -1", { brief: "git log" }),
        call("bash", "git log -2", { brief: "git log" }),
    ]);
    assert.deepEqual(files, [padded("Read 2 files", "a/index.ts, b/index.ts")]);
    assert.deepEqual(commands, [padded("Ran 2 commands", `git log ${REPEAT_MARK}2`)]);
});

test("names that do not fit are counted as +N within the width", () => {
    const calls = ["alpha", "bravo", "charlie", "delta", "echo"].map((name) =>
        call("read", `${name}.ts`),
    );
    const [actual] = line(calls, 44);
    assert.equal(actual, " ● Read 5 files  alpha.ts, bravo.ts, +3");
});

test("a ledger row reads status mark, verb, count and summary, with an outcome flush right", () => {
    const [row] = ledgerRows([call("read", "a.ts"), call("read", "b.ts")]);
    assert.equal(plain(ledgerLine(theme(), row!, 60)), " ● Read 2 files  a.ts, b.ts");
    const [failed] = ledgerRows([{ ...call("bash", "npm test"), status: "failed" }]);
    const line = plain(ledgerLine(theme(), failed!, 40));
    assert.equal(visibleWidth(line), 40);
    assert.match(line, /^ ✕ Ran 1 command {2}npm test +failed$/);
});

test("a ledger row drops its names before its label when the width is short", () => {
    const [row] = ledgerRows([call("read", "src/very/long/path/to/file.ts")]);
    const narrow = plain(ledgerLine(theme(), row!, 14));
    assert.equal(narrow, " ● Read 1 file");
});

test("a running row shows its elapsed time and a call's own detail takes the outcome place", () => {
    const [running] = ledgerRows([
        { ...call("bash", "sleep 1"), status: "running", elapsedMs: 1500 },
    ]);
    assert.match(plain(ledgerLine(theme(), running!, 50)), /Running 1 command +sleep 1 +1\.5s$/);
    const [detailed] = ledgerRows([call("read", "a.ts", { detail: "12 lines" })]);
    assert.match(plain(ledgerLine(theme(), detailed!, 50)), /Read 1 file +a\.ts +12 lines$/);
});

test("a live row of no calls is nothing", () => {
    assert.equal(liveRow([]), undefined);
});

test("a live row of calls of one kind takes that kind's phrase and is live", () => {
    const calls = [
        call("bash", "a", { status: "running" }),
        call("bash", "b", { status: "running" }),
    ];
    const row = liveRow(calls)!;
    assert.equal(row.live, true);
    assert.equal(row.phrase, ledgerRows([calls[0]!])[0]!.phrase);
    assert.equal(row.calls.length, 2);
});

test("a live row of calls of different kinds takes the generic calls phrase", () => {
    const calls = [
        call("bash", "a", { status: "running" }),
        call("read", "b", { status: "running" }),
    ];
    const row = liveRow(calls)!;
    assert.equal(row.live, true);
    assert.equal(row.phrase, CALLS);
    assert.equal(row.calls.length, 2);
});

test("a ledger line colours its verb with the stage its calls share and leaves it ink otherwise", () => {
    const foreground = (text: string) => text.match(/\x1b\[[\d;]*38;[\d;]+m/)?.[0];
    const verbColor = (row: ReturnType<typeof liveRow>) => {
        const line = ledgerLine(theme(), row!, 120);
        const verb = row!.phrase.live;
        return foreground(line.slice(Math.max(0, line.indexOf(verb) - 40), line.indexOf(verb)));
    };
    const sameStage = liveRow([
        call("bash", "a", { status: "running" }),
        call("bash", "b", { status: "running" }),
    ]);
    const mixed = liveRow([
        call("bash", "a", { status: "running" }),
        call("read", "b", { status: "running" }),
    ]);
    const shared = verbColor(sameStage);
    const differing = verbColor(mixed);
    assert.ok(shared, "a shared stage colours the verb");
    assert.notEqual(shared, differing, "differing stages leave the verb ink");
});

test("a row summary folds a repeated call summary into one entry with its count", () => {
    const [row] = ledgerRows([call("read", "a.mjs"), call("read", "b.mjs"), call("read", "a.mjs")]);
    const actual = plain(ledgerLine(theme(), row!, 80));
    assert.ok(actual.endsWith(`  a.mjs ${REPEAT_MARK}2, b.mjs`), actual);
});

test("a row summary leaves calls with empty summaries out and folds the rest", () => {
    const [row] = ledgerRows([call("read", "a.mjs"), call("read", ""), call("read", "a.mjs")]);
    const actual = plain(ledgerLine(theme(), row!, 80));
    assert.ok(actual.endsWith(`  a.mjs ${REPEAT_MARK}2`), actual);
});

test("the generic phrase names each tool once with its count", () => {
    const row = liveRow([
        call("fetch", "", { status: "running" }),
        call("query", "", { status: "running" }),
        call("fetch", "", { status: "running" }),
    ])!;
    const actual = plain(ledgerLine(theme(), row, 100));
    assert.ok(actual.endsWith(`  fetch ${REPEAT_MARK}2, query`), actual);
});

test("a phrase without a noun never counts its calls, however many there are", () => {
    const row = ledgerRows([call("read", "a.ts"), call("read", "b.ts")])[0]!;
    const titled = {
        ...row,
        phrase: { done: "Title", live: "Title", one: "", many: "", bare: true },
    };
    const actual = plain(ledgerLine(theme(), titled, 80));
    assert.equal(actual, padded("Title", "a.ts, b.ts"));
});

test("a named notice gives its subject the entry's name and keeps what it said apart", () => {
    const calls = activityCalls(theme(), {
        title: "notice",
        told: { verb: "Heard from", one: "agent", named: true },
        entries: [{ id: "r1", name: "reviewer", status: "done", summary: "All good." }],
    });
    const actual = calls[0]!.subjects![0]!;
    assert.equal(actual.label, "reviewer");
    assert.equal(actual.said, "All good.");
});

test("from 64 columns the names of every row start in column 25, and below it they follow the label", () => {
    const rows = ledgerRows([call("read", "a.ts"), call("web_search", "moons")]);
    const namesAt = (width: number) =>
        rows.map((row, index) =>
            plain(ledgerLine(theme(), row, width)).indexOf(["a.ts", "moons"][index]!),
        );
    assert.deepEqual(namesAt(100), [25, 25]);
    assert.deepEqual(namesAt(64), [25, 25]);
    const unpadded = [" ● Read 1 file  ".length, " ● Searched 1 web query  ".length];
    assert.deepEqual(namesAt(63), unpadded);
});

test("a label longer than 20 columns pushes only its own row", () => {
    const long = toldPhrase({ verb: "Heard back from", one: "background agent" });
    const [first, second] = ledgerRows([
        call("notice", "alpha", { phrase: long }),
        call("read", "a.ts"),
    ]);
    assert.equal(
        plain(ledgerLine(theme(), first!, 100)),
        " ● Heard back from 1 background agent  alpha",
    );
    assert.equal(plain(ledgerLine(theme(), second!, 100)), padded("Read 1 file", "a.ts"));
});

test("names give way before the label and an outcome stays flush right", () => {
    const [row] = ledgerRows([
        call("read", `src/${"deep/".repeat(20)}file.ts`, { detail: "12 lines" }),
    ]);
    const actual = plain(ledgerLine(theme(), row!, 70));
    assert.equal(visibleWidth(actual), 70);
    assert.match(actual, /^ ● Read 1 file {11}src\/.*… +12 lines$/);
});

test("a settled row's node takes the hue of its stage, and is muted for calls of different stages", () => {
    const paint = theme();
    const node = (calls: LedgerCall[]) => ledgerLine(paint, ledgerRows(calls)[0]!, 100);
    const stages: [LedgerCall, Stage][] = [
        [call("read", "a"), "read"],
        [call("grep", "a"), "search"],
        [call("bash", "a"), "run"],
        [call("edit", "a"), "edit"],
        [about("subagent_start", [{ id: "r1" }]), "agent"],
    ];
    for (const [entry, stage] of stages) {
        const actual = node([entry]);
        assert.ok(actual.startsWith(` ${stageText(paint, stage, "●")} `), `${stage}: ${actual}`);
    }
    const mixed = node([call("bash", "a"), call("bash", "b", { stage: "read" })]);
    assert.ok(mixed.startsWith(` ${paint.fg("muted", "●")} `), mixed);
});

test("rows about shells are the run stage and rows about agents the agent stage, whatever their calls do", () => {
    const paint = theme();
    const node = (calls: LedgerCall[]) => ledgerLine(paint, ledgerRows(calls)[0]!, 100);
    const shells = node([
        about("bash", [{ id: "s1" }], { background: true, stage: "read" }),
        about("background_shell", [{ id: "s1" }], { stage: "search" }),
    ]);
    const agents = node([
        about("subagent_status", [{ id: "r1", status: "done" }], { stage: "read" }),
    ]);
    assert.ok(shells.startsWith(` ${stageText(paint, "run", "●")} `), shells);
    assert.ok(agents.startsWith(` ${stageText(paint, "agent", "●")} `), agents);
});

test("a row's node turns to a shape of its own while running, waiting, cancelled or all failed", () => {
    const node = (status: LedgerCall["status"]) =>
        plain(ledgerLine(theme(), ledgerRows([call("bash", "x", { status })])[0]!, 100)).slice(
            0,
            3,
        );
    assert.match(node("running"), /^ [◐◓◑◒] $/);
    assert.equal(node("waiting"), " ? ");
    assert.equal(node("cancelled"), " ○ ");
    assert.equal(node("failed"), " ✕ ");
    assert.equal(node("done"), " ● ");
});

const command = (brief: string, status: LedgerCall["status"] = "done") =>
    call("bash", brief, { status });

test("a failed name is red among names that worked and tallied apart from the same name that worked", () => {
    const paint = theme();
    const [row] = ledgerRows([
        command("python3"),
        command("python3"),
        command("python3", "failed"),
        command("python3"),
    ]);
    const actual = ledgerLine(paint, row!, 100);
    assert.match(plain(actual), / {2}python3 ×3, python3 +1 failed$/);
    assert.ok(actual.includes(paint.fg("muted", `python3 ${REPEAT_MARK}3`)), actual);
    assert.ok(actual.includes(paint.fg("error", "python3")), actual);
});

test("a +N is red when it hides a failed name and muted when it hides none", () => {
    const paint = theme();
    const names = ["alpha", "bravo", "charlie", "delta", "echo"];
    const narrow = (failed: string) =>
        ledgerLine(
            paint,
            ledgerRows(names.map((name) => command(name, name === failed ? "failed" : "done")))[0]!,
            44,
        );
    const hidden = narrow("echo");
    const shown = narrow("alpha");
    assert.match(plain(hidden), /, \+\d +1 failed$/);
    const more = /\+\d/.exec(plain(hidden))![0];
    assert.ok(hidden.includes(paint.fg("error", more)), hidden);
    assert.ok(shown.includes(paint.fg("error", "alpha")), shown);
    const shownMore = /\+\d/.exec(plain(shown))![0];
    assert.ok(shown.includes(paint.fg("muted", shownMore)), shown);
});

test("names stay muted when every one failed, since the node and outcome tell it", () => {
    const paint = theme();
    const [row] = ledgerRows([command("alpha", "failed"), command("bravo", "failed")]);
    const actual = ledgerLine(paint, row!, 100);
    for (const name of ["alpha", "bravo"]) {
        assert.ok(actual.includes(paint.fg("muted", name)), actual);
        assert.ok(!actual.includes(paint.fg("error", name)), actual);
    }
});

const skill = (name: string, extra: Partial<LedgerCall> = {}) =>
    call("read", name, { phrase: SKILLS, ...extra });
const skillRow = (calls: LedgerCall[], width = 100, place = {}) => {
    const paint = createPalette("pi-core-dark", theme());
    const [row] = ledgerRows(calls);
    return { paint, painted: ledgerLine(paint, row!, width, place) };
};

test("loaded skills share a row whose lead rises from the accent to full moonlight", () => {
    const { paint, painted } = skillRow([skill("commit"), skill("test-writer")]);
    const bold = (char: string, fg: ReturnType<typeof moonlightColor>) =>
        paint.style(char, { fg, bold: true });

    assert.equal(plain(painted), " ├─ SKILL ✦ commit, test-writer");
    assert.notDeepEqual(moonlightColor(paint), paint.colors.accent);
    assert.ok(painted.startsWith(` ${bold("├", paint.colors.accent)}`), painted);
    assert.ok(painted.includes(bold("✦", moonlightColor(paint))), painted);
    assert.ok(painted.includes(paint.bold(inkText(paint, "commit"))), painted);
    assert.equal(
        plain(skillRow([skill("commit")], 100, { opens: true }).painted),
        " ╭─ SKILL ✦ commit",
    );
});

test("a loading skill stays grey, without the moonlight", () => {
    const { paint, painted } = skillRow([skill("commit", { status: "running" })]);
    assert.equal(plain(painted), " ├─ SKILL ✦ commit");
    assert.ok(painted.startsWith(` ${paint.fg("border", "├─")} `), painted);
    assert.ok(painted.includes(paint.bold(paint.fg("muted", "SKILL ✦"))), painted);
    assert.ok(painted.includes(paint.fg("muted", "commit")), painted);
});

test("a failed skill turns its star into a cross on an accent lead, and one failure among loaded ones reddens its name", () => {
    const failed = skill("deploy", { status: "failed" });
    const alone = skillRow([failed]);
    assert.match(plain(alone.painted), /^ ├─ SKILL ✕ deploy +failed$/);
    assert.ok(alone.painted.startsWith(` ${alone.paint.fg("accent", "├─")} `), alone.painted);
    assert.ok(alone.painted.includes(alone.paint.bold(alone.paint.fg("error", "SKILL ✕"))));
    assert.ok(alone.painted.includes(alone.paint.fg("muted", "deploy")), alone.painted);

    const mixed = skillRow([skill("commit"), failed]);
    assert.match(plain(mixed.painted), /^ ├─ SKILL ✦ commit, deploy +1 failed$/);
    assert.ok(mixed.painted.includes(mixed.paint.fg("error", "deploy")), mixed.painted);
});

test("only a listed skill row tells what the skill is for, cut to the width", () => {
    const calls = [skill("commit", { about: "Commit the repository changes with a message" })];
    assert.equal(plain(skillRow(calls).painted), " ├─ SKILL ✦ commit");

    const { paint, painted } = skillRow(calls, 40, { listed: true });
    assert.match(plain(painted), /^ ├─ SKILL ✦ commit {2}Commit the .*…$/);
    assert.ok(visibleWidth(painted) <= 40, painted);
    assert.ok(painted.includes(paint.fg("dim", plain(painted).split("commit  ")[1]!)), painted);
});

const memory = (summary: string, extra: Partial<LedgerCall> = {}) =>
    call("bash", summary, { phrase: MEMORIES.searched, ...extra });

test("a memory row says what was done, is being done or failed", () => {
    for (const [calls, expected] of [
        [[memory("release steps")], /^ ├─ MEMORY ❖ searched release steps$/],
        [[memory("release"), memory("deploy")], /^ ├─ MEMORY ❖ searched release, deploy$/],
        [[memory("release", { status: "running" })], /^ ├─ MEMORY ❖ searching release$/],
        [[memory("release", { status: "failed" })], /^ ├─ MEMORY ✕ searched release +failed$/],
    ] as const)
        assert.match(plain(skillRow([...calls]).painted), expected);
});

test("a command that also used memory keeps its own label and notes memory on the right", () => {
    for (const [status, expected] of [
        ["done", /^ ● Ran 1 command +make +❖ memory$/],
        ["failed", /Ran 1 command +make +❖ memory · failed$/],
    ] as const) {
        const actual = plain(skillRow([call("bash", "make", { status, recalls: true })]).painted);
        assert.match(actual, expected);
        assert.doesNotMatch(actual, /MEMORY/);
    }
});
