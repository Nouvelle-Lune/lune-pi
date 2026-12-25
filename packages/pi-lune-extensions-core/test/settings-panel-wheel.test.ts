import assert from "node:assert/strict";
import { describe, test, type TestContext } from "node:test";
import { Type } from "typebox";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { parseColor, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { openSettingsPanel } from "../src/panel/tui.ts";
import { registerSettingsSection } from "../src/panel/host.ts";
import {
    createSettingsMenuField,
    type SettingsChoice,
    type SettingsChoiceSource,
    type SettingsPanelField,
    type SettingsPanelSchema,
    type SettingsSection,
} from "../src/panel/section.ts";
import { fixture, keys, PanelUi } from "./harness/settings-panel.ts";
import { globals, NAMES, removeThemeGlobals, rows } from "./theme/harness.ts";

const up = "\x1b[A";

/**
 * Carries what the wheel asks of a theme. The selected chip is inverse, which is shown here as
 * `[value]`; the same columns are taken, so layout is unaffected.
 */
const theme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
    style: (text: string, style: { inverse?: boolean }) =>
        style.inverse ? `[${text.slice(1, -1)}]` : text,
    colors: {
        accent: parseColor("#8899ff"),
        border: parseColor("#444444"),
        dim: parseColor("#555555"),
    },
} as unknown as Theme;

/** Publishes a theme renderer the way Lune Theme does; `narrative` is what offers `renderVoice`. */
function publishRenderer({ narrative = true } = {}): void {
    globals[Symbol.for(NAMES.renderer)] = {
        version: 1,
        renderActivity: () => rows(),
        ...(narrative && { renderVoice: () => rows() }),
        tokens: () => ({
            inkText: (text: string) => text,
            inkColor: () => parseColor("#ffffff"),
            controlBorderColor: () => parseColor("#777777"),
            surface: () => "",
            // A painted row is a blocked chip or the input, shown as `<value>`.
            paintRow: (line: string) => line.replace(/^ (.*) $/s, "<$1>"),
        }),
    };
}

const WIDE = 120;
const NARROW = 60;
// Blank row, sections and path come before the wheel; a blank row and the hints follow it.
const HEAD_ROWS = 3;
const FOOT_ROWS = 2;

const screen = (ui: PanelUi, width = WIDE) =>
    ui.panel!.render(width).map((line) => stripTerminalSequences(line).trimEnd());
const sectionRow = (ui: PanelUi, width = WIDE) => screen(ui, width)[1]!;
const pathRow = (ui: PanelUi, width = WIDE) => screen(ui, width)[2]!;
const selectedIndex = (ui: PanelUi, width = WIDE) =>
    screen(ui, width).findIndex((line) => /\[.*\]|<.*>/.test(line));
const selectedRow = (ui: PanelUi, width = WIDE) => screen(ui, width)[selectedIndex(ui, width)]!;
const rowBelowSelected = (ui: PanelUi, width = WIDE) =>
    screen(ui, width)[selectedIndex(ui, width) + 1]!;
/** The row of a setting: its name, what stands on the axis, then the value. */
const rowOf = (ui: PanelUi, name: string, width = WIDE) =>
    screen(ui, width)
        .slice(HEAD_ROWS)
        .find((line) => new RegExp(`(^| )${name} ([•·→]| ) +\\S`).test(line));
const press = (ui: PanelUi, ...inputs: string[]) => inputs.forEach((input) => ui.press(input));
const count = (text: string, part: string) => text.split(part).length - 1;

/** A field backed by one in-memory value per scope. */
function field(id: string, extra: Partial<SettingsPanelField> = {}): SettingsPanelField {
    return {
        id,
        label: id,
        schema: Type.String() as SettingsPanelSchema,
        scopes: ["global", "project"],
        inspect: () => ({
            defaultValue: "value",
            globalValue: undefined,
            projectValue: undefined,
            value: "value",
            source: "default",
        }),
        set: async () => {},
        reset: async () => {},
        ...extra,
    };
}

function stored(id: string, value: unknown, extra: Partial<SettingsPanelField> = {}) {
    return field(id, {
        inspect: () => ({
            defaultValue: "value",
            globalValue: value,
            projectValue: undefined,
            value,
            source: "global",
        }),
        ...extra,
    });
}

function menu(id: string, fields: SettingsPanelField[], extra: object = {}) {
    return createSettingsMenuField({
        id,
        label: id,
        scopes: ["global", "project"],
        menu: () => ({ fields, ...extra }),
    });
}

function section(
    id: string,
    fields: SettingsPanelField[],
    extra: Partial<SettingsSection> = {},
): SettingsSection {
    return {
        id,
        label: id,
        fields,
        scopes: ["global", "project"],
        subscribe: () => () => {},
        reload: async () => {},
        ...extra,
    };
}

function open(t: TestContext, ...sections: SettingsSection[]): PanelUi {
    const ui = new PanelUi(theme);
    const ctx = { mode: "tui", hasUI: true, cwd: "/unused", ui } as unknown as ExtensionContext;
    const releases = sections.map((entry) => registerSettingsSection(ui, entry));
    void openSettingsPanel(ctx, { section: sections[0]?.id });
    t.after(() => {
        ui.panel?.dispose?.();
        releases.forEach((release) => release());
    });
    return ui;
}

const alphaBeta: SettingsChoice[] = [
    { value: "a", label: "Alpha" },
    { value: "value", label: "Beta" },
];

async function openChoices(
    t: TestContext,
    source: Partial<SettingsChoiceSource> = {},
    extra: Partial<SettingsPanelField> = {},
): Promise<PanelUi> {
    const pick = field("Pick", {
        choiceSource: { load: () => alphaBeta, ...source },
        ...extra,
    });
    const ui = open(t, section("Sample", [pick]));
    press(ui, keys.enter);
    await ui.waitFor(() => screen(ui).some((line) => line.includes("Type to search")));
    return ui;
}

const GROUP_SIZE = 6;
const grouped = () =>
    ["a", "b", "c"].flatMap((group) =>
        Array.from({ length: GROUP_SIZE }, (_, index) =>
            field(`${group}${index + 1}`, { group: `Group ${group}` }),
        ),
    );

const numberField = () =>
    field("Number", { editor: "number", schema: Type.Integer() as SettingsPanelSchema });

const numbered = (amount: number) =>
    Array.from({ length: amount }, (_, index) => field(`s${String(index + 1).padStart(2, "0")}`));

// The renderer lives on globalThis and the registry is shared, so these run one at a time.
describe("settings wheel", { concurrency: false, timeout: 20000 }, () => {
    test("the wheel needs a renderer with renderVoice and follows it while open", (t) => {
        t.after(removeThemeGlobals);
        const ui = open(t, section("Sample", [field("One")]));
        const expectedPlain = screen(ui);
        assert.equal(selectedIndex(ui), -1);

        publishRenderer({ narrative: false });
        const actualWithoutVoice = screen(ui);
        assert.deepEqual(actualWithoutVoice, expectedPlain);

        publishRenderer();
        assert.match(selectedRow(ui), / One {3}\[value\]$/);

        removeThemeGlobals();
        const actualAfterRemoval = screen(ui);
        assert.deepEqual(actualAfterRemoval, expectedPlain);
    });

    test("the selected setting keeps its row while the others turn past it", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const fields = numbered(30);
        const ui = open(t, section("Sample", fields));
        const expectedRow = selectedIndex(ui);
        const expectedHeight = screen(ui).length;

        for (let step = 1; step <= 20; step++) {
            press(ui, keys.down);
            assert.equal(selectedIndex(ui), expectedRow);
            assert.equal(screen(ui).length, expectedHeight);
            assert.match(selectedRow(ui), new RegExp(` ${fields[step]!.label} +\\[`));
            assert.match(
                // A blank row sets the selected one apart from those above it.
                screen(ui)[expectedRow - 2]!,
                new RegExp(` ${fields[step - 1]!.label} +value`),
            );
        }
    });

    test("sections turn sideways and Tab brings the next one to the axis", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(
            t,
            section("Alpha", [field("One")]),
            section("Bravo", [field("Two")]),
            section("Delta", [field("Three")]),
        );
        const columns = () =>
            ["Alpha", "Bravo", "Delta"].map((name) => sectionRow(ui).indexOf(name));
        const [alpha, bravo, delta] = columns();
        const axis = alpha!;
        assert.ok(delta! < axis && axis < bravo!, sectionRow(ui));

        press(ui, keys.tab);
        assert.equal(columns()[1], axis);
        press(ui, keys.tab);
        assert.equal(columns()[2], axis);
        press(ui, keys.tab);
        assert.equal(columns()[0], axis);
    });

    for (const names of [
        ["Alpha", "Bravo"],
        ["Alpha", "Bravo", "Delta"],
    ]) {
        test(`each of ${names.length} sections is shown once`, (t) => {
            t.after(removeThemeGlobals);
            publishRenderer();
            const ui = open(t, ...names.map((name) => section(name, [field(`in ${name}`)])));

            for (const name of names) assert.equal(count(sectionRow(ui), name), 1);
        });
    }

    test("the scope stands flush right", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(t, section("Sample", [field("One")]));
        const rightMargin = 2;

        assert.match(sectionRow(ui), /Global$/);
        assert.equal(sectionRow(ui).length, WIDE - rightMargin);
        press(ui, keys.scope);
        assert.match(sectionRow(ui), /Project$/);
        assert.equal(sectionRow(ui).length, WIDE - rightMargin);
    });

    test("an unavailable section is marked among the sections", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(
            t,
            section("Alpha", [field("One")]),
            section("Broken", [], { unavailable: "disk gone" }),
        );

        assert.match(sectionRow(ui), /✕ Broken/);
        assert.doesNotMatch(sectionRow(ui), /✕ Alpha/);
    });

    test("global scope marks the values that differ from the defaults until they are reset", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const { manager, ctx, ui } = await fixture(t, { theme });
        await manager.set("enabled", false, { scope: "global" });
        await manager.set("count", 5, { scope: "global" });
        // Stored, but the same as what a reset would leave.
        await manager.set("caption", "default", { scope: "global" });
        const opening = openSettingsPanel(ctx);

        assert.match(rowOf(ui, "enabled") ?? "", /enabled • /);
        assert.match(rowOf(ui, "Count") ?? "", /Count • /);
        assert.doesNotMatch(rowOf(ui, "density") ?? "", /•/);
        assert.doesNotMatch(rowOf(ui, "caption") ?? "", /•/);

        await ui.save(keys.reset);
        assert.doesNotMatch(rowOf(ui, "enabled") ?? "", /•/);
        assert.match(rowOf(ui, "Count") ?? "", /Count • /);
        press(ui, keys.escape);
        await opening;
    });

    test("project scope marks only overrides that differ from global", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const { manager, ctx, ui } = await fixture(t, { theme });
        await manager.set("count", 5, { scope: "global" });
        await manager.set("density", "full", { scope: "global" });
        await manager.set("density", "full", { scope: "project" });
        await manager.set("caption", "local", { scope: "project" });
        const opening = openSettingsPanel(ctx, { scope: "project" });

        assert.match(rowOf(ui, "caption") ?? "", /caption • /);
        assert.doesNotMatch(rowOf(ui, "Count") ?? "", /•/);
        assert.doesNotMatch(rowOf(ui, "density") ?? "", /•/);

        press(ui, keys.down, keys.down, keys.down);
        await ui.save(keys.reset);
        assert.doesNotMatch(rowOf(ui, "caption") ?? "", /•/);
        press(ui, keys.escape);
        await opening;
    });

    test("the group and place of the selected setting stand at the left", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const total = grouped().length;
        const ui = open(t, section("Sample", grouped()));

        press(ui, keys.down, keys.down);
        assert.match(selectedRow(ui), /^ +Group a +a3 /);
        assert.match(rowBelowSelected(ui), new RegExp(`^ +3 of ${total}$`));

        for (let step = 0; step < GROUP_SIZE; step++) press(ui, keys.down);
        assert.match(selectedRow(ui), /^ +Group b +b3 /);
        assert.match(rowBelowSelected(ui), new RegExp(`^ +${GROUP_SIZE + 3} of ${total}$`));
    });

    const longName = "A setting name that is far too long for the room beside the axis";

    test("a long name on the page moves the group to the row of the place", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const fields = [field("b"), field(longName)].map((one) => ({ ...one, group: "Style" }));
        const ui = open(t, section("Sample", fields));

        assert.doesNotMatch(selectedRow(ui), /Style/);
        assert.match(rowBelowSelected(ui), /^ +Style +1 of 2$/);
    });

    test("a choice list of a long-named setting tells the place beside the search", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = await openChoices(t, {}, { label: longName });
        const total = alphaBeta.length;
        assert.match(rowBelowSelected(ui), new RegExp(`^ +Type to search +${total} of ${total}$`));

        press(ui, up);

        assert.match(rowBelowSelected(ui), new RegExp(`^ +Type to search +1 of ${total}$`));
    });

    test("a narrow panel tells the group and place under the sections", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(t, section("Sample", grouped()));

        press(ui, keys.down, keys.down);

        const actual = pathRow(ui, NARROW);
        assert.match(actual, new RegExp(`Group a +3 of ${grouped().length}$`));
        assert.doesNotMatch(selectedRow(ui, NARROW), /Group/);
    });

    test("a page with one setting has no place to tell", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(t, section("Sample", [field("One")]));

        for (const width of [WIDE, NARROW])
            assert.doesNotMatch(screen(ui, width).join("\n"), /\d of \d/);
    });

    test("static choices have one dot each under the value, the current one filled", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const choices = ["x", "value", "z"].map((value) => ({ value, label: value }));
        const ui = open(t, section("Sample", [field("One", { choices }), field("Two")]));

        // The place of the setting shares this row.
        const actual = rowBelowSelected(ui)
            .replace(/^.*\d of \d/, "")
            .trim();
        const expected = choices.map(({ value }) => (value === "value" ? "●" : "·")).join(" ");
        assert.equal(actual, expected);

        press(ui, keys.down);
        assert.doesNotMatch(rowBelowSelected(ui), /[●·]/);
    });

    test("nested menus are named under the section and Escape goes back", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const deep = menu("Deep", [field("Leaf")]);
        const ui = open(t, section("Sample", [menu("Agents", [deep]), field("Other")]));
        assert.match(selectedRow(ui), /Agents → +\[/);
        assert.equal(pathRow(ui), "");

        press(ui, keys.enter);
        assert.equal(pathRow(ui).trim(), "Agents");
        assert.match(selectedRow(ui), /Deep → /);
        press(ui, keys.enter);
        assert.equal(pathRow(ui).trim(), "Agents › Deep");
        assert.match(sectionRow(ui), /Sample/);
        press(ui, keys.escape);
        assert.equal(pathRow(ui).trim(), "Agents");
        press(ui, keys.escape);
        assert.equal(pathRow(ui), "");
    });

    test("a text input takes the place of the value while the neighbours stay", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(t, section("Sample", [field("Above"), numberField(), field("Below")]));
        press(ui, keys.down, keys.enter, keys.end);
        press(ui, ..."value".split("").map(() => keys.backspace), ..."42");

        assert.match(selectedRow(ui), /Number +<42 *>/);
        assert.ok(rowOf(ui, "Above"));
        assert.ok(rowOf(ui, "Below"));
    });

    test("an invalid input shows a failure on the row below it", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(t, section("Sample", [numberField()]));
        press(ui, keys.enter, keys.enter);

        assert.match(rowBelowSelected(ui), /✕ +\S/);
    });

    test("the name of the setting stays while its choices turn", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = await openChoices(t);
        const expectedRow = selectedIndex(ui);
        assert.match(selectedRow(ui), / Pick • \[Beta\]$/);

        press(ui, up);

        assert.equal(selectedIndex(ui), expectedRow);
        assert.match(selectedRow(ui), / Pick +\[Alpha\]$/);
        assert.match(screen(ui)[expectedRow + 2]!, /• +Beta$/);
    });

    test("the search placeholder gives way to the typed text", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = await openChoices(t);
        assert.match(selectedRow(ui), /^ +Type to search /);

        press(ui, ..."alp");

        assert.match(selectedRow(ui), /^ +alp .*\[Alpha\]/);
        assert.doesNotMatch(screen(ui).join("\n"), /Type to search|Beta/);
    });

    test("a search without matches says so", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = await openChoices(t);
        press(ui, ..."zzz");

        const actual = screen(ui).join("\n");
        assert.match(actual, /No matches\./);
        assert.doesNotMatch(actual, /Alpha|Beta/);
    });

    test("the description of the highlighted choice replaces that of the setting", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const [alpha, beta] = alphaBeta;
        const ui = await openChoices(
            t,
            { load: () => [{ ...alpha!, description: "About alpha" }, beta!] },
            { description: "About the setting" },
        );
        assert.match(screen(ui).join("\n"), /About the setting/);

        press(ui, up);

        const actual = screen(ui).join("\n");
        assert.match(actual, /About alpha/);
        assert.doesNotMatch(actual, /About the setting/);
    });

    test("a badge and one square per color stand beside a choice", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const swatch = ["#111111", "#222222", "#333333"].map((color) => parseColor(color));
        const [alpha, beta] = alphaBeta;
        const ui = await openChoices(t, {
            load: () => [{ ...alpha!, badge: "remote", swatch }, beta!],
        });

        const actual = screen(ui).find((line) => line.includes("Alpha"))!;
        assert.match(actual, /Alpha +■+ remote$/);
        assert.equal(count(actual, "■"), swatch.length);
    });

    test("a multiple source marks chosen and free choices and Space toggles", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = await openChoices(
            t,
            { multiple: true },
            {
                schema: Type.Array(Type.String()) as SettingsPanelSchema,
                inspect: stored("Pick", ["a"]).inspect,
            },
        );
        assert.match(selectedRow(ui), /• \[Alpha\]$/);
        assert.match(screen(ui)[selectedIndex(ui) + 2]!, /· +Beta$/);

        press(ui, " ");

        assert.match(selectedRow(ui), /· \[Alpha\]$/);
    });

    test("a disabled choice tells its reason once, also after it was tried", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const [alpha, beta] = alphaBeta;
        const reason = "Sign in first";
        const ui = await openChoices(t, {
            load: () => [{ ...alpha!, disabled: reason }, beta!],
        });
        press(ui, up);
        assert.match(selectedRow(ui), /<Alpha>$/);
        assert.equal(count(screen(ui).join("\n"), reason), 1);

        press(ui, keys.enter);

        assert.equal(count(screen(ui).join("\n"), reason), 1);
        assert.match(selectedRow(ui), /<Alpha>$/);
    });

    test("a disabled setting has a blocked chip with the reason below", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(t, section("Sample", [field("One", { disabled: () => "Not yet" })]));

        assert.match(selectedRow(ui), /One +<value>$/);
        assert.equal(rowBelowSelected(ui).trim(), "Not yet");
    });

    test("a global setting cannot be changed at project scope and says so", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const ui = open(t, section("Sample", [field("One", { scopes: ["global"] })]));
        assert.match(selectedRow(ui), /\[value\]$/);

        press(ui, keys.scope);

        assert.match(selectedRow(ui), /<value>$/);
        assert.equal(rowBelowSelected(ui).trim(), "global only");
    });

    test("a value too long for its column is cut and readable in full beside the wheel", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const long =
            "a value that goes on and on and on, well past the end of its column, to see where it is cut";
        const ui = open(t, section("Sample", [stored("One", long)]));
        // The pane takes the columns that remain after two thirds of the width.
        const paneColumn = Math.round((WIDE * 2) / 3);

        assert.match(selectedRow(ui).slice(0, paneColumn), /\[a value .*…\]/);
        const actual = screen(ui)
            .slice(HEAD_ROWS, -FOOT_ROWS)
            .map((line) => line.slice(paneColumn).trim())
            .filter(Boolean)
            .join(" ");
        assert.equal(actual, long);
    });

    const previewed = (widths: number[]) =>
        field("s00", {
            preview: () => ({
                render: (width: number) => {
                    widths.push(width);
                    return ["preview body"];
                },
                invalidate() {},
            }),
        });

    test("a wide panel sets the preview beside the wheel in less than half the width", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const widths: number[] = [];
        const ui = open(t, section("Sample", [previewed(widths), ...numbered(8)]));
        const expectedHeight = screen(ui).length;
        const actual = screen(ui);
        const at = actual.findIndex((line) => line.includes("preview body"));

        assert.ok(at >= HEAD_ROWS && at < actual.length - FOOT_ROWS);
        assert.ok(actual[at]!.indexOf("preview body") > WIDE / 2);
        assert.ok(widths.length > 0 && widths.every((width) => width < WIDE / 2));
        press(ui, keys.down);
        assert.equal(screen(ui).length, expectedHeight);
    });

    test("a narrow panel sets the preview below the wheel", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const fields = numbered(8);
        const ui = open(t, section("Sample", [previewed([]), ...fields]));
        const actual = screen(ui, NARROW);
        const preview = actual.findIndex((line) => line.includes("preview body"));
        const shown = fields.filter(({ label }) => rowOf(ui, label, NARROW));
        const lastRow = actual.findIndex((line) => line === rowOf(ui, shown.at(-1)!.label, NARROW));

        assert.ok(shown.length > 0);
        assert.ok(preview > lastRow, actual.join("\n"));
    });

    test("a custom editor gets the width without the margins and is named above", (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const widths: number[] = [];
        const custom = field("Custom", {
            editor: "custom",
            customEditor: () => ({
                render: (width: number) => {
                    widths.push(width);
                    return ["x".repeat(width)];
                },
                handleInput() {},
                invalidate() {},
            }),
        });
        const ui = open(t, section("Sample", [custom]));
        press(ui, keys.enter);
        const left = 3;
        const right = 2;
        widths.length = 0;

        const actual = screen(ui).find((line) => line.includes("xxx"))!;

        assert.deepEqual(widths, [WIDE - left - right]);
        assert.match(actual, new RegExp(`^ {${left}}x`));
        assert.equal(visibleWidth(actual), WIDE - right);
        assert.equal(pathRow(ui).trim(), "Custom");
    });

    const notices: Record<string, { expected: RegExp; show: (t: TestContext) => PanelUi }> = {
        "an empty menu": {
            expected: /Nothing here yet/,
            show: (t) => {
                const empty = menu("Empty", [], { emptyMessage: "Nothing here yet" });
                const ui = open(t, section("Sample", [empty]));
                press(ui, keys.enter);
                return ui;
            },
        },
        "an empty section": {
            expected: /No settings are available/,
            show: (t) => open(t, section("Sample", [])),
        },
        "an unavailable section": {
            expected: /✕ +Settings could not be loaded:[\s\S]*disk gone/,
            show: (t) => open(t, section("Sample", [], { unavailable: "disk gone" })),
        },
        "a panel without sections": {
            expected: /No extensions have registered/,
            show: (t) => open(t),
        },
    };

    for (const [name, { expected, show }] of Object.entries(notices)) {
        test(`${name} says why there is no wheel`, (t) => {
            t.after(removeThemeGlobals);
            publishRenderer();
            const ui = show(t);

            assert.match(screen(ui).join("\n"), expected);
        });
    }

    const states: Record<string, { expected: RegExp; show: (t: TestContext) => Promise<PanelUi> }> =
        {
            "a grouped, turned list with a menu": {
                expected: /→/,
                show: async (t) => {
                    const ui = open(
                        t,
                        section("Alphabetical", [
                            ...grouped(),
                            field("宽字符设置项目名称非常长", { description: "长".repeat(200) }),
                            menu("A menu with a very long label indeed", []),
                        ]),
                        section("Bravissimo", []),
                    );
                    press(ui, up);
                    return ui;
                },
            },
            "a text input": {
                expected: /<value/,
                show: async (t) => {
                    const ui = open(t, section("Sample", [numberField()]));
                    press(ui, keys.enter);
                    return ui;
                },
            },
            "an input error": {
                expected: /✕/,
                show: async (t) => {
                    const ui = open(t, section("Sample", [numberField()]));
                    press(ui, keys.enter, keys.enter);
                    return ui;
                },
            },
            "a choice list": { expected: /\[Beta\]/, show: (t) => openChoices(t) },
            "a choice list with long choices": {
                expected: /■/,
                show: (t) =>
                    openChoices(t, {
                        load: () => [
                            {
                                value: "a",
                                label: "a-very-long-model-name-that-will-not-fit-anywhere",
                                badge: "a long provider name",
                                disabled: "Sign in to use this model first",
                                swatch: [parseColor("#111111")],
                            },
                        ],
                    }),
            },
            "a choice search without matches": {
                expected: /No matches/,
                show: async (t) => {
                    const ui = await openChoices(t);
                    press(ui, ..."zzz");
                    return ui;
                },
            },
            ...Object.fromEntries(
                Object.entries(notices).map(([name, { expected, show }]) => [
                    name,
                    { expected, show: async (t: TestContext) => show(t) },
                ]),
            ),
            "a list with a preview": {
                expected: /Sample 1 \/ base/,
                show: async (t) => {
                    const { ctx, ui } = await fixture(t, { theme });
                    void openSettingsPanel(ctx);
                    press(ui, keys.down, keys.down);
                    return ui;
                },
            },
        };

    for (const [name, { expected, show }] of Object.entries(states)) {
        test(`${name} renders within every width from 1 to 200`, async (t) => {
            t.after(removeThemeGlobals);
            publishRenderer();
            const ui = await show(t);
            assert.match(screen(ui).join("\n"), expected);

            for (let width = 1; width <= 200; width++) {
                const tooWide = ui
                    .panel!.render(width)
                    .filter((line) => visibleWidth(line) > width);
                assert.deepEqual(tooWide, [], `width ${width}`);
            }
        });
    }

    test("selecting, saving, switching scope and resetting work through the same keys", async (t) => {
        t.after(removeThemeGlobals);
        publishRenderer();
        const { manager, ctx, ui } = await fixture(t, { theme });
        const opening = openSettingsPanel(ctx);
        const edit = async (value: string) => {
            press(ui, keys.enter, keys.end, keys.backspace, value);
            await ui.save();
        };

        press(ui, keys.down, keys.down);
        await edit("7");
        assert.equal(manager.get("count"), 7);
        assert.match(selectedRow(ui), /Count • \[7\]/);

        press(ui, keys.scope);
        assert.match(sectionRow(ui), /Project$/);
        assert.doesNotMatch(selectedRow(ui), /•/);
        await edit("9");
        assert.equal(manager.inspect("count").projectValue, 9);
        assert.match(selectedRow(ui), /Count • \[9\]/);

        await ui.save(keys.reset);
        assert.match(selectedRow(ui), /Count +\[7\]/);
        assert.doesNotMatch(selectedRow(ui), /•/);
        assert.equal(manager.inspect("count").projectValue, undefined);
        assert.equal(manager.inspect("count").globalValue, 7);

        press(ui, keys.escape);
        await opening;
    });
});
