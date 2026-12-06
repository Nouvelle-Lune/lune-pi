import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { Disclosure, openHint } from "../src/ui/disclosure.ts";
import {
    badge,
    hoverText,
    indexLabel,
    keyCap,
    paintRow,
    sectionLabel,
    stageBadge,
    stageColor,
    surface,
} from "../src/ui/style.ts";

function themeFixture() {
    initTheme("dark");
    return getThemeByName("dark")!;
}
const plain = stripVTControlCharacters;

test("badge is an uppercase label padded by one space on the raised surface", () => {
    const theme = themeFixture();
    const actual = badge(theme, "think");
    assert.equal(plain(actual), " THINK ");
    assert.equal(
        actual,
        theme.style(" THINK ", { fg: "text", bg: surface(theme, "surfaceRaised") }),
    );
});

test("stageBadge names the stage and badge layers choose the surface", () => {
    const theme = themeFixture();
    assert.equal(plain(stageBadge(theme, "edit")), " EDIT ");
    assert.equal(plain(stageBadge(theme, "search")), " SEARCH ");
    const color = stageColor(theme, "read");
    assert.equal(
        stageBadge(theme, "read", "surfaceActive"),
        theme.style(" READ ", { fg: color, bg: surface(theme, "surfaceActive") }),
    );
    assert.equal(
        stageBadge(theme, "read"),
        theme.style(" READ ", { fg: color, bg: surface(theme, "surfaceRaised") }),
    );
});

test("keyCap shows the key padded on the raised surface in body text", () => {
    const theme = themeFixture();
    const actual = keyCap(theme, "esc");
    assert.equal(plain(actual), " esc ");
    assert.equal(actual, theme.style(" esc ", { fg: "text", bg: surface(theme, "surfaceRaised") }));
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
