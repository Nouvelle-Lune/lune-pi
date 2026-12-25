import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { turnTrace, type TraceStep, type TurnWork } from "../src/renderer/turn-trace.ts";
import { createPalette } from "../src/palette.ts";
import { moonlightColor, stageText, type Stage } from "../src/ui/style.ts";

function theme() {
    initTheme("dark");
    return getThemeByName("dark")!;
}
const plain = (text: string) => stripTerminalSequences(text);
const steps = (stage: Stage, count: number, failed = false): TraceStep[] =>
    Array.from({ length: count }, () => ({ stage, failed }));
const work = (calls: TraceStep[], extra: Partial<TurnWork> = {}): TurnWork => ({
    steps: calls,
    files: 0,
    ...extra,
});
const cells = (text: string) => plain(text).split("━").length - 1;

test("a trace groups calls by stage in the order stages first came, with failed ones last in red", () => {
    const paint = theme();
    const calls = [
        ...steps("read", 1),
        ...steps("run", 1, true),
        ...steps("edit", 1),
        ...steps("read", 1),
        ...steps("edit", 2),
    ];
    const actual = turnTrace(paint, work(calls), 80);
    const expected =
        stageText(paint, "read", "━━") + stageText(paint, "edit", "━━━") + paint.fg("error", "━");
    assert.ok(actual.startsWith(expected), JSON.stringify(actual));
});

test("a trace fills the width with a rule and sets the turn's totals flush right", () => {
    const actual = plain(
        turnTrace(
            theme(),
            work([...steps("read", 5), ...steps("run", 1, true)], {
                files: 2,
                lines: { added: 42, removed: 7 },
                elapsedMs: 72_000,
            }),
            80,
        ),
    );
    assert.equal(visibleWidth(actual), 80);
    assert.match(actual, /^━{6}─+ 6 calls · 2 files changed \+42 -7 · 1 failed · 1m 12s$/);
});

test("trace totals count one call and one file in the singular, and leave out what is unknown", () => {
    const actual = plain(turnTrace(theme(), work(steps("edit", 1), { files: 1 }), 60));
    assert.match(actual, /^━─+ 1 call · 1 file changed$/);
});

test("a long turn scales its trace down to about 40 cells and keeps every segment", () => {
    const calls = [...steps("read", 200), ...steps("edit", 1), ...steps("run", 1, true)];
    const paint = theme();
    const actual = turnTrace(paint, work(calls), 120);
    assert.ok(cells(actual) >= 40 && cells(actual) <= 42, `${cells(actual)} cells`);
    assert.ok(actual.includes(stageText(paint, "edit", "━")), "one call keeps a cell");
    assert.ok(actual.includes(paint.fg("error", "━")), "the failure keeps a cell");
});

test("a trace scales to the room its totals leave", () => {
    const actual = plain(turnTrace(theme(), work(steps("read", 30)), 20));
    const totals = " 30 calls";
    assert.ok(actual.endsWith(totals), actual);
    assert.equal(visibleWidth(actual), 20);
    assert.equal(cells(actual), 20 - totals.length);
});

test("a row too narrow for the trace tells the totals alone, and too narrow for those nothing", () => {
    // Three segments keep a cell each, which the totals leave no room for here.
    const calls = [...steps("read", 1), ...steps("run", 1), ...steps("edit", 1)];
    const totals = "3 calls";
    assert.equal(plain(turnTrace(theme(), work(calls), totals.length + 2)), ` ${totals}`);
    assert.equal(turnTrace(theme(), work(calls), totals.length), "");
});

test("a loaded skill's cell is lit in full moonlight and a failed one is red", () => {
    const paint = createPalette("pi-core-dark", theme());
    const calls: TraceStep[] = [
        { stage: "skill", failed: false },
        { stage: "skill", failed: true },
    ];
    const actual = turnTrace(paint, work(calls), 80);
    const expected = paint.style("━", { fg: moonlightColor(paint) }) + paint.fg("error", "━");
    assert.ok(actual.startsWith(expected), JSON.stringify(actual));
    assert.match(plain(actual), /2 calls · 1 failed$/);
});
