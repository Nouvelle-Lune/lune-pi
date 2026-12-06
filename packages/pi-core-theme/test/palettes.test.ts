import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Value } from "typebox/value";
import { createPalette } from "../src/palette.ts";
import {
    type PaletteDefinition,
    isPaletteName,
    paletteAppearance,
    paletteNames,
    palettes,
} from "../src/palettes/index.ts";
import { stageColor, stageText, toolStage, type Stage } from "../src/ui/style.ts";
import { colorToHex } from "@earendil-works/pi-tui";
import { themeSchema } from "../src/settings.ts";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";

const expectedNames = [
    "pi-core-dark",
    "pi-core-light",
    "pi-core-aurora",
    "pi-core-eclipse",
    "pi-core-nebula",
    "pi-core-dawn",
    "pi-core-mist",
    "pi-core-claude-code",
    "pi-core-cursor",
    "pi-core-codex",
];
const literalColor = /^(#[0-9a-fA-F]{6}|\d{1,3}|)$/;

test("the registry exposes the ten Lune palettes in settings order", () => {
    const actual = [...paletteNames];
    assert.deepEqual(actual, expectedNames);
    for (const name of expectedNames) assert.ok(isPaletteName(name));
    for (const name of ["inherit", "dark", "", undefined, "toString"])
        assert.equal(isPaletteName(name), false);
});

for (const name of expectedNames as (keyof typeof palettes)[]) {
    test(`palette ${name} is a complete, self-consistent theme definition`, () => {
        const { label, description } = palettes[name];
        const definition: PaletteDefinition = palettes[name].definition;
        assert.ok(label && description);
        assert.equal(definition.name, name);
        assert.ok(["dark", "light"].includes(definition.appearance));
        assert.equal(paletteAppearance(name), definition.appearance);
        for (const key of ["bg", "text", "moon1", "moon2", "moon3", "moon4", "moon5"])
            assert.match(definition.vars[key] ?? "", /^#[0-9a-fA-F]{6}$/, `var ${key}`);
        for (const [token, value] of Object.entries(definition.colors)) {
            const resolved = definition.vars[value as string] ?? value;
            assert.match(String(resolved), literalColor, `color ${token} -> ${String(value)}`);
        }
        // A palette that remaps tokens must still define every token the base palette does.
        const expected = Object.keys(palettes["pi-core-dark"].definition.colors).sort();
        const actual = Object.keys(definition.colors).sort();
        assert.deepEqual(actual, expected);
    });

    test(`createPalette(${name}) names the theme and takes its appearance from the palette`, () => {
        const current = getThemeByName("dark")!;
        const theme = createPalette(name, current);
        assert.equal(theme.name, name);
        assert.equal(theme.appearance, palettes[name].definition.appearance);
    });
}

test("package.json lists exactly the palette files as Pi themes", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
        pi: { themes: string[] };
    };
    const expected = expectedNames.map((name) => `./src/palettes/${name}.json`);
    assert.deepEqual([...pkg.pi.themes].sort(), [...expected].sort());
});

test("the settings schema accepts inherit and every palette and rejects unknown names", () => {
    const base = Value.Default(themeSchema, {}) as Record<string, unknown>;
    for (const palette of ["inherit", ...expectedNames])
        assert.ok(Value.Check(themeSchema, { ...base, palette }), palette);
    for (const palette of ["lune-core-dark", "pi-core-", "", 3])
        assert.equal(Value.Check(themeSchema, { ...base, palette }), false, String(palette));
});

test("palette defaults to inherit and paletteBackground defaults to off", () => {
    const defaults = Value.Default(themeSchema, {}) as {
        palette: string;
        paletteBackground: boolean;
    };
    assert.equal(defaults.palette, "inherit");
    assert.equal(defaults.paletteBackground, false);
});

const STAGE_FALLBACKS = {
    thinking: "warning",
    search: "syntaxString",
    read: "syntaxFunction",
    edit: "syntaxKeyword",
} as const;

test("toolStage maps built-in tools by base name and leaves every other name unstaged", () => {
    const actual = ["read", "grep", "find", "ls", "edit", "write", "fs.read", "a.b.grep"].map(
        toolStage,
    );
    assert.deepEqual(actual, [
        "read",
        "search",
        "search",
        "search",
        "edit",
        "edit",
        "read",
        "search",
    ]);
    for (const name of ["bash", "codemode", "constructor", "toString", "__proto__", "", "read."])
        assert.equal(toolStage(name), undefined, name);
});

for (const name of ["pi-core-dark", "pi-core-light"] as const) {
    test(`stageColor uses the stage colors defined by ${name}`, () => {
        const theme = createPalette(name, getThemeByName("dark")!);
        const { vars } = palettes[name].definition;
        for (const stage of ["thinking", "search", "read", "edit"] as Stage[]) {
            const expected = vars[stage]!.toLowerCase();
            const actual = colorToHex(stageColor(theme, stage)).toLowerCase();
            assert.equal(actual, expected, stage);
            assert.ok(stageText(theme, stage, "x").includes("x"));
        }
    });
}

test("stageColor falls back to syntax and warning tokens without palette stage colors", () => {
    const builtin = getThemeByName("dark")!;
    for (const theme of [builtin, createPalette("pi-core-aurora", builtin)]) {
        for (const stage of Object.keys(STAGE_FALLBACKS) as Stage[]) {
            const expected = colorToHex(theme.colors[STAGE_FALLBACKS[stage]]);
            const actual = colorToHex(stageColor(theme, stage));
            assert.equal(actual, expected, `${theme.name} ${stage}`);
        }
    }
});
