import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import {
    initTheme,
    type ExtensionAPI,
    type ExtensionContext,
    type Theme,
    type ThemeBg,
} from "@earendil-works/pi-coding-agent";
import {
    backgroundAnsi,
    colorToHex,
    parseColor,
    visibleWidth,
    type Color,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import {
    getThemeByName,
    setThemeInstance,
} from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { createPalette } from "../src/palette.ts";
import { palettes } from "../src/palettes/index.ts";
import { config, DEFAULT_CONFIG, setConfig } from "../src/config/config.ts";
import {
    LUNE_THEME_RENDERER,
    type LuneActivityOptions,
    type LuneRecord,
    type LuneStage,
    type LuneThemeRenderer,
    type LuneThemeTokens,
    type LuneTone,
    type LuneToolBlock,
} from "../src/protocol.ts";
import { createThemeRendererHost } from "../src/renderer/index.ts";
import { WriteExecutionMetadataStore } from "../src/renderer/tool/diff/write-execution.ts";
import { hoverText, stageText } from "../src/ui/style.ts";
import { enableBoldStyling } from "./harness/theme.ts";

// The row the expanded card offers once its blocks were clipped.
const HIDDEN_OUTPUT = "[+] more output · open full output";
const STAGES: readonly LuneStage[] = ["thinking", "search", "read", "edit", "run", "agent"];
// Semantic roles a non-Lune theme borrows for stages without Lune palette vars.
const STAGE_FALLBACKS: Readonly<Record<LuneStage, keyof Theme["colors"]>> = {
    thinking: "warning",
    search: "syntaxString",
    read: "syntaxFunction",
    edit: "syntaxKeyword",
    run: "bashMode",
    agent: "syntaxType",
};

/**
 * Mounts the real Core Theme host so the tests read the renderer exactly as a companion package
 * does: through the shared symbol, with the host-owned interaction state and output browser.
 */
function recordFixture(t: TestContext) {
    const previousConfig = { ...config, excludeRenderers: [...config.excludeRenderers] };
    const globals = globalThis as Record<symbol, unknown>;
    const previousRenderer = Object.getOwnPropertyDescriptor(globals, LUNE_THEME_RENDERER);
    delete globals[LUNE_THEME_RENDERER];
    initTheme("dark");
    const theme = getThemeByName("dark")!;
    setThemeInstance(theme);
    setConfig({ ...DEFAULT_CONFIG, mode: "on" });
    let browser: Component | undefined;
    const api = {
        registerToolRenderer() {},
        on() {
            return () => {};
        },
    } as unknown as ExtensionAPI;
    const ui = {
        theme,
        setWidget() {},
        onTerminalInput() {
            return () => {};
        },
        notify() {},
        custom(factory: (...args: unknown[]) => Component) {
            browser = factory({ terminal: { rows: 40 }, requestRender() {} }, theme, {}, () => {});
            // The real overlay resolves through its done callback; these tests read the component.
            return new Promise<void>(() => {});
        },
    };
    const context = {
        cwd: process.cwd(),
        mode: "tui",
        hasUI: true,
        ui,
    } as unknown as ExtensionContext;
    const mounted = createThemeRendererHost(api, new WriteExecutionMetadataStore()).mount(context);
    t.after(() => {
        mounted.dispose();
        setConfig(previousConfig);
        delete globals[LUNE_THEME_RENDERER];
        if (previousRenderer) Object.defineProperty(globals, LUNE_THEME_RENDERER, previousRenderer);
    });
    const renderer = globals[LUNE_THEME_RENDERER] as LuneThemeRenderer | undefined;
    assert.ok(renderer, "The mounted host publishes a renderer under the shared symbol");
    return {
        theme,
        renderer,
        browser: () => browser,
        // The overlay builds its text panel in microtasks after the click.
        settle: () => new Promise<void>((resolve) => setImmediate(resolve)),
    };
}

function renderRecord(
    renderer: LuneThemeRenderer,
    value: LuneRecord,
    options: LuneActivityOptions,
    theme: Theme,
): Component {
    const render = renderer.renderRecord;
    assert.ok(render, "The published renderer exposes renderRecord");
    return render(value, options, theme);
}

function tokens(renderer: LuneThemeRenderer, theme: Theme): LuneThemeTokens {
    const read = renderer.tokens;
    assert.ok(read, "The published renderer exposes tokens");
    return read(theme);
}

function record(overrides: Partial<LuneRecord> = {}): LuneRecord {
    return {
        title: "Recap",
        stage: "thinking",
        status: "done",
        summary: "3 sections",
        blocks: [
            { kind: "section", title: "summary" },
            { kind: "text", text: "Two files changed" },
        ],
        ...overrides,
    };
}

const numbered = (count: number, label = "output line") =>
    Array.from({ length: count }, (_, index) => `${label} ${index + 1}`).join("\n");
const plain = (rows: readonly string[]) => rows.map(stripVTControlCharacters);
const clickEvent = (y: number, x: number) =>
    ({ type: "click", button: "left", x, y }) as TuiMouseEvent;
const moveEvent = (y: number, x: number) =>
    ({ type: "move", button: "none", x, y }) as TuiMouseEvent;

function clickAt(component: Component, rows: readonly string[], label: string) {
    const row = rows.findIndex((line) => line.includes(label));
    assert.ok(row >= 0, `A visible click target shows ${label}`);
    const column = rows[row]!.indexOf(label);
    return component.handleMouse?.(clickEvent(row, column));
}

function surfaceHex(value: Color | ThemeBg): string {
    assert.equal(typeof value, "object", "A Lune palette surface is a concrete color");
    return colorToHex(value as Color).toLowerCase();
}

test("collapsed record heads with the status mark, stage title, summary and right-aligned more hint", (t) => {
    const fixture = recordFixture(t);
    const component = renderRecord(
        fixture.renderer,
        record(),
        { expanded: false, key: {} },
        fixture.theme,
    );

    const rendered = component.render(120);
    const rows = plain(rendered);

    assert.equal(rows.length, 1, "Without collapsed blocks the record is just its heading");
    assert.match(rows[0]!, /^● Recap {2}3 sections/);
    assert.ok(rows[0]!.endsWith("[+] more"), rows[0]);
    assert.doesNotMatch(rows[0]!, /\[-\] less/);
    assert.equal(
        visibleWidth(rows[0]!),
        119,
        "The heading reserves one column for Pi's fullscreen scrollbar",
    );
    assert.ok(rendered[0]!.includes(fixture.theme.fg("success", "●")));
    assert.ok(
        rendered[0]!.includes(fixture.theme.style("Recap", { fg: fixture.theme.colors.warning })),
        "A staged title takes the stage hue",
    );
    assert.ok(rendered[0]!.includes(fixture.theme.fg("muted", "3 sections")));
    assert.ok(rendered[0]!.includes(fixture.theme.fg("dim", "[+] more")));
});

test("record titles render in bold with their stage color or the toolTitle fallback", (t) => {
    const { renderer, theme } = recordFixture(t);
    enableBoldStyling(t, theme);
    const staged = record({ stage: "agent" });
    const unknown = record({ stage: "unknown-stage" as unknown as LuneStage });
    const stageTitle = theme.bold(stageText(theme, "agent", staged.title));
    const genericTitle = theme.bold(theme.fg("toolTitle", unknown.title));

    for (const expanded of [false, true]) {
        const [valid] = renderRecord(renderer, staged, { expanded }, theme).render(120);
        const [invalid] = renderRecord(renderer, unknown, { expanded }, theme).render(120);
        assert.ok(valid?.includes(stageTitle), `bold stage title with expanded=${expanded}`);
        assert.ok(invalid?.includes(genericTitle), `bold fallback title with expanded=${expanded}`);
    }
});

test("collapsed heading status marks follow the record status", (t) => {
    const fixture = recordFixture(t);
    const cases = [
        { status: "waiting", mark: "?", ansi: fixture.theme.fg("warning", "?") },
        { status: "failed", mark: "●", ansi: fixture.theme.fg("error", "●") },
        { status: "cancelled", mark: "○", ansi: fixture.theme.fg("dim", "○") },
        { status: "done", mark: "●", ansi: fixture.theme.fg("success", "●") },
    ] as const;

    for (const { status, mark, ansi } of cases) {
        const component = renderRecord(
            fixture.renderer,
            record({ status }),
            { expanded: false },
            fixture.theme,
        );
        const rendered = component.render(100);

        assert.ok(
            plain(rendered)[0]!.startsWith(`${mark} Recap`),
            `${status} record heads with ${mark}`,
        );
        assert.ok(rendered[0]!.includes(ansi), `${status} mark uses its semantic color`);
    }

    const running = renderRecord(
        fixture.renderer,
        record({ status: "running" }),
        { expanded: false },
        fixture.theme,
    );
    assert.match(plain(running.render(100))[0]!, /^[◐◓◑◒] Recap/);
});

test("record detail right-aligns to the heading edge and precedes the more hint", (t) => {
    const fixture = recordFixture(t);
    const options = { expanded: false };

    const toned = renderRecord(
        fixture.renderer,
        record({ detail: "42ms", detailTone: "muted" }),
        { ...options, key: {} },
        fixture.theme,
    ).render(120);
    assert.ok(plain(toned)[0]!.startsWith("● Recap  3 sections"));
    assert.match(plain(toned)[0]!, /42ms {2,}\[\+] more$/);
    assert.equal(visibleWidth(plain(toned)[0]!), 119);
    assert.ok(toned[0]!.includes(fixture.theme.fg("muted", "42ms")));

    const plainDetail = renderRecord(
        fixture.renderer,
        record({ detail: "12 lines" }),
        options,
        fixture.theme,
    ).render(100);
    const keyless = plain(plainDetail)[0]!;
    assert.ok(keyless.startsWith("● Recap  3 sections"));
    assert.match(keyless, /sections {2,}12 lines$/);
    assert.equal(visibleWidth(keyless), 99, "The keyless detail ends at the heading edge");
    assert.doesNotMatch(keyless, /\[\+\] more/);
    assert.ok(plainDetail[0]!.includes(fixture.theme.fg("dim", "12 lines")));

    const without = renderRecord(fixture.renderer, record(), options, fixture.theme);
    const empty = renderRecord(fixture.renderer, record({ detail: "" }), options, fixture.theme);
    const expected = plain(without.render(120));
    const actual = plain(empty.render(120));
    assert.deepEqual(actual, expected, "An empty detail adds nothing to the heading");
});

test("collapsed blocks hang three columns under the heading and keep their block order", (t) => {
    const fixture = recordFixture(t);
    const value = record({
        collapsedBlocks: [
            { kind: "meta", items: [{ label: "Stage", value: "recap" }] },
            { kind: "text", text: "collapsed note" },
        ],
    });
    const component = renderRecord(
        fixture.renderer,
        value,
        { expanded: false, key: {} },
        fixture.theme,
    );

    const rows = plain(component.render(120));

    assert.match(rows[0]!, /\[\+\] more$/);
    assert.deepEqual(rows.slice(1), ["   Stage recap", "   collapsed note"]);
    for (const row of component.render(60)) assert.ok(visibleWidth(row) <= 60);
});

test("records without blocks or without a surface key offer no hint and ignore clicks", (t) => {
    const fixture = recordFixture(t);

    const noBlocks = renderRecord(
        fixture.renderer,
        record({ blocks: [], collapsedBlocks: [{ kind: "text", text: "note" }] }),
        { expanded: false, key: {} },
        fixture.theme,
    );
    const noBlocksRows = plain(noBlocks.render(120));
    assert.doesNotMatch(noBlocksRows[0]!, /\[\+\] more/);
    assert.deepEqual(noBlocksRows.slice(1), ["   note"]);
    assert.equal(noBlocks.handleMouse?.(clickEvent(0, 1)), undefined);

    const noKey = renderRecord(fixture.renderer, record(), { expanded: false }, fixture.theme);
    assert.doesNotMatch(plain(noKey.render(120))[0]!, /\[\+\] more/);
    assert.equal(noKey.handleMouse?.(clickEvent(0, 1)), undefined);

    const openWithoutKey = renderRecord(
        fixture.renderer,
        record(),
        { expanded: true },
        fixture.theme,
    );
    const openRows = plain(openWithoutKey.render(60));
    assert.ok(
        openRows.every((row) => row.startsWith("│ ")),
        "The open record still frames its body",
    );
    assert.doesNotMatch(openRows.join("\n"), /\[-\] less/);
    assert.equal(openWithoutKey.handleMouse?.(clickEvent(1, 5)), undefined);
});

test("expanded records frame the heading and every block row on the card background", (t) => {
    const fixture = recordFixture(t);
    const component = renderRecord(
        fixture.renderer,
        record(),
        { expanded: true, key: {} },
        fixture.theme,
    );

    const rendered = component.render(60);
    const rows = plain(rendered);
    const background = fixture.theme.getBgAnsi(config.expandedCardBackground);

    assert.equal(rows.length, 3, "The open record shows its section and text rows");
    for (const [index, row] of rows.entries()) {
        assert.ok(row.startsWith("│ "), `row ${index} opens the frame: ${JSON.stringify(row)}`);
        assert.ok(row.endsWith(" "), `row ${index} closes the frame: ${JSON.stringify(row)}`);
        assert.equal(visibleWidth(row), 60, `row ${index} fills the width`);
        assert.ok(
            rendered[index]!.includes(background),
            `row ${index} carries the card background`,
        );
    }
    assert.ok(rows[0]!.trimEnd().endsWith("[-] less"));
    assert.ok(
        rows.includes(`│ SUMMARY ${"─".repeat(49)} `),
        "The section label keeps its rule inside the frame",
    );
    assert.ok(rows.includes(`│ Two files changed${" ".repeat(40)} `));
});

test("a hint click opens the record, a click inside closes it and a rebuilt card keeps the state", (t) => {
    const fixture = recordFixture(t);
    const key = {};
    const options = { expanded: false, key };
    const component = renderRecord(fixture.renderer, record(), options, fixture.theme);
    const collapsed = plain(component.render(120));

    const opened = clickAt(component, collapsed, "[+] more");
    const expanded = plain(component.render(120));

    assert.deepEqual(opened, { handled: true, render: true });
    assert.ok(expanded[0]!.includes("[-] less"));
    assert.ok(!expanded.some((row) => row.includes("[+] more")));
    assert.ok(expanded.some((row) => row.includes("Two files changed")));

    // Pi rebuilds a custom message's component on invalidations; the keyed state survives.
    const rebuilt = renderRecord(fixture.renderer, record(), options, fixture.theme);
    assert.deepEqual(plain(rebuilt.render(120)), expanded);

    const closed = component.handleMouse?.(clickEvent(2, 5));
    assert.deepEqual(closed, { handled: true, render: true });
    assert.deepEqual(plain(component.render(120)), collapsed);
});

test("hovering the hint paints it on the active surface and leaving restores the dim hint", (t) => {
    const fixture = recordFixture(t);
    const component = renderRecord(
        fixture.renderer,
        record(),
        { expanded: false, key: {} },
        fixture.theme,
    );
    const rows = plain(component.render(120));
    const column = rows[0]!.indexOf("[+] more");

    const hovered = component.handleMouse?.(moveEvent(0, column));
    const hoveredRow = component.render(120)[0]!;

    assert.deepEqual(hovered, { handled: true, render: true });
    assert.ok(hoveredRow.includes(hoverText(fixture.theme, "[+] more")));
    assert.ok(!hoveredRow.includes(fixture.theme.fg("dim", "[+] more")));

    const left = component.handleMouse?.(moveEvent(0, 1));
    const restingRow = component.render(120)[0]!;

    assert.deepEqual(left, { handled: true, render: true });
    assert.ok(restingRow.includes(fixture.theme.fg("dim", "[+] more")));
    assert.ok(!restingRow.includes(hoverText(fixture.theme, "[+] more")));
});

test("disabling fullscreen mouse turns off record hover and clicks", (t) => {
    const fixture = recordFixture(t);
    setConfig({ ...config, fullscreenMouse: false });
    const component = renderRecord(
        fixture.renderer,
        record(),
        { expanded: false, key: {} },
        fixture.theme,
    );
    const collapsed = plain(component.render(120));
    const column = collapsed[0]!.indexOf("[+] more");

    const clicked = clickAt(component, collapsed, "[+] more");
    const hovered = component.handleMouse?.(moveEvent(0, column));

    assert.equal(clicked, undefined);
    assert.equal(hovered, undefined);
    assert.deepEqual(plain(component.render(120)), collapsed);
});

test("clipped blocks offer the full output browser with the record's title and text", async (t) => {
    const fixture = recordFixture(t);
    const text = numbered(12);
    const value = record({
        blocks: [{ kind: "text", text, maxLines: 3 }],
        fullOutput: { title: "Recap · full output", text },
    });
    const component = renderRecord(
        fixture.renderer,
        value,
        { expanded: true, key: {} },
        fixture.theme,
    );
    const rendered = component.render(100);
    const rows = plain(rendered);

    assert.ok(!rows.join("\n").includes("output line 12"), "The card itself clips the text");
    assert.ok(
        rendered.some((row) => row.includes(fixture.theme.fg("dim", HIDDEN_OUTPUT))),
        "The clipped card offers the browser row",
    );

    const opened = clickAt(component, rows, HIDDEN_OUTPUT);
    await fixture.settle();
    const panel = fixture.browser();

    assert.deepEqual(opened, { handled: true, render: true });
    assert.ok(panel, "The click opens Core Theme's output browser");
    const panelRows = plain(panel.render(120));
    assert.ok(
        panelRows.some((row) => row.includes("Recap · full output")),
        "The browser title",
    );
    assert.ok(
        panelRows.some((row) => row.includes("output line 12")),
        "The browser holds all lines",
    );
});

test("blocks that fit render no output row and clicking the open card only closes it", (t) => {
    const fixture = recordFixture(t);
    const component = renderRecord(
        fixture.renderer,
        record({
            blocks: [{ kind: "text", text: "short output" }],
            fullOutput: { text: "short output" },
        }),
        { expanded: true, key: {} },
        fixture.theme,
    );
    const rows = plain(component.render(100));

    assert.ok(rows.some((row) => row.includes("short output")));
    assert.ok(!rows.join("\n").includes(HIDDEN_OUTPUT));

    const clicked = component.handleMouse?.(clickEvent(1, 5));

    assert.deepEqual(clicked, { handled: true, render: true });
    assert.equal(fixture.browser(), undefined, "No browser opens without truncation");
});

test("record rows never exceed their width from one to one hundred twenty columns", (t) => {
    const fixture = recordFixture(t);
    const value = record({
        title: "Recap with a deliberately long title",
        summary: "many sections in total",
        detail: "65ms",
        fullOutput: { text: numbered(40) },
        collapsedBlocks: [
            { kind: "meta", items: [{ label: "运行阶段", value: "阶段值 ".repeat(6) }] },
            { kind: "text", text: "宽字符文本 ".repeat(20) },
        ],
        blocks: [
            { kind: "section", title: "summary" },
            { kind: "text", text: `${"x".repeat(200)}\n${"宽字符".repeat(40)}`, maxLines: 4 },
            {
                kind: "fields",
                items: [
                    { label: "文件", value: "src/".repeat(40) },
                    { label: "备注", value: "宽字符".repeat(30) },
                ],
            },
            {
                kind: "qa",
                items: [
                    { header: "问题", question: "这个记录能渲染多宽？", answer: "答案".repeat(30) },
                ],
            },
        ],
    });

    for (const expanded of [false, true]) {
        const component = renderRecord(
            fixture.renderer,
            value,
            { expanded, key: {} },
            fixture.theme,
        );
        for (let width = 1; width <= 120; width++) {
            const rows = component.render(width);
            assert.ok(rows.length > 0, `expanded=${expanded} width=${width} renders rows`);
            for (const row of rows)
                assert.ok(
                    visibleWidth(row) <= width,
                    `expanded=${expanded} width=${width}: ${JSON.stringify(stripVTControlCharacters(row))} is ${visibleWidth(row)} columns`,
                );
        }
    }
});

test("unknown tones and non-string meta values fall back instead of breaking the card", (t) => {
    const fixture = recordFixture(t);
    const theme = fixture.theme;
    const blocks = [
        {
            kind: "meta",
            items: [
                { label: "Status", value: "done", tone: "purple" },
                { label: "Count", value: 42 },
            ],
        },
        { kind: "text", text: "body text", tone: "purple" },
        { kind: "fields", items: [{ label: "File", value: "alpha.ts", tone: "purple" }] },
        {
            kind: "qa",
            items: [{ header: "Check", question: "Ready?", answer: "yes", answerTone: "purple" }],
        },
    ] as unknown as LuneToolBlock[];
    const value = record({ detail: "65ms", detailTone: "purple" as unknown as LuneTone, blocks });
    const component = renderRecord(fixture.renderer, value, { expanded: true, key: {} }, theme);

    let rendered: readonly string[] = [];
    assert.doesNotThrow(() => {
        rendered = component.render(100);
    }, "unknown tones never crash the card");

    const text = plain(rendered).join("\n");
    assert.match(text, /body text/);
    assert.match(text, /alpha\.ts/);
    assert.match(text, /Ready\?/);
    assert.match(text, /yes/);
    assert.match(text, /Status done/);
    assert.ok(
        rendered.some((row) => row.includes(theme.fg("dim", "65ms"))),
        "an unknown detail tone dims like the default detail",
    );
    assert.ok(
        rendered.some((row) => row.includes(theme.fg("text", "body text"))),
        "an unknown text tone falls back to body text",
    );
    assert.ok(
        rendered.some((row) => row.includes(theme.fg("text", "yes"))),
        "an unknown QA tone falls back to body text",
    );
    for (const row of rendered) assert.ok(visibleWidth(row) <= 100);
});

test("a block that throws while rendering degrades to one sanitized title row", (t) => {
    const fixture = recordFixture(t);
    const throwing = {
        get kind(): "text" {
            throw new Error("block render fault");
        },
    } as unknown as LuneToolBlock;
    const value = record({ title: "Recap \x1b[2Jboom", blocks: [throwing] });
    const component = renderRecord(
        fixture.renderer,
        value,
        { expanded: true, key: {} },
        fixture.theme,
    );

    let rendered: readonly string[] = [];
    assert.doesNotThrow(() => {
        rendered = component.render(60);
    }, "a block fault never escapes the card");

    assert.equal(rendered.length, 1, "the fallback is a single row");
    const row = rendered[0]!;
    assert.ok(visibleWidth(row) <= 60, "the fallback stays within the width");
    assert.ok(row.includes("Recap boom"), row);
    assert.doesNotMatch(row, /[\r\n\t\x1b]/);
});

test("a theme fault while building the render key still yields one sanitized title row", (t) => {
    const fixture = recordFixture(t);
    // The key reads theme.colors before lines() builds a card, so this fault has its own entry point.
    const theme = Object.create(fixture.theme, {
        colors: {
            get() {
                throw new Error("theme colors fault");
            },
        },
    }) as Theme;
    const value = record({ title: "Recap \x1b[2Jboom", blocks: [{ kind: "text", text: "body" }] });
    const component = renderRecord(fixture.renderer, value, { expanded: true, key: {} }, theme);

    let rendered: readonly string[] = [];
    assert.doesNotThrow(() => {
        rendered = component.render(6);
    }, "a theme fault never escapes the card");

    assert.equal(rendered.length, 1, "the fallback is a single row");
    const row = rendered[0]!;
    assert.ok(visibleWidth(row) <= 6, "the fallback stays within the narrow width");
    assert.ok(row.startsWith("Recap"), row);
    assert.ok(row.endsWith("…"), `a narrow width truncates the title: ${JSON.stringify(row)}`);
    assert.doesNotMatch(row, /[\r\n\t\x1b]/);
});

test("tokens read every stage, ink, control border, surface and paint from the Lune palette vars", (t) => {
    const fixture = recordFixture(t);
    const lune = createPalette("pi-core-dark", fixture.theme);
    const vars = palettes["pi-core-dark"].definition.vars;
    const themeTokens = tokens(fixture.renderer, lune);

    for (const stage of STAGES) {
        const expected = colorToHex(parseColor(vars[stage]!)).toLowerCase();
        const actual = colorToHex(themeTokens.stageColor(stage)).toLowerCase();
        assert.equal(actual, expected, `${stage} stage color comes from the palette`);
        assert.equal(
            themeTokens.stageText(stage, "label"),
            lune.style("label", { fg: parseColor(vars[stage]!) }),
            `${stage} stage text uses the palette stage color`,
        );
    }

    assert.equal(colorToHex(themeTokens.inkColor()).toLowerCase(), vars.ink!.toLowerCase());
    assert.equal(
        themeTokens.inkText("L U N E"),
        lune.style("L U N E", { fg: parseColor(vars.ink!) }),
    );
    assert.equal(
        colorToHex(themeTokens.controlBorderColor()).toLowerCase(),
        vars.controlBorder!.toLowerCase(),
    );
    assert.equal(
        surfaceHex(themeTokens.surface("surfaceRaised")),
        vars.surfaceRaised!.toLowerCase(),
    );
    assert.equal(
        surfaceHex(themeTokens.surface("surfaceActive")),
        vars.surfaceActive!.toLowerCase(),
    );

    const raised = backgroundAnsi(parseColor(vars.surfaceRaised!), lune.getColorMode());
    const line = "report body";
    assert.equal(themeTokens.paintRow(line, "surfaceRaised"), `${raised}${line}\x1b[49m`);
    const nested = themeTokens.paintRow(
        lune.style("A", { fg: "accent", bg: "selectedBg" }),
        "surfaceRaised",
    );
    assert.equal(stripVTControlCharacters(nested), "A");
    assert.ok(nested.startsWith(raised));
    assert.ok(nested.includes(`\x1b[49m${raised}`), "Inner resets restore the raised surface");
    assert.ok(nested.endsWith("\x1b[49m"));
});

test("tokens fall back to Pi's semantic colors and tokens for non-Lune themes", (t) => {
    const fixture = recordFixture(t);
    const theme = fixture.theme;
    const themeTokens = tokens(fixture.renderer, theme);

    for (const stage of STAGES) {
        const expected = colorToHex(theme.colors[STAGE_FALLBACKS[stage]]).toLowerCase();
        const actual = colorToHex(themeTokens.stageColor(stage)).toLowerCase();
        assert.equal(actual, expected, `${stage} falls back to ${STAGE_FALLBACKS[stage]}`);
    }
    assert.equal(colorToHex(themeTokens.inkColor()), colorToHex(theme.colors.text));
    assert.equal(themeTokens.inkText("ink"), theme.style("ink", { fg: theme.colors.text }));
    assert.equal(colorToHex(themeTokens.controlBorderColor()), colorToHex(theme.colors.border));

    assert.equal(themeTokens.surface("surfaceRaised"), "userMessageBg");
    assert.equal(themeTokens.surface("surfaceActive"), "selectedBg");
    const line = "fallback row";
    assert.equal(
        themeTokens.paintRow(line, "surfaceRaised"),
        `${theme.getBgAnsi("userMessageBg")}${line}\x1b[49m`,
    );
    assert.equal(
        themeTokens.paintRow(line, "surfaceActive"),
        `${theme.getBgAnsi("selectedBg")}${line}\x1b[49m`,
    );
});
