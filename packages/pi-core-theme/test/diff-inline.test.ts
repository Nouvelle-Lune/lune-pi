import assert from "node:assert/strict";
import { test } from "node:test";
import { buildInlineHighlightMap, buildSplitRows } from "../src/renderer/tool/diff/diff-inline.ts";
import { parseDiff } from "../src/renderer/tool/diff/diff-parse.ts";

/** The highlighted text on each side of a one-line replacement. */
function highlighted(before: string, after: string) {
    const rows = buildSplitRows(parseDiff(`-1|${before}\n+1|${after}`).entries);
    const highlights = buildInlineHighlightMap(rows);
    const texts = (line: (typeof rows)[number]["left"]) =>
        (highlights.get(line!) ?? []).map(({ start, end }) => line!.content.slice(start, end));
    return { removed: texts(rows[0]!.left), added: texts(rows[0]!.right) };
}

// Each pair shares leading code units or code points, so a finer comparison would split one of them.
for (const [name, before, after] of [
    ["an emoji", "😀", "😁"],
    ["a supplementary-plane ideograph", "𠮷", "𠮶"],
    ["a skin-toned emoji", "👍🏻", "👍🏽"],
    ["a joined emoji", "👨‍👩‍👧", "👨‍👩‍👦"],
    ["a flag", "🇩🇪", "🇫🇷"],
] as const) {
    test(`replacing ${name} highlights the whole grapheme on both sides`, () => {
        const actual = highlighted(`say(${before});`, `say(${after});`);
        const expected = { removed: [before], added: [after] };
        assert.deepEqual(actual, expected);
    });
}

test("renaming within ordinary code highlights whole words", () => {
    const actual = highlighted("const userName = load(id);", "const userNode = load(id);");
    const expected = { removed: ["userName"], added: ["userNode"] };
    assert.deepEqual(actual, expected);
});
