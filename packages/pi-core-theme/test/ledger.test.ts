import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { CALLS } from "../src/renderer/narrative.ts";
import {
    FOLD_HEAD,
    FOLD_LIMIT,
    foldLine,
    foldRows,
    ledgerLine,
    ledgerRows,
    liveRow,
    REPEAT_MARK,
    type LedgerCall,
} from "../src/renderer/ledger.ts";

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
/** Alternating kinds never merge, so n calls make n rows. */
const alternating = (count: number) =>
    ledgerRows(
        Array.from({ length: count }, (_, index) =>
            call(index % 2 === 0 ? "read" : "bash", `item-${index}`),
        ),
    );

test("adjacent calls of one kind and tense merge into one row in call order", () => {
    const rows = ledgerRows([call("read", "a"), call("fs.read", "b"), call("read", "c")]);
    assert.equal(rows.length, 1);
    assert.deepEqual(
        rows[0]!.calls.map((entry) => entry.summary),
        ["a", "b", "c"],
    );
});

test("calls of different kinds, or separated by another kind, stay in separate rows", () => {
    const rows = ledgerRows([call("read", "a"), call("bash", "x"), call("read", "b")]);
    assert.equal(rows.length, 3);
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

test("a call that carries a detail keeps its own row on both sides", () => {
    const rows = ledgerRows([
        call("read", "a"),
        call("read", "b", { detail: "2 lines" }),
        call("read", "c"),
    ]);
    assert.deepEqual(
        rows.map((row) => row.calls.map((entry) => entry.summary)),
        [["a"], ["b"], ["c"]],
    );
});

test("a background shell call does not merge with a foreground command", () => {
    const rows = ledgerRows([call("bash", "a"), call("bash", "b", { background: true })]);
    assert.equal(rows.length, 2);
});

test("a stretch of at most the fold limit keeps every row", () => {
    for (const count of [1, FOLD_LIMIT - 1, FOLD_LIMIT]) {
        const rows = alternating(count);
        const actual = foldRows(rows);
        assert.deepEqual(actual.head, rows);
        assert.equal(actual.hidden.length, 0);
        assert.equal(actual.tail.length, 0);
    }
});

test("a longer stretch keeps its first rows and its last and hides the rows between", () => {
    const rows = alternating(FOLD_LIMIT + 3);
    const actual = foldRows(rows);
    assert.deepEqual(actual.head, rows.slice(0, FOLD_HEAD));
    assert.deepEqual(actual.tail, [rows.at(-1)]);
    assert.equal(actual.hidden.length, rows.length - FOLD_HEAD - 1);
    assert.deepEqual([...actual.head, ...actual.hidden, ...actual.tail], rows);
});

test("a fold line counts the hidden calls and tallies them by kind", () => {
    const hidden = ledgerRows([
        call("read", "a"),
        call("read", "b"),
        call("bash", "x"),
        call("read", "c"),
    ]);
    const actual = plain(foldLine(theme(), hidden, 100));
    assert.equal(actual, "… 4 more actions (3 files, 1 command) …");
});

test("a fold line counts a merged row's calls, is singular for one and reports failures", () => {
    const failed = ledgerRows([{ ...call("bash", "x"), status: "failed" }]);
    const actual = plain(foldLine(theme(), failed, 100));
    assert.match(actual, /^… 1 more action \(1 command: .*1 failed.*\) …$/);
});

test("a fold line stays within its width", () => {
    const hidden = alternating(6);
    assert.ok(visibleWidth(foldLine(theme(), hidden, 18)) <= 18);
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
