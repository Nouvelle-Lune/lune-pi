import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { activityCalls } from "../src/renderer/activity-card.ts";
import { CALLS, toldPhrase } from "../src/renderer/narrative.ts";
import {
    ledgerLine,
    ledgerRows,
    liveRow,
    REPEAT_MARK,
    type LedgerCall,
} from "../src/renderer/ledger.ts";
import { statusMark } from "../src/ui/style.ts";

function theme() {
    initTheme("dark");
    return getThemeByName("dark")!;
}
const plain = (text: string) => stripTerminalSequences(text);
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
    assert.match(actual[0]!, /^● Ran 1 shell \(build\) +exit 0 · 2\.0s$/);
    assert.equal(actual.length, 2, "The read keeps its own row");
});

test("a shell only started and reported running is still told as started", () => {
    const actual = line([
        start("s1", "serve"),
        about("background_shell", [{ id: "s1", status: "running", detail: "running" }]),
    ]);
    assert.equal(actual.length, 1);
    assert.match(actual[0]!, /^● Started 1 shell \(serve\) +running$/);
});

test("calls of several kinds about settled agents read as worked with them", () => {
    const actual = line([
        about("subagent_start", [{ id: "r1", label: "review" }]),
        about("subagent_status", [{ id: "r1", status: "done" }]),
        about("subagent_start", [{ id: "r2", label: "fix" }]),
    ]);
    assert.equal(actual.length, 1);
    assert.match(actual[0]!, /^● Worked with 2 agents \(review, fix\) +1 running$/);
});

test("an agent messaged after it reported is under way again, and the row still worked with it", () => {
    const actual = line([
        about("subagent_start", [{ id: "r1", label: "review" }]),
        about("subagent_status", [{ id: "r1", status: "done", detail: "done" }]),
        about("subagent_send", [{ id: "r1" }]),
    ]);
    assert.match(actual[0]!, /^● Worked with 1 agent \(review\)$/);
});

test("in a row of several subjects only one set to work counts as running without a status", () => {
    const actual = line([
        start("s1", "a"),
        start("s2", "b"),
        about("kill_background_shell", [{ id: "s3", label: "c" }]),
        finished("s2", { status: "failed" }),
    ]);
    assert.match(actual[0]!, /^● Ran 3 shells \(a, b, c\) +1 running · 1 failed$/);
});

test("one subject reads with what it said, several with their names alone", () => {
    const report = (id: string) =>
        about("notice", [{ id, label: `agent-${id}`, said: "All good.", status: "done" }], {
            phrase: toldPhrase({ verb: "Heard from", one: "agent" }),
        });
    assert.match(line([report("r1")])[0]!, /1 agent \(agent-r1: All good\.\)$/);
    assert.match(line([report("r1"), report("r2")])[0]!, /2 agents \(agent-r1, agent-r2\)$/);
});

test("a row is marked failed only when everything in it failed", () => {
    const paint = theme();
    const marks = (calls: LedgerCall[]) =>
        ledgerLine(paint, ledgerRows(calls)[0]!, 80).startsWith(statusMark("failed", paint));
    const failed = call("bash", "x", { status: "failed" });
    assert.equal(marks([failed, { ...failed, summary: "y" }]), true);
    assert.equal(marks([failed, call("bash", "y")]), false);
    assert.match(line([failed, call("bash", "y")])[0]!, /^● Ran 2 commands .* 1 failed$/);
});

test("a row of file calls counts distinct files and marks a repeat", () => {
    const actual = line([call("read", "a.ts"), call("read", "a.ts")]);
    assert.deepEqual(actual, [`● Read 1 file (a.ts ${REPEAT_MARK}2)`]);
});

test("several different calls go by their brief names and a lone call by its summary", () => {
    const npm = call("bash", "npm test -- --watch", { brief: "npm test" });
    const git = call("bash", "git log --oneline", { brief: "git log" });
    assert.deepEqual(line([npm]), ["● Ran (npm test -- --watch)"]);
    assert.deepEqual(line([npm, git]), ["● Ran 2 commands (npm test, git log)"]);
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
    assert.deepEqual(files, ["● Read 2 files (a/index.ts, b/index.ts)"]);
    assert.deepEqual(commands, [`● Ran 2 commands (git log ${REPEAT_MARK}2)`]);
});

test("names that do not fit are counted as +N within the width", () => {
    const calls = ["alpha", "bravo", "charlie", "delta", "echo"].map((name) =>
        call("read", `${name}.ts`),
    );
    const [actual] = line(calls, 44);
    assert.equal(actual, "● Read 5 files (alpha.ts, bravo.ts, +3)");
});

test("a ledger row reads status mark, verb, count and summary, with an outcome flush right", () => {
    const [row] = ledgerRows([call("read", "a.ts"), call("read", "b.ts")]);
    assert.equal(plain(ledgerLine(theme(), row!, 60)), "● Read 2 files (a.ts, b.ts)");
    const [failed] = ledgerRows([{ ...call("bash", "npm test"), status: "failed" }]);
    const line = plain(ledgerLine(theme(), failed!, 40));
    assert.equal(visibleWidth(line), 40);
    assert.match(line, /^● Ran \(npm test\) +failed$/);
});

test("a ledger row drops its summary before its verb when the width is short", () => {
    const [row] = ledgerRows([call("read", "src/very/long/path/to/file.ts")]);
    const narrow = plain(ledgerLine(theme(), row!, 14));
    assert.ok(visibleWidth(narrow) <= 14, narrow);
    assert.match(narrow, /^● Read 1 file/);
});

test("a running row shows its elapsed time and a call's own detail takes the outcome place", () => {
    const [running] = ledgerRows([
        { ...call("bash", "sleep 1"), status: "running", elapsedMs: 1500 },
    ]);
    assert.match(plain(ledgerLine(theme(), running!, 50)), /Running \(sleep 1\) +1\.5s$/);
    const [detailed] = ledgerRows([call("read", "a.ts", { detail: "12 lines" })]);
    assert.match(plain(ledgerLine(theme(), detailed!, 50)), /Read 1 file \(a\.ts\) +12 lines$/);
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
    assert.ok(actual.includes(`(a.mjs ${REPEAT_MARK}2, b.mjs)`), actual);
});

test("a row summary leaves calls with empty summaries out and folds the rest", () => {
    const [row] = ledgerRows([call("read", "a.mjs"), call("read", ""), call("read", "a.mjs")]);
    const actual = plain(ledgerLine(theme(), row!, 80));
    assert.ok(actual.includes(`(a.mjs ${REPEAT_MARK}2)`), actual);
});

test("the generic phrase names each tool once with its count", () => {
    const row = liveRow([
        call("fetch", "", { status: "running" }),
        call("query", "", { status: "running" }),
        call("fetch", "", { status: "running" }),
    ])!;
    const actual = plain(ledgerLine(theme(), row, 100));
    assert.ok(actual.includes(`(fetch ${REPEAT_MARK}2, query)`), actual);
});

test("a phrase without a noun never counts its calls, however many there are", () => {
    const row = ledgerRows([call("read", "a.ts"), call("read", "b.ts")])[0]!;
    const titled = {
        ...row,
        phrase: { done: "Title", live: "Title", one: "", many: "", bare: true },
    };
    const actual = plain(ledgerLine(theme(), titled, 80));
    assert.equal(actual, "● Title (a.ts, b.ts)");
});

test("a bare phrase with a noun counts several calls and leaves a lone call uncounted", () => {
    const [several] = ledgerRows([call("bash", "a"), call("bash", "b")]);
    const [lone] = ledgerRows([call("bash", "a")]);
    assert.ok(plain(ledgerLine(theme(), several!, 80)).includes(`2 ${several!.phrase.many}`));
    assert.doesNotMatch(plain(ledgerLine(theme(), lone!, 80)), /\b1\b/);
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
