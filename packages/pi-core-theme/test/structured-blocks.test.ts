import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { config, setConfig } from "../src/config/config.ts";
import type { LuneToolBlock } from "@lune_99/pi-lune-extensions-core/theme";
import { renderBlocks } from "../src/renderer/blocks.ts";
import { singleLine } from "../src/renderer/tool/summary.ts";

function themeFixture() {
    initTheme("dark");
    const theme = getThemeByName("dark");
    assert.ok(theme);
    return theme;
}

const plain = (lines: readonly string[]) => lines.map(stripVTControlCharacters);

// An identity theme keeps this rendering pure and in-process: every slot returns its text
// unchanged, so assertions read exactly what the renderer emits without terminal colors.
function identityTheme(): Theme {
    return {
        name: "identity",
        colors: { text: "#ffffff" },
        fg: (_tone: string, text: string) => text,
        style: (text: string) => text,
    } as unknown as Theme;
}

test("structured fields and answers keep their value columns on continuation lines", () => {
    const theme = themeFixture();
    const rendered = renderBlocks(
        theme,
        [
            {
                kind: "fields",
                items: [
                    { label: "File", value: "alpha beta gamma" },
                    { label: "ID", value: "23" },
                ],
            },
            { kind: "section", title: "review" },
            { kind: "qa", items: [{ question: "Ready?", answer: "first second third" }] },
        ],
        16,
    );

    const expected = [
        "File  alpha beta",
        "      gamma",
        "ID    23",
        "",
        "REVIEW ─────────",
        "Ready?",
        "  › first second",
        "    third",
    ];
    const actual = plain(rendered.lines);
    assert.deepEqual(actual, expected);
    assert.equal(rendered.truncated, false);
});

test("escaped labels, titles and headers render as clean single-line text", () => {
    const theme = identityTheme();
    // Model-controlled slots previously carried OSC 52, CSI 2J and a newline straight into the TUI.
    const escaped = "build\n\x1b]52;c;YWJj\x07\x1b[2Jtail";

    const actual = renderBlocks(
        theme,
        [
            { kind: "meta", items: [{ label: escaped, value: escaped }] },
            { kind: "section", title: escaped },
            { kind: "fields", items: [{ label: escaped, value: "23" }] },
            { kind: "qa", items: [{ header: escaped, question: "Ready?", answer: "yes" }] },
        ],
        80,
    );

    const output = actual.lines.join("\n");
    assert.doesNotMatch(output, /\x1b/);
    assert.doesNotMatch(output, /\x07/);
    assert.doesNotMatch(output, /\]52|\[2J|YWJj/);
    for (const line of actual.lines) assert.doesNotMatch(line, /[\r\n\t]/, JSON.stringify(line));

    assert.ok(actual.lines.includes("build tail build tail"), "the meta label and value");
    assert.ok(
        actual.lines.some((line) => line.startsWith("BUILD TAIL ")),
        "the section title",
    );
    assert.ok(actual.lines.includes("build tail  23"), "the field label");
    assert.ok(actual.lines.includes("build tail · Ready?"), "the QA header");
    assert.equal(actual.truncated, false);
});

test("singleLine removes complete SGR and OSC sequences, not just their leading bytes", () => {
    const escaped = "build \x1b[31mred\x1b[0m\nnext\x1b]8;;https://example.com\x07link\x1b]8;;\x07";

    const actual = singleLine(escaped);

    assert.equal(actual, "build red nextlink");
    assert.doesNotMatch(actual, /\x1b|\[31m|\[0m|\]8/);
    assert.equal(singleLine("done\x1b[0m"), "done");
});

test("malformed block fields and item arrays never throw and keep valid siblings", () => {
    const theme = identityTheme();
    const blocks = [
        null,
        { kind: "meta", items: "not-an-array" },
        { kind: "meta", items: [null, { label: 42, value: "x" }, { label: "Mode", value: 42 }] },
        { kind: "section", title: 42 },
        { kind: "fields", items: "not-an-array" },
        { kind: "fields", items: [{ label: 42, value: "x" }] },
        { kind: "qa", items: [null, { header: 7, question: 42, answer: 9 }] },
        { kind: "text", text: 7 },
        { kind: "meta", items: [{ label: "Stage", value: "recap" }] },
        { kind: "text", text: "valid sibling" },
    ] as unknown as LuneToolBlock[];

    const rendered = renderBlocks(theme, blocks, 40);

    assert.ok(rendered.lines.includes("Stage recap"), "a valid meta block still renders");
    assert.ok(rendered.lines.includes("valid sibling"), "a valid text block still renders");
    assert.doesNotMatch(rendered.lines.join("\n"), /\x1b/);
});

test("non-finite and negative block limits use the default cap while zero caps at zero", () => {
    const theme = identityTheme();
    const text = "one\ntwo\nthree\nfour";

    for (const maxLines of [Number.NaN, -5, Number.POSITIVE_INFINITY]) {
        const rendered = renderBlocks(theme, [{ kind: "text", text, maxLines }], 24, {
            defaultMaxLines: 3,
        });
        const expected = ["one", "two", "three"];
        const actual = rendered.lines;
        assert.deepEqual(actual, expected, `maxLines ${maxLines} uses the default cap`);
        assert.equal(rendered.truncated, true);
    }

    const zero = renderBlocks(
        theme,
        [
            { kind: "text", text: "hidden\ncontent", maxLines: 0 },
            { kind: "section", title: "after" },
        ],
        24,
        { defaultMaxLines: 3 },
    );
    assert.ok(!zero.lines.join("\n").includes("hidden"), "a zero cap hides the block");
    assert.ok(
        zero.lines.some((line) => line.startsWith("AFTER ")),
        "later blocks still render",
    );
    assert.equal(zero.truncated, true);
});

test("block limits override caller limits, and uncapped blocks use the configured limit", (t) => {
    const theme = themeFixture();
    const previous = { ...config };
    setConfig({ ...config, expandedOutputMaxLines: 2 });
    t.after(() => setConfig(previous));

    const markdown = renderBlocks(
        theme,
        [{ kind: "markdown", text: "first  \nsecond  \nthird" }],
        24,
    );
    const preferred = renderBlocks(
        theme,
        [
            { kind: "text", text: "first\nsecond\nthird", maxLines: 1 },
            { kind: "text", text: "fourth\nfifth\nsixth" },
        ],
        24,
        { defaultMaxLines: 3 },
    );

    const expectedMarkdown = ["first", "second"];
    const actualMarkdown = plain(markdown.lines).map((row) => row.trimEnd());
    assert.deepEqual(actualMarkdown, expectedMarkdown);
    assert.equal(markdown.truncated, true);
    const expectedText = ["first", "fourth", "fifth", "sixth"];
    const actualText = plain(preferred.lines);
    assert.deepEqual(actualText, expectedText);
    assert.equal(preferred.truncated, true);
});
