import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { Disclosure, openHint } from "../src/ui/disclosure.ts";
import { CallList } from "../src/ui/call-list.ts";
import { createPalette } from "../src/palette.ts";
import { palettes } from "../src/palettes/index.ts";
import { colorToHex } from "@earendil-works/pi-tui";
import {
    badge,
    hoverText,
    indexLabel,
    inkColor,
    inkText,
    keyLabel,
    paintRow,
    sectionLabel,
    stageBadge,
    stageColor,
    stageText,
    statusMark,
    surface,
} from "../src/ui/style.ts";

function themeFixture() {
    initTheme("dark");
    return getThemeByName("dark")!;
}
const plain = stripVTControlCharacters;
// SGR background codes: 40-47, 48;..., 100-107.
const ANY_BG = /\x1b\[(?:4[0-8]|10[0-7])[;m]/;

test("badge is an uppercase label without padding or background", () => {
    const theme = themeFixture();
    const actual = badge(theme, "think");
    assert.equal(plain(actual), "THINK");
    assert.equal(actual, theme.style("THINK", { fg: "text" }));
    assert.doesNotMatch(actual, ANY_BG);
});

test("stageBadge names the stage in its stage color without padding or background", () => {
    const theme = themeFixture();
    assert.equal(plain(stageBadge(theme, "edit")), "EDIT");
    assert.equal(plain(stageBadge(theme, "search")), "SEARCH");
    const actual = stageBadge(theme, "read");
    const expected = theme.style("READ", { fg: stageColor(theme, "read") });
    assert.equal(actual, expected);
    assert.doesNotMatch(actual, ANY_BG);
});

test("keyLabel shows the key as unpadded body text without a background", () => {
    const theme = themeFixture();
    const actual = keyLabel(theme, "esc");
    assert.equal(plain(actual), "esc");
    assert.equal(actual, theme.fg("text", "esc"));
    assert.doesNotMatch(actual, ANY_BG);
});

test("indexLabel uppercases parts and joins them with a slash", () => {
    const theme = themeFixture();
    assert.equal(plain(indexLabel(theme, ["lune", "context"])), "LUNE / CONTEXT");
    assert.equal(plain(indexLabel(theme, ["output"])), "OUTPUT");
});

test("sectionLabel fills the rest of the row with a rule and omits it without room", () => {
    const theme = themeFixture();
    const ruled = plain(sectionLabel(theme, "input", 20));
    assert.equal(ruled, `INPUT ${"─".repeat(14)}`);
    assert.equal(visibleWidth(ruled), 20);
    assert.equal(plain(sectionLabel(theme, "input")), "INPUT");
    assert.equal(plain(sectionLabel(theme, "input", 5)), "INPUT");
});

test("sectionLabel fills wide labels by their visible width and clips one that overflows", () => {
    const theme = themeFixture();

    const actual = plain(sectionLabel(theme, "输入输出", 20));
    const expected = `输入输出 ${"─".repeat(20 - 8 - 1)}`;
    assert.equal(actual, expected);
    assert.equal(visibleWidth(actual), 20);

    const clipped = visibleWidth(plain(sectionLabel(theme, "输入输出", 7)));
    assert.ok(clipped <= 7, `a wide label clips to the width, got ${clipped}`);
});

test("hoverText is body text on the active surface, not an accent", () => {
    const theme = themeFixture();
    const actual = hoverText(theme, "[+] more");
    assert.equal(
        actual,
        theme.style("[+] more", { fg: "text", bg: surface(theme, "surfaceActive") }),
    );
    assert.notEqual(actual, theme.fg("accent", "[+] more"));
});

test("paintRow keeps its background after inner resets and releases it at the end", () => {
    const theme = themeFixture();
    const inner = `a${theme.fg("accent", "b")}c`;
    const actual = paintRow(theme, inner, "selectedBg");
    const code = theme.getBgAnsi("selectedBg");
    assert.ok(actual.startsWith(code));
    assert.ok(actual.endsWith("\x1b[49m"));
    assert.equal(plain(actual), "abc");
    // Every reset inside the row is followed by the background again.
    for (const match of actual.matchAll(/\x1b\[(?:0|49)?m/g)) {
        const rest = actual.slice(match.index + match[0].length);
        if (rest === "") continue;
        assert.ok(rest.startsWith(code), `Background restored after ${JSON.stringify(match[0])}`);
    }
});

test("an open hint reads [-] less, is dim and records no click target", () => {
    const theme = themeFixture();
    const hint = openHint(theme, 40, "lead");
    assert.equal(plain(hint), "lead · [-] less");
    assert.ok(hint.endsWith(theme.fg("dim", "[-] less")));
});

test("a collapsed disclosure hint is clickable and hover repaints it on the active surface", () => {
    const theme = themeFixture();
    const disclosure = new Disclosure();
    const resting = disclosure.render(theme, 40, 3, false);
    const hovered = disclosure.render(theme, 40, 3, true);
    assert.equal(plain(resting), "[+] more");
    assert.equal(resting, theme.fg("dim", "[+] more"));
    assert.equal(hovered, hoverText(theme, "[+] more"));
    const at = (x: number, y: number) => ({ type: "press", button: "left", x, y }) as TuiMouseEvent;
    assert.equal(disclosure.contains(at(0, 3)), true);
    assert.equal(disclosure.contains(at(7, 3)), true);
    assert.equal(disclosure.contains(at(8, 3)), false);
    assert.equal(disclosure.contains(at(0, 4)), false);
});

test("right-aligned disclosure flushes the hint right with whitespace and hits only the hint columns", () => {
    const theme = themeFixture();
    const disclosure = new Disclosure();
    const resting = disclosure.render(theme, 40, 2, false, "lead", undefined, "right");
    const hovered = disclosure.render(theme, 40, 2, true, "lead", undefined, "right");
    assert.equal(visibleWidth(resting), 40);
    assert.equal(plain(resting), `lead${" ".repeat(40 - 4 - 8)}[+] more`);
    assert.ok(!plain(resting).includes("·"));
    assert.ok(hovered.endsWith(hoverText(theme, "[+] more")));
    const at = (x: number, y: number) => ({ type: "press", button: "left", x, y }) as TuiMouseEvent;
    assert.equal(disclosure.contains(at(10, 2)), false);
    assert.equal(disclosure.contains(at(31, 2)), false);
    assert.equal(disclosure.contains(at(32, 2)), true);
    assert.equal(disclosure.contains(at(39, 2)), true);
    assert.equal(disclosure.contains(at(40, 2)), false);

    // Tight width falls back to inline when room < 2-col gap, and truncates lead in right mode first.
    const tight = plain(disclosure.render(theme, 15, 2, false, "long-lead", undefined, "right"));
    assert.equal(tight, "long…  [+] more");
    const tiny = plain(disclosure.render(theme, 9, 2, false, "lead", undefined, "right"));
    assert.equal(tiny, "[+] more");

    const opened = openHint(theme, 30, "lead", undefined, "right");
    assert.equal(visibleWidth(opened), 30);
    assert.equal(plain(opened), `lead${" ".repeat(30 - 4 - 8)}[-] less`);
    assert.ok(opened.endsWith(theme.fg("dim", "[-] less")));
});

test("inkColor and inkText use the palette ink var when defined and fall back to text otherwise", () => {
    const builtin = themeFixture();
    const darkPalette = createPalette("pi-core-dark", builtin);
    const auroraPalette = createPalette("pi-core-aurora", builtin);
    assert.equal(
        colorToHex(inkColor(darkPalette)).toLowerCase(),
        palettes["pi-core-dark"].definition.vars.ink!.toLowerCase(),
    );
    assert.equal(
        inkText(darkPalette, "L U N E"),
        darkPalette.style("L U N E", { fg: inkColor(darkPalette) }),
    );
    assert.equal(
        colorToHex(inkColor(auroraPalette)).toLowerCase(),
        colorToHex(auroraPalette.colors.text).toLowerCase(),
    );
    assert.equal(
        colorToHex(inkColor(builtin)).toLowerCase(),
        colorToHex(builtin.colors.text).toLowerCase(),
    );
});

test("statusMark renders semantic marks for waiting, failed, cancelled and done", () => {
    const theme = themeFixture();
    assert.equal(statusMark("waiting", theme), theme.fg("warning", "?"));
    assert.equal(statusMark("failed", theme), theme.fg("error", "●"));
    assert.equal(statusMark("cancelled", theme), theme.fg("dim", "○"));
    assert.equal(statusMark("done", theme), theme.fg("success", "●"));
});

test("CallList.renderHeader colors staged group labels with their stage color and generic labels with toolTitle", () => {
    const builtin = themeFixture();
    for (const theme of [builtin, createPalette("pi-core-dark", builtin)]) {
        const list = new CallList();
        const bashHeader = list.renderHeader(theme, 80, "bash", ["done", "done"], false, false);
        const readHeader = list.renderHeader(theme, 80, "read", ["running"], false, false);
        const codemodeHeader = list.renderHeader(theme, 80, "codemode", ["waiting"], true, false);
        const genericHeader = list.renderHeader(theme, 80, "tools", ["done", "done"], false, false);
        assert.ok(bashHeader.includes(theme.bold(stageText(theme, "run", "bash"))));
        assert.ok(readHeader.includes(theme.bold(stageText(theme, "read", "read"))));
        assert.ok(codemodeHeader.includes(theme.bold(stageText(theme, "run", "codemode"))));
        assert.ok(codemodeHeader.includes(theme.fg("warning", "?")));
        assert.ok(genericHeader.includes(theme.bold(theme.fg("toolTitle", "tools"))));
    }
});
