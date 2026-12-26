import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme, keyText, VERSION } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import type { Static } from "typebox";
import { Value } from "typebox/value";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { createThemePanel } from "../src/panel.ts";
import { themeSettings } from "../src/settings.ts";
import { SHOW_LESS, SHOW_MORE } from "../src/ui/style.ts";

type Values = Static<typeof themeSettings.schema>;
type Tools = ReturnType<Parameters<typeof createThemePanel>[1]>;

const panel = (tools: Tools = []) =>
    createThemePanel({ version: "0.1.0", piVersion: VERSION, keyText }, () => tools);
const settings = (changes: Partial<Values> = {}): Values => ({
    ...(Value.Default(themeSettings.schema, undefined) as Values),
    enabled: true,
    palette: "pi-core-nebula",
    ...changes,
});

/** The rows a user can reach: the first page, then each page behind a listed menu row. */
function listed(values: Values) {
    const { fields, menus } = panel();
    const context = { values } as never;
    const shown = <T extends { visible?(input: never): boolean }>(entry: T) =>
        entry.visible?.(context) ?? true;
    const open = menus.filter(shown);
    const page = (menu?: string) => fields.filter((field) => field.inMenu === menu && shown(field));
    const top = [...page(), ...open];
    // Groups are listed in the order they first appear, with menu rows after the fields.
    const groups = [...new Set(top.map((entry) => entry.group))];
    return {
        top: groups.flatMap((group) =>
            top
                .filter((entry) => entry.group === group)
                .map((entry) => [group, "path" in entry ? String(entry.path) : entry.id]),
        ),
        pages: Object.fromEntries(
            open.map((menu) => [menu.id, page(menu.id).map((field) => String(field.path))]),
        ),
    };
}
const ids = (values: Values) => {
    const { top, pages } = listed(values);
    return [...top.map(([, id]) => id!), ...Object.values(pages).flat()];
};

test("the theme page lists the switch, then the Look and Transcript groups with their pages", () => {
    const actual = listed(settings());

    assert.deepEqual(actual.top, [
        [undefined, "enabled"],
        ["Look", "palette"],
        ["Look", "paletteBackground"],
        ["Look", "showStartupHeader"],
        ["Transcript", "mode"],
        ["Transcript", "autoExpandDiffs"],
        ["Transcript", "imagePlaceholders"],
        ["Transcript", "fullscreenMouse"],
        ["Transcript", "diffs"],
        ["Transcript", "cards"],
    ]);
    assert.deepEqual(actual.pages, {
        diffs: [
            "expandedPreviewMaxLines",
            "diffViewMode",
            "diffSplitMinWidth",
            "diffIndicatorMode",
            "diffWordWrap",
        ],
        cards: [
            "expandedInputMaxLines",
            "expandedOutputMaxLines",
            "previewLines",
            "toolLabelClip",
            "expandedCardBackground",
            "excludeRenderers",
        ],
    });
});

test("the legacy display adds the closed-card lengths to the Diffs page", () => {
    const actual = listed(settings({ mode: "on" })).pages.diffs;

    assert.deepEqual(actual, [
        "expandedPreviewMaxLines",
        "editDiffCollapsedLines",
        "writeDiffCollapsedLines",
        "diffViewMode",
        "diffSplitMinWidth",
        "diffIndicatorMode",
        "diffWordWrap",
    ]);
});

for (const { state, changes, hidden } of [
    {
        state: "the inherited palette",
        changes: { palette: "inherit" },
        hidden: ["paletteBackground"],
    },
    { state: "the legacy display", changes: { mode: "on" }, hidden: ["autoExpandDiffs"] },
    {
        state: "Pi's own tools",
        changes: { mode: "off" },
        hidden: [
            "autoExpandDiffs",
            "fullscreenMouse",
            "diffs",
            "cards",
            "expandedPreviewMaxLines",
            "diffViewMode",
            "diffSplitMinWidth",
            "diffIndicatorMode",
            "diffWordWrap",
            "expandedInputMaxLines",
            "expandedOutputMaxLines",
            "previewLines",
            "toolLabelClip",
            "expandedCardBackground",
            "excludeRenderers",
        ],
    },
    { state: "a split layout", changes: { diffViewMode: "split" }, hidden: ["diffSplitMinWidth"] },
    {
        state: "a unified layout",
        changes: { diffViewMode: "unified" },
        hidden: ["diffSplitMinWidth"],
    },
] as const) {
    test(`with ${state}, the settings that would do nothing are not listed`, () => {
        const expected = ids(settings()).filter(
            (id) => !(hidden as readonly string[]).includes(id),
        );

        const actual = ids(settings(changes)).filter((id) => ids(settings()).includes(id));

        assert.deepEqual(actual, expected);
    });
}

test("with the theme off only its switch is listed", () => {
    const actual = ids(settings({ enabled: false }));

    assert.deepEqual(actual, ["enabled"]);
});

test("every setting can be reached from the theme page in some state", () => {
    const expected = Object.keys(themeSettings.schema.properties).sort();

    const actual = [...new Set([...ids(settings()), ...ids(settings({ mode: "on" }))])]
        .filter((id) => id !== "diffs" && id !== "cards")
        .sort();

    assert.deepEqual(actual, expected);
});

test("native tools are picked from the loaded tools and a stored name that is not loaded stays", async () => {
    const tools = [
        { name: "read", description: "Read a file" },
        { name: "bash", description: "Run a command" },
    ] as Tools;
    const source = panel(tools).fields.find((field) => field.path === "excludeRenderers")!
        .choiceSource as unknown as {
        multiple: boolean;
        load(context: { values: Values }): unknown;
    };

    const choices = (await source.load({
        values: settings({ excludeRenderers: ["read", "gone"] }),
    })) as { value: string; badge?: string }[];

    assert.equal(source.multiple, true);
    assert.deepEqual(
        choices.map(({ value, badge }) => [value, badge]),
        [
            ["read", undefined],
            ["bash", undefined],
            ["gone", "Not loaded"],
        ],
    );
});

test("the auto-expand preview shows a change closed when off and open with its diff when on", () => {
    initTheme("dark");
    const preview = panel().fields.find((field) => field.path === "autoExpandDiffs")!
        .preview as unknown as (input: unknown) => { render(width: number): string[] };
    const render = (value: boolean) =>
        preview({
            value,
            values: settings({ autoExpandDiffs: value }),
            scope: "global",
            theme: getThemeByName("dark")!,
        })
            .render(100)
            .map(stripTerminalSequences)
            .join("\n");

    const closed = render(false);
    const open = render(true);

    assert.ok(closed.includes(SHOW_MORE) && !closed.includes(SHOW_LESS), closed);
    assert.doesNotMatch(closed, /Hello/);
    assert.ok(open.includes(SHOW_LESS) && !open.includes(SHOW_MORE), open);
    assert.match(open, /Hello/);
});
