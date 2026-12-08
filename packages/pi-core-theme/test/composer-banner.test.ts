import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, parseColor, visibleWidth } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { createPalette } from "../src/palette.ts";
import { palettes } from "../src/palettes/index.ts";
import {
    COMPOSER_FRAME_SYMBOL,
    type ComposerBannerOptions,
    type ComposerFrameHost,
} from "../src/protocol.ts";
import { installPromptEditor, renderAboveBanner } from "../src/ui/prompt-editor.ts";

// SGR background codes: 40-47, 48;..., 100-107.
const ANY_BG = /\x1b\[(?:4[0-8]|10[0-7])[;m]/;

function fakeUi(uiTheme: Theme) {
    let current: unknown;
    const sets: unknown[] = [];
    return {
        ui: {
            theme: uiTheme,
            getEditorComponent: () => current,
            setEditorComponent(factory: unknown) {
                sets.push(factory);
                current = factory;
            },
        } as unknown as ExtensionContext["ui"],
        sets,
    };
}

/** Installs the real prompt editor so the tests read the banner through the published frame. */
function bannerFixture(t: TestContext) {
    initTheme("dark");
    const theme = getThemeByName("dark")!;
    const globals = globalThis as Record<symbol, unknown>;
    const previous = Object.getOwnPropertyDescriptor(globals, COMPOSER_FRAME_SYMBOL);
    delete globals[COMPOSER_FRAME_SYMBOL];
    const fake = fakeUi(theme);
    const release = installPromptEditor(fake.ui, () => true);
    assert.ok(release, "The fixture installs the prompt editor");
    t.after(() => {
        release();
        delete globals[COMPOSER_FRAME_SYMBOL];
        if (previous) Object.defineProperty(globals, COMPOSER_FRAME_SYMBOL, previous);
    });
    const frame = globals[COMPOSER_FRAME_SYMBOL] as ComposerFrameHost | undefined;
    assert.ok(frame, "installPromptEditor publishes the composer frame");
    return { theme, frame };
}

function installedBanner(
    frame: ComposerFrameHost,
    width: number,
    theme: Theme,
    options: ComposerBannerOptions,
): string[] {
    const render = frame.renderAboveBanner;
    assert.ok(render, "The composer frame exposes renderAboveBanner");
    return render(width, theme, options);
}

const BANNER: ComposerBannerOptions = { glyph: "◐", label: "recap", body: "Live recap" };
const plain = (rows: readonly string[]) => rows.map(stripVTControlCharacters);

test("banners return no rows at or below zero width", (t) => {
    const { theme } = bannerFixture(t);

    for (const width of [0, -1, -40]) assert.deepEqual(renderAboveBanner(width, theme, BANNER), []);
});

test("narrow banners wrap plain text without a frame or raised fill", (t) => {
    const { theme } = bannerFixture(t);

    const rows = renderAboveBanner(23, theme, BANNER);

    assert.equal(rows.length, 1);
    assert.equal(plain(rows)[0], "◐ RECAP · Live recap");
    assert.ok(rows[0]!.startsWith(`${theme.style("◐", { fg: theme.colors.warning })} `));
    assert.ok(rows[0]!.includes(theme.style("RECAP", { fg: theme.colors.warning })));
    assert.ok(rows[0]!.includes(theme.fg("dim", " · ")));
    assert.ok(rows[0]!.includes(theme.fg("text", "Live recap")));
    assert.doesNotMatch(rows[0]!, ANY_BG, "Nothing is painted below the frame width");
    assert.doesNotMatch(plain(rows)[0]!, /[│╭╮╰╯]/);
});

test("narrow banners wrap and cap at maxLines without adding a frame", (t) => {
    const { theme } = bannerFixture(t);
    const options = { ...BANNER, body: "alpha beta gamma" };

    const rows = renderAboveBanner(12, theme, options);

    assert.equal(rows.length, 2, "The default cap keeps two rows");
    assert.deepEqual(plain(rows), ["◐ RECAP ·", "alpha beta"]);
    for (const row of rows) assert.ok(visibleWidth(row) <= 12);
});

test("standard banners keep the editor margins and paint the raised surface between them", (t) => {
    const { theme } = bannerFixture(t);
    const options = { ...BANNER, body: "Body text", right: "2/4" };

    const rows = renderAboveBanner(40, theme, options);
    const [row] = rows;
    const expected = "  ◐ RECAP · Body text";
    const actual = plain(rows)[0]!;

    assert.equal(rows.length, 1);
    assert.equal(visibleWidth(row!), 40);
    assert.ok(actual.startsWith(expected));
    assert.ok(actual.endsWith("2/4  "));
    assert.equal(actual.indexOf("2/4"), 35, "The right text ends two columns from the edge");
    assert.equal(actual.slice(0, 2), "  ", "One outer margin plus one inner pad");
    assert.equal(actual.slice(-2), "  ", "One inner pad plus one outer margin");
    const fill = theme.getBgAnsi("userMessageBg");
    assert.ok(row!.startsWith(` ${fill} `), "The surface starts after the outer margin");
    assert.ok(row!.endsWith("\x1b[49m "), "The surface ends before the outer margin");
    assert.ok(row!.includes(theme.fg("muted", "2/4")));
});

test("standard banners keep the right text only when two columns separate it from the body", (t) => {
    const { theme } = bannerFixture(t);
    const label: ComposerBannerOptions = { glyph: "◐", label: "recap", body: "", right: "abcd" };

    const kept = plain(renderAboveBanner(40, theme, { ...label, body: "B".repeat(20) }))[0]!;
    const dropped = plain(renderAboveBanner(40, theme, { ...label, body: "B".repeat(21) }))[0]!;

    assert.equal(kept, `  ◐ RECAP · ${"B".repeat(20)}  abcd  `);
    assert.equal(dropped, `  ◐ RECAP · ${"B".repeat(21)}${" ".repeat(5)}  `);
    assert.ok(!dropped.includes("abcd"), "A one-column gap would touch the body");
});

test("standard banners wrap the body and drop right text that cannot fit beside it", (t) => {
    const { theme } = bannerFixture(t);
    const options = { ...BANNER, body: "alpha beta gamma delta epsilon", right: "2/4" };

    const rows = renderAboveBanner(30, theme, options);
    const lines = plain(rows);

    assert.deepEqual(lines, [
        "  ◐ RECAP · alpha beta gamma  ",
        `  delta epsilon${" ".repeat(13)}  `,
    ]);
    assert.ok(!lines.join("\n").includes("2/4"));
    for (const row of rows) assert.equal(visibleWidth(row), 30);
});

test("banner rows cap at maxLines and the clipped last row ends with an ellipsis", (t) => {
    const { theme } = bannerFixture(t);
    const body = "one two three four five six seven eight nine ten";

    const capped = renderAboveBanner(30, theme, { ...BANNER, body });
    const single = renderAboveBanner(30, theme, { ...BANNER, body, right: "2/4", maxLines: 1 });
    const roomy = renderAboveBanner(30, theme, { ...BANNER, body, maxLines: 5 });

    assert.equal(capped.length, 2);
    assert.ok(plain(capped)[1]!.trimEnd().endsWith("…"));
    assert.ok(!plain(capped)[0]!.includes("…"));
    assert.equal(single.length, 1);
    assert.ok(plain(single)[0]!.trimEnd().endsWith("…"));
    assert.ok(
        !plain(single).join("\n").includes("2/4"),
        "A one-line clipped banner keeps the ellipsis instead of the right text",
    );
    assert.ok(roomy.length > capped.length);
    assert.ok(!plain(roomy).join("\n").includes("…"), "All rows show when the cap allows them");
    for (const rows of [capped, single, roomy])
        for (const row of rows) assert.equal(visibleWidth(row), 30);
});

test("banners fill every column from the frame width up and stay inside narrower widths", (t) => {
    const { theme } = bannerFixture(t);
    const options = {
        ...BANNER,
        body: "one two three four five six seven eight nine ten",
        right: "2/4",
    };

    for (let width = 1; width < 24; width++) {
        const rows = renderAboveBanner(width, theme, options);
        assert.ok(rows.length > 0 && rows.length <= 2, `width ${width} keeps the default cap`);
        for (const row of rows)
            assert.ok(
                visibleWidth(row) <= width,
                `width ${width}: ${JSON.stringify(stripVTControlCharacters(row))}`,
            );
    }
    for (let width = 24; width <= 120; width++) {
        const rows = renderAboveBanner(width, theme, options);
        for (const row of rows)
            assert.equal(
                visibleWidth(row),
                width,
                `width ${width}: ${JSON.stringify(stripVTControlCharacters(row))} must fill the row`,
            );
    }
});

test("banners take the stage hue, uppercase the label and allow a missing glyph or body", (t) => {
    const { theme } = bannerFixture(t);

    const withoutGlyph = plain(renderAboveBanner(40, theme, { label: "recap", body: "body" }))[0]!;
    const withoutBody = plain(
        renderAboveBanner(40, theme, { glyph: "◐", label: "recap", body: "" }),
    )[0]!;
    const search = renderAboveBanner(60, theme, { ...BANNER, stage: "search" })[0]!;
    const agent = renderAboveBanner(60, theme, { ...BANNER, stage: "agent" })[0]!;

    assert.ok(withoutGlyph.startsWith("  RECAP · body"));
    assert.equal(withoutBody.trimEnd(), "  ◐ RECAP");
    assert.ok(!withoutBody.includes(" · "));
    assert.ok(search.includes(theme.style("RECAP", { fg: theme.colors.syntaxString })));
    assert.ok(search.includes(theme.style("◐", { fg: theme.colors.syntaxString })));
    assert.ok(agent.includes(theme.style("RECAP", { fg: theme.colors.syntaxType })));
});

test("the installed composer frame serves the same banner and paints Lune palette surfaces", (t) => {
    const { theme, frame } = bannerFixture(t);
    const options = { ...BANNER, body: "Body text", right: "2/4" };

    assert.equal(frame.version, 1);
    assert.equal(frame.active, true);
    for (const width of [10, 40, 120]) {
        const expected = renderAboveBanner(width, theme, options);
        const actual = installedBanner(frame, width, theme, options);
        assert.deepEqual(actual, expected, `width ${width} matches the direct renderer`);
    }

    const lune = createPalette("pi-core-dark", theme);
    const vars = palettes["pi-core-dark"].definition.vars;
    const raised = backgroundAnsi(parseColor(vars.surfaceRaised!), lune.getColorMode());
    const rows = renderAboveBanner(60, lune, options);

    for (const row of rows) assert.equal(visibleWidth(row), 60);
    assert.ok(rows[0]!.startsWith(` ${raised} `), "The raised fill uses the palette surface");
    assert.ok(plain(rows)[0]!.startsWith("  ◐ RECAP · Body text"));
});
