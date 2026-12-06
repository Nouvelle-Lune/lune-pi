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
import { Theme } from "@earendil-works/pi-coding-agent";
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

const ALL_STAGES: readonly Stage[] = ["thinking", "search", "read", "edit", "run", "agent"];
const REQUIRED_CHROME_AND_STAGE_VARS = [
    "bg",
    "text",
    "moon1",
    "moon2",
    "moon3",
    "moon4",
    "moon5",
    "surfaceRaised",
    "surfaceActive",
    "controlBorder",
    ...ALL_STAGES,
] as const;

function relativeLuminance(hex: string): number {
    const channels = [1, 3, 5].map((offset) => {
        const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

function contrastRatio(first: string, second: string): number {
    const a = relativeLuminance(first);
    const b = relativeLuminance(second);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

for (const name of expectedNames as (keyof typeof palettes)[]) {
    test(`palette ${name} is a complete, self-consistent theme definition`, () => {
        const { label, description } = palettes[name];
        const definition: PaletteDefinition = palettes[name].definition;
        assert.ok(label && description);
        assert.equal(definition.name, name);
        assert.ok(["dark", "light"].includes(definition.appearance));
        assert.equal(paletteAppearance(name), definition.appearance);
        for (const key of REQUIRED_CHROME_AND_STAGE_VARS)
            assert.match(definition.vars[key] ?? "", /^#[0-9a-fA-F]{6}$/, `var ${key}`);
        assert.equal(definition.colors.thinkingOff, "controlBorder");
        if (name === "pi-core-dark" || name === "pi-core-light")
            assert.equal(definition.colors.bashMode, "run");
        const stageHexes = ALL_STAGES.map((stage) => definition.vars[stage]!.toLowerCase());
        assert.equal(new Set(stageHexes).size, ALL_STAGES.length, "6 distinct stage hues");
        for (const stage of ALL_STAGES) {
            const ratio = contrastRatio(definition.vars.bg!, definition.vars[stage]!);
            assert.ok(ratio >= 4.5, `${name} ${stage} contrast ${ratio.toFixed(2)} >= 4.5`);
        }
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
    run: "bashMode",
    agent: "syntaxType",
} as const satisfies Record<Stage, string>;

test("toolStage maps built-in and Lune tools by base name across all stages and leaves unknown names unstaged", () => {
    const stagedTools: readonly [string, Stage][] = [
        ["read", "read"],
        ["memory_location", "read"],
        ["subagent_status", "read"],
        ["fs.read", "read"],
        ["grep", "search"],
        ["find", "search"],
        ["ls", "search"],
        ["brave_web_search", "search"],
        ["web_search", "search"],
        ["tool_search", "search"],
        ["a.b.grep", "search"],
        ["edit", "edit"],
        ["write", "edit"],
        ["note_write", "edit"],
        ["note_update", "edit"],
        ["note_retract", "edit"],
        ["bash", "run"],
        ["powershell", "run"],
        ["background_shell", "run"],
        ["kill_background_shell", "run"],
        ["codemode", "run"],
        ["ext.codemode", "run"],
        ["subagent_start", "agent"],
        ["subagent_send", "agent"],
        ["subagent_stop", "agent"],
        ["subagent_archive", "agent"],
        ["ask_user_questions", "agent"],
        ["withdraw_user_questions", "agent"],
        ["goal_complete", "agent"],
        ["goal_blocked", "agent"],
        ["goal_wait", "agent"],
        ["lune.goal_complete", "agent"],
    ];
    for (const [name, expected] of stagedTools) assert.equal(toolStage(name), expected, name);
    for (const name of ["mcp__server__tool", "constructor", "toString", "__proto__", "", "read."])
        assert.equal(toolStage(name), undefined, name);
});

for (const name of expectedNames as (keyof typeof palettes)[]) {
    test(`stageColor uses all six stage colors defined by ${name}`, () => {
        const theme = createPalette(name, getThemeByName("dark")!);
        const { vars } = palettes[name].definition;
        for (const stage of ALL_STAGES) {
            const expected = vars[stage]!.toLowerCase();
            const actual = colorToHex(stageColor(theme, stage)).toLowerCase();
            assert.equal(actual, expected, stage);
            assert.ok(stageText(theme, stage, "x").includes("x"));
        }
    });
}

test("stageColor falls back to semantic and syntax tokens on external themes without palette stage vars", () => {
    const dark = getThemeByName("dark")!;
    const light = getThemeByName("light")!;
    const fgColors = Object.fromEntries(
        Object.entries(dark.colors)
            .filter(([token]) => !token.endsWith("Bg"))
            .map(([token, color]) => [token, colorToHex(color)]),
    ) as ConstructorParameters<typeof Theme>[0];
    const bgColors = Object.fromEntries(
        Object.entries(dark.colors)
            .filter(([token]) => token.endsWith("Bg"))
            .map(([token, color]) => [token, colorToHex(color)]),
    ) as ConstructorParameters<typeof Theme>[1];
    const syntheticExternal = new Theme(
        {
            ...fgColors,
            warning: "#111111",
            syntaxString: "#222222",
            syntaxFunction: "#333333",
            syntaxKeyword: "#444444",
            bashMode: "#555555",
            syntaxType: "#666666",
        },
        bgColors,
        "truecolor",
        { name: "external-custom-theme", appearance: "dark" },
    );
    for (const theme of [dark, light, syntheticExternal]) {
        for (const stage of ALL_STAGES) {
            const fallbackToken = STAGE_FALLBACKS[stage] as keyof typeof theme.colors;
            const expected = colorToHex(theme.colors[fallbackToken]).toLowerCase();
            const actual = colorToHex(stageColor(theme, stage)).toLowerCase();
            assert.equal(actual, expected, `${theme.name} ${stage}`);
        }
    }
});
