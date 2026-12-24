import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import {
    createReadToolDefinition,
    initTheme,
    ToolExecutionComponent,
    type ExtensionAPI,
    type ExtensionContext,
    type Theme,
    type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import {
    Container,
    Text,
    visibleWidth,
    type Component,
    type Terminal,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import {
    getThemeByName,
    setThemeInstance,
} from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { DEFAULT_CONFIG, config, setConfig } from "../src/config/config.ts";
import {
    LUNE_TOOL_PRESENTERS,
    lookupToolPresenter,
    registerToolPresenter,
    type LuneTone,
    type LuneToolPresenter,
    type LuneToolPresenterContext,
    type LuneToolPresenterRegistry,
    type LuneToolSubject,
} from "../src/protocol.ts";
import { presentToolHeading } from "../src/renderer/tool/presentation.ts";
import { createThemeRendererHost } from "../src/renderer/index.ts";
import { WriteExecutionMetadataStore } from "../src/renderer/tool/diff/write-execution.ts";
import { stageText } from "../src/ui/style.ts";
import { enableBoldStyling } from "./harness/theme.ts";

type Resolver = Parameters<ExtensionAPI["registerToolRenderer"]>[0];
type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
type UiHost = {
    mode: string;
    terminal: Terminal;
    children: Component[];
    requestRender(): void;
};

// Color assertions compare against the same theme instance, so truecolor keeps tones from quantizing together.
function fixture(t: TestContext) {
    const previousConfig = { ...config, excludeRenderers: [...config.excludeRenderers] };
    const previousRegistry = Object.getOwnPropertyDescriptor(globalThis, LUNE_TOOL_PRESENTERS);
    const previousColorTerm = process.env.COLORTERM;
    process.env.COLORTERM = "truecolor";
    initTheme("dark");
    const theme = getThemeByName("dark")!;
    setThemeInstance(theme);
    setConfig({ ...DEFAULT_CONFIG, mode: "on", editDiffCollapsedLines: 0 });

    const chat = new Container();
    const widgets = new Map<string, Component>();
    let resolver!: Resolver;
    const api = {
        registerToolRenderer(value: Resolver) {
            resolver = value;
        },
        on() {
            return () => {};
        },
    } as unknown as ExtensionAPI;
    const terminal: Terminal = {
        columns: 120,
        rows: 40,
        kittyProtocolActive: false,
        start() {},
        stop() {},
        drainInput: async () => {},
        write() {},
        moveBy() {},
        hideCursor() {},
        showCursor() {},
        clearLine() {},
        clearFromCursor() {},
        clearScreen() {},
        setTitle() {},
        setProgress() {},
        setProgramStatus() {},
    };
    let outputPanel: Component | undefined;
    let outputReady: ((panel: Component) => void) | undefined;
    // The output browser renders its Esc footer only once the requested text arrived.
    const checkOutput = () => {
        if (
            outputPanel &&
            outputReady &&
            lines(outputPanel).some((line) => line.includes("Esc close"))
        ) {
            outputReady(outputPanel);
            outputReady = undefined;
        }
    };
    const tui: UiHost = {
        mode: "fullscreen",
        terminal,
        children: [chat],
        requestRender() {
            checkOutput();
        },
    };
    const context = {
        cwd: process.cwd(),
        mode: "tui",
        hasUI: true,
        ui: {
            theme,
            setWidget(key: string, factory?: (host: UiHost, current: Theme) => Component) {
                if (factory) widgets.set(key, factory(tui, theme));
                else widgets.delete(key);
            },
            onTerminalInput() {
                return () => {};
            },
            notify() {},
            custom(
                factory: (
                    host: UiHost,
                    current: Theme,
                    keys: unknown,
                    done: () => void,
                ) => Component,
            ) {
                return new Promise<void>((resolve) => {
                    outputPanel = factory(tui, theme, {}, () => {
                        outputPanel = undefined;
                        resolve();
                    });
                });
            },
        },
    } as unknown as ExtensionContext;
    const mounted = createThemeRendererHost(api, new WriteExecutionMetadataStore()).mount(context);
    t.after(() => {
        mounted.dispose();
        setConfig(previousConfig);
        if (previousColorTerm === undefined) delete process.env.COLORTERM;
        else process.env.COLORTERM = previousColorTerm;
        if (previousRegistry)
            Object.defineProperty(globalThis, LUNE_TOOL_PRESENTERS, previousRegistry);
        else delete (globalThis as Record<symbol, unknown>)[LUNE_TOOL_PRESENTERS];
    });

    const nativeTools = new Map(
        [createReadToolDefinition(process.cwd())].map((tool) => [tool.name, tool] as const),
    );
    let sequence = 0;
    const create = (name: string, args: Record<string, unknown>) => {
        const renderers = resolver(name, () => nativeTools.get(name) as ToolRenderers | undefined);
        return new ToolExecutionComponent(
            name,
            `tool-${sequence++}`,
            args,
            { showImages: false },
            renderers,
            tui as never,
            process.cwd(),
        );
    };
    const add = (
        name: string,
        args: Record<string, unknown> = { path: "file.ts" },
        result: Result = {
            content: [{ type: "text", text: "first line\nsecond line" }],
            details: undefined,
        },
        separator = true,
    ) => {
        const card = create(name, args);
        card.markExecutionStarted();
        card.setArgsComplete();
        card.updateResult({ ...result, isError: false });
        if (separator) chat.addChild(new Text("Separator", 0, 0));
        chat.addChild(card);
        return card;
    };
    // Pi mounts a card while the model still writes its arguments: no result and no execution.
    const stream = (name: string, args: Record<string, unknown> = { path: "file.ts" }) => {
        const card = create(name, args);
        chat.addChild(new Text("Separator", 0, 0));
        chat.addChild(card);
        return card;
    };
    const target = (card: Component) =>
        chat.children.find(
            (component) => component instanceof Container && component.children.includes(card),
        ) ?? card;
    return {
        add,
        stream,
        target,
        theme,
        lines: (component: Component, width = 120) => lines(component, width),
        nextOutput: () =>
            new Promise<Component>((resolve) => {
                outputReady = resolve;
            }),
    };
}

function lines(component: Component, width = 120) {
    return component.render(width).map(stripVTControlCharacters);
}

function click(component: Component, row: number, column: number, width = 120) {
    const height = component.render(width).length;
    return component.handleMouse?.({
        type: "click",
        button: "left",
        x: column,
        y: row,
        screenX: column,
        screenY: row,
        width,
        height,
    } as TuiMouseEvent);
}

function resetPresenterRegistry(t: TestContext) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, LUNE_TOOL_PRESENTERS);
    delete (globalThis as Record<symbol, unknown>)[LUNE_TOOL_PRESENTERS];
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, LUNE_TOOL_PRESENTERS, previous);
        else delete (globalThis as Record<symbol, unknown>)[LUNE_TOOL_PRESENTERS];
    });
}

function presenterRegistry() {
    return (globalThis as Record<symbol, unknown>)[
        LUNE_TOOL_PRESENTERS
    ] as LuneToolPresenterRegistry;
}

test("the presenter registry is created on first registration and looked up by tool name", (t) => {
    resetPresenterRegistry(t);
    const presenter: LuneToolPresenter = {
        version: 1,
        presentHeading: () => ({ summary: "demo" }),
    };

    assert.equal(lookupToolPresenter("lune_demo"), undefined);
    assert.equal(
        (globalThis as Record<symbol, unknown>)[LUNE_TOOL_PRESENTERS],
        undefined,
        "a lookup alone does not create the registry",
    );

    const release = registerToolPresenter("lune_demo", presenter);
    t.after(release);
    const registry = presenterRegistry();
    assert.equal(registry.version, 1);
    assert.ok(registry.presenters instanceof Map);
    assert.equal(lookupToolPresenter("lune_demo"), presenter);
    assert.equal(lookupToolPresenter("another_tool"), undefined);
});

test("releasing a replaced presenter keeps the newer owner and ignores a repeated release", (t) => {
    resetPresenterRegistry(t);
    const first: LuneToolPresenter = {
        version: 1,
        presentHeading: () => ({ summary: "first" }),
    };
    const second: LuneToolPresenter = {
        version: 1,
        presentHeading: () => ({ summary: "second" }),
    };

    const releaseFirst = registerToolPresenter("lune_demo", first);
    const releaseSecond = registerToolPresenter("lune_demo", second);
    assert.equal(lookupToolPresenter("lune_demo"), second, "the newer presenter replaces the old");

    releaseFirst();
    assert.equal(
        lookupToolPresenter("lune_demo"),
        second,
        "a stale release does not remove the newer owner",
    );

    releaseSecond();
    assert.equal(lookupToolPresenter("lune_demo"), undefined);
    releaseSecond();
    assert.equal(lookupToolPresenter("lune_demo"), undefined);
});

test("a heading passes on the subjects that have an id, with single-line labels and details", () => {
    const subjects = (values: LuneToolSubject[]) =>
        presentToolHeading(
            {} as Theme,
            { version: 1, presentHeading: () => ({ subjects: values }) },
            {} as LuneToolPresenterContext,
        )?.subjects;

    const actual = subjects([
        { id: "a", label: "one\n\x1b[2Jtwo", status: "running", detail: "up\nhere" },
        { id: "", label: "no id" },
    ]);
    const expected = [{ id: "a", status: "running", label: "one two", detail: "up here" }];

    assert.deepEqual(actual, expected);
    assert.equal(subjects([{ id: "" }]), undefined);
});

test("a presenter overrides the tool heading summary, stage, status, and styled detail", (t) => {
    const runtime = fixture(t);
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentHeading: () => ({
                summary: "presenter summary",
                stage: "agent",
                status: "waiting",
                detail: "42 rows",
                detailTone: "success",
            }),
        }),
    );
    const card = runtime.add("lune_demo", { path: "alpha.ts" });

    const heading = card
        .render(120)
        .find((row) => stripVTControlCharacters(row).includes("lune_demo"));
    assert.ok(heading, "the heading row renders");
    const plain = stripVTControlCharacters(heading);
    assert.match(plain, /╭ \? lune_demo {2}presenter summary/);
    assert.ok(
        heading.includes(runtime.theme.fg("warning", "?")),
        "the waiting status override drives the warning mark",
    );
    assert.ok(
        heading.includes(stageText(runtime.theme, "agent", "lune_demo")),
        "the stage override colors the tool name",
    );
    assert.ok(
        heading.includes(runtime.theme.fg("success", "42 rows")),
        "the detail tone styles the replacement detail",
    );
    assert.doesNotMatch(plain, /alpha\.ts/, "the custom summary replaces the generic one");
    assert.doesNotMatch(plain, /2 lines/, "the replacement detail suppresses the generic count");
});

test("an explicit empty detail suppresses the line count while a plain presenter detail stays dim", (t) => {
    const runtime = fixture(t);
    const renderHeading = (presenter: LuneToolPresenter) => {
        const release = registerToolPresenter("lune_demo", presenter);
        try {
            return runtime.add("lune_demo", { path: "alpha.ts" }).render(120);
        } finally {
            release();
        }
    };

    const suppressed = renderHeading({ version: 1, presentHeading: () => ({ detail: "" }) });
    assert.doesNotMatch(
        suppressed.map(stripVTControlCharacters).join("\n"),
        /2 lines/,
        "an empty detail string suppresses the generic line count",
    );

    const rendered = renderHeading({
        version: 1,
        presentHeading: () => ({ detail: "custom detail" }),
    });
    const heading = rendered.find((row) => stripVTControlCharacters(row).includes("custom detail"));
    assert.ok(heading, "the plain detail renders");
    assert.ok(
        heading.includes(runtime.theme.fg("dim", "custom detail")),
        "meta dims a detail without a tone",
    );
});

test("an unknown presenter detail tone falls back to the dim detail", (t) => {
    const runtime = fixture(t);
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentHeading: () => ({
                detail: "custom detail",
                detailTone: "purple" as unknown as LuneTone,
            }),
        }),
    );
    const rendered = runtime.add("lune_demo", { path: "alpha.ts" }).render(120);
    const heading = rendered.find((row) => stripVTControlCharacters(row).includes("custom detail"));

    assert.ok(heading, "the plain detail renders");
    assert.ok(
        heading.includes(runtime.theme.fg("dim", "custom detail")),
        "an unknown tone dims like a detail without a tone",
    );
});

test("a pre-styled detail keeps the presenter's SGR instead of the detail tone", (t) => {
    const runtime = fixture(t);
    const styled = runtime.theme.fg("accent", "styled detail");
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentHeading: () => ({ detail: styled, detailTone: "error" }),
        }),
    );
    const heading = runtime
        .add("lune_demo", { path: "alpha.ts" })
        .render(120)
        .find((row) => stripVTControlCharacters(row).includes("styled detail"));
    assert.ok(heading, "the pre-styled detail renders");
    assert.ok(heading.includes(styled), "the presenter's own SGR survives");
    assert.ok(
        !heading.includes(runtime.theme.getFgAnsi("error")),
        "the detail tone never overrides pre-styled text",
    );
});

test("a presenter that throws falls back to the generic heading and expanded body", (t) => {
    const runtime = fixture(t);
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentHeading() {
                throw new Error("heading fault");
            },
            presentExpanded() {
                throw new Error("expanded fault");
            },
        }),
    );
    const card = runtime.add("lune_demo", { path: "alpha.ts" });
    card.setExpanded(true);

    assert.doesNotThrow(() => card.render(120), "presenter faults never escape the card");
    const text = runtime.lines(card).join("\n");
    assert.match(text, /alpha\.ts/, "the generic summary remains");
    assert.match(text, /2 lines/, "the generic detail remains");
    assert.match(text, /INPUT/, "the generic input section remains");
    assert.match(text, /OUTPUT/, "the generic output section remains");
    assert.match(text, /first line/, "the generic output preview remains");
});

test("an expanded presenter renders every structured block kind instead of generic sections", (t) => {
    const runtime = fixture(t);
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentExpanded: () => ({
                blocks: [
                    {
                        kind: "meta",
                        items: [
                            { label: "Model", value: "lune-1" },
                            { label: "Tokens", value: "   " },
                        ],
                    },
                    { kind: "section", title: "details" },
                    {
                        kind: "fields",
                        items: [
                            { label: "Path", value: "src/file.ts" },
                            { label: "Mode", value: "full", tone: "accent" },
                        ],
                    },
                    {
                        kind: "qa",
                        items: [{ header: "Review", question: "Ship it?", answer: "Yes" }],
                    },
                    { kind: "markdown", text: "## Notes\n\nMarkdown body" },
                    { kind: "text", text: "Plain note", tone: "warning" },
                ],
            }),
        }),
    );
    const card = runtime.add(
        "lune_demo",
        { path: "alpha.ts" },
        {
            content: [{ type: "text", text: "generic-output-token" }],
            details: undefined,
        },
    );
    card.setExpanded(true);

    const rendered = card.render(120);
    const text = rendered.map(stripVTControlCharacters).join("\n");
    assert.match(text, /Model lune-1/);
    assert.doesNotMatch(text, /Tokens/, "an empty meta value emits nothing");
    assert.match(text, /DETAILS/, "the section label is an uppercase index label");
    assert.match(text, /Path {2}src\/file\.ts/);
    assert.ok(
        rendered.some((row) => row.includes(runtime.theme.fg("accent", "full"))),
        "a field tone colors its value",
    );
    assert.match(text, /Review · Ship it\?/);
    assert.match(text, / {2}› Yes/);
    assert.ok(
        rendered.some((row) => row.includes(runtime.theme.fg("accent", "›"))),
        "the answer lead uses the accent tone",
    );
    assert.match(text, /Notes/);
    assert.match(text, /Markdown body/);
    assert.ok(
        rendered.some((row) => row.includes(runtime.theme.fg("warning", "Plain note"))),
        "a text block tone colors its body",
    );
    assert.doesNotMatch(text, /generic-output-token/, "structured blocks replace the raw output");
    assert.doesNotMatch(text, /INPUT|OUTPUT/, "structured blocks replace the generic sections");
    const order = [
        "Model lune-1",
        "DETAILS",
        "Path  src/file.ts",
        "Review · Ship it?",
        "Markdown body",
        "Plain note",
    ].map((token) => text.indexOf(token));
    assert.ok(
        order.every((index) => index >= 0),
        "every block kind rendered",
    );
    assert.deepEqual(
        [...order].sort((left, right) => left - right),
        order,
        "blocks keep the presenter order",
    );
});

test("structured bodies render once while the same card moves from running to partial and final results", (t) => {
    const runtime = fixture(t);
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            // The call slot has no result of its own; it reads the shared Pi state.
            presentHeading: (context) => ({
                summary: !context.result
                    ? "running summary"
                    : context.isPartial
                      ? "partial summary"
                      : "final summary",
            }),
            presentExpanded: () => ({ blocks: [{ kind: "text", text: "unique-body-token" }] }),
        }),
    );
    const card = runtime.stream("lune_demo", { path: "alpha.ts" });
    card.markExecutionStarted();
    card.setArgsComplete();
    card.setExpanded(true);

    const streaming = runtime.lines(card).join("\n");
    assert.equal(
        (streaming.match(/unique-body-token/g) ?? []).length,
        1,
        "the call slot renders the structured body while the tool runs",
    );
    assert.match(streaming, /running summary/);
    assert.doesNotMatch(streaming, /INPUT/, "structured blocks skip the generic input section");

    card.updateResult(
        {
            content: [{ type: "text", text: "partial output text" }],
            details: undefined,
            isError: false,
        },
        true,
    );
    const partial = runtime.lines(card).join("\n");
    assert.equal(
        (partial.match(/unique-body-token/g) ?? []).length,
        1,
        "only the result slot renders the structured body after the first partial result",
    );
    assert.match(partial, /partial summary/);
    assert.doesNotMatch(partial, /INPUT|partial output text/);

    card.updateResult(
        {
            content: [{ type: "text", text: "final output text" }],
            details: undefined,
            isError: false,
        },
        false,
    );
    const finished = runtime.lines(card).join("\n");
    assert.equal(
        (finished.match(/unique-body-token/g) ?? []).length,
        1,
        "the structured body still renders once after the final result",
    );
    assert.equal(
        (finished.match(/lune_demo/g) ?? []).length,
        1,
        "the call slot renders a single heading",
    );
    assert.match(finished, /final summary/);
    assert.doesNotMatch(finished, /partial summary|running summary/);
    assert.doesNotMatch(finished, /final output text/, "structured blocks replace the raw output");
});

test("an empty structured block list keeps the generic input and output sections", (t) => {
    const runtime = fixture(t);
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentExpanded: () => ({ blocks: [] }),
        }),
    );
    const card = runtime.add("lune_demo", { path: "alpha.ts" });
    card.setExpanded(true);

    const text = runtime.lines(card).join("\n");
    assert.match(text, /alpha\.ts/);
    assert.match(text, /INPUT/, "an empty block list falls back to the generic input");
    assert.match(text, /OUTPUT/, "an empty block list falls back to the generic output");
    assert.match(text, /first line/);
});

test("a truncated structured body opens the presenter's full output with its custom title", async (t) => {
    const runtime = fixture(t);
    const record = Array.from({ length: 12 }, (_, index) => `record-line-${index}`).join("\n");
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentExpanded: () => ({
                blocks: [{ kind: "text", text: record, maxLines: 2 }],
                fullOutput: { title: "record · full output", text: `${record}\nrecord-line-end` },
            }),
        }),
    );
    const card = runtime.add("lune_demo", { path: "alpha.ts" });
    card.setExpanded(true);

    const plain = lines(card);
    const text = plain.join("\n");
    assert.match(text, /record-line-0/);
    assert.match(text, /record-line-1/);
    assert.doesNotMatch(text, /record-line-11/, "the block stops at its max lines");
    const row = plain.findIndex((line) => line.includes("[+] more output · open full output"));
    assert.ok(row >= 0, "a truncated structured body exposes the full output");

    const ready = runtime.nextOutput();
    click(card, row, plain[row]!.indexOf("[+] more"));
    const panel = await ready;
    const panelText = lines(panel).join("\n");
    assert.match(panelText, /record · full output/, "the browser uses the presenter title");
    assert.match(panelText, /record-line-11/, "the browser shows the complete presenter text");
    assert.match(panelText, /record-line-end/);
    panel.handleInput?.("\x1b");
});

test("a full output longer than the whole preview adds the browser row without block truncation", async (t) => {
    const runtime = fixture(t);
    const complete = Array.from({ length: 6 }, (_, index) => `full-line-${index}`).join("\n");
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentExpanded: () => ({
                blocks: [{ kind: "text", text: "short preview" }],
                fullOutput: { title: "demo · complete", text: complete },
            }),
        }),
    );
    const card = runtime.add("lune_demo", { path: "alpha.ts" });
    card.setExpanded(true);

    const plain = lines(card);
    const text = plain.join("\n");
    assert.match(text, /short preview/);
    assert.doesNotMatch(text, /full-line-0/, "the block itself is not truncated");
    const row = plain.findIndex((line) => line.includes("[+] more output · open full output"));
    assert.ok(row >= 0, "a longer full output still offers the browser");

    const ready = runtime.nextOutput();
    click(card, row, plain[row]!.indexOf("[+] more"));
    const panel = await ready;
    const panelText = lines(panel).join("\n");
    assert.match(panelText, /demo · complete/, "the browser keeps the presenter title");
    assert.match(panelText, /full-line-5/, "the browser shows the complete presenter text");
    panel.handleInput?.("\x1b");
});

test("a waiting child presenter drives the tool group header and keeps child overrides", (t) => {
    const runtime = fixture(t);
    t.after(
        registerToolPresenter("read", {
            version: 1,
            presentHeading: (context) =>
                context.args.path === "alpha.ts"
                    ? {
                          status: "waiting",
                          summary: "alpha summary",
                          stage: "agent",
                          detail: "row 7",
                          detailTone: "success",
                      }
                    : { summary: "beta summary", detail: "row 9" },
        }),
    );
    const first = runtime.add("read", { path: "alpha.ts" });
    runtime.add("read", { path: "beta.ts" }, undefined, false);
    const group = runtime.target(first);

    const rendered = group.render(120);
    const plain = rendered.map(stripVTControlCharacters);
    assert.match(plain[0]!, /╭ \? read {2}2 calls · 1 waiting/);
    assert.ok(
        rendered[0]!.includes(runtime.theme.fg("warning", "1 waiting")),
        "the waiting total uses the warning tone",
    );
    assert.ok(
        rendered[0]!.includes(runtime.theme.fg("warning", "?")),
        "the group heading shows the waiting mark",
    );

    const alpha = plain.findIndex((row) => row.includes("alpha summary"));
    assert.ok(alpha >= 0, "the waiting child keeps its custom summary");
    assert.match(plain[alpha]!, /├ \? read {2}alpha summary/);
    assert.ok(
        rendered[alpha]!.includes(runtime.theme.fg("success", "row 7")),
        "the child detail tone survives in the group",
    );
    assert.ok(
        rendered[alpha]!.includes(stageText(runtime.theme, "agent", "read")),
        "the child stage override colors the grouped tool name",
    );

    const beta = plain.findIndex((row) => row.includes("beta summary"));
    assert.ok(beta >= 0, "the settled child keeps its custom summary");
    assert.ok(
        rendered[beta]!.includes(runtime.theme.fg("dim", "row 9")),
        "an untinted child detail stays dim",
    );
    assert.ok(
        rendered[beta]!.includes(stageText(runtime.theme, "read", "read")),
        "a child without a stage override keeps the default stage",
    );
});

test("a child presenter stage participates in group heading inheritance", (t) => {
    const runtime = fixture(t);
    enableBoldStyling(t, runtime.theme);
    const first = runtime.add("read", { path: "alpha.ts" });
    runtime.add("grep", { pattern: "beta" }, undefined, false);
    const group = runtime.target(first);
    const heading = () => group.render(120)[0]!;
    const generic = runtime.theme.bold(runtime.theme.fg("toolTitle", "tools"));
    assert.ok(heading().includes(generic), "different default stages");

    const release = registerToolPresenter("grep", {
        version: 1,
        presentHeading: () => ({ stage: "read" }),
    });
    t.after(release);
    const expected = runtime.theme.bold(stageText(runtime.theme, "read", "tools"));
    assert.ok(heading().includes(expected), "presenter makes the stage uniform");

    release();
    assert.ok(heading().includes(generic), "releasing the override restores the mixed heading");
});

test("a nested presenter changes the composite heading stage without a new result", (t) => {
    const runtime = fixture(t);
    enableBoldStyling(t, runtime.theme);
    const name = "codemode";
    const card = runtime.add(
        name,
        {},
        {
            content: [],
            details: {
                calls: [
                    { name: "read", status: "done" },
                    { name: "edit", status: "done", args: JSON.stringify({ path: "alpha.ts" }) },
                ],
            },
        },
    );
    const heading = () =>
        card.render(120).find((row) => stripVTControlCharacters(row).includes(name));
    const generic = runtime.theme.bold(runtime.theme.fg("toolTitle", name));
    assert.ok(heading()?.includes(generic), "different default stages");

    const release = registerToolPresenter("edit", {
        version: 1,
        presentHeading: ({ args }) => (args.path === "alpha.ts" ? { stage: "read" } : undefined),
    });
    t.after(release);
    const expected = runtime.theme.bold(stageText(runtime.theme, "read", name));
    assert.ok(heading()?.includes(expected), "nested presenter resolves the common read stage");

    release();
    assert.ok(heading()?.includes(generic), "releasing the override restores the mixed heading");
});

test("the tool group cache invalidates when a presenter is registered, replaced, or released", (t) => {
    const runtime = fixture(t);
    const first = runtime.add("read", { path: "alpha.ts" });
    runtime.add("read", { path: "beta.ts" }, undefined, false);
    const group = runtime.target(first);
    const text = () => group.render(120).map(stripVTControlCharacters).join("\n");

    const initial = text();
    assert.match(initial, /alpha\.ts/);
    assert.doesNotMatch(initial, /summary-from-/);

    const releaseFirst = registerToolPresenter("read", {
        version: 1,
        presentHeading: () => ({ summary: "summary-from-a" }),
    });
    try {
        const registered = text();
        assert.match(registered, /summary-from-a/, "a registration invalidates cached rows");
        assert.doesNotMatch(registered, /alpha\.ts/);

        const releaseSecond = registerToolPresenter("read", {
            version: 1,
            presentHeading: () => ({ summary: "summary-from-b" }),
        });
        try {
            const replaced = text();
            assert.match(replaced, /summary-from-b/, "a replacement invalidates cached rows");
            assert.doesNotMatch(replaced, /summary-from-a/);
        } finally {
            releaseSecond();
        }

        const released = text();
        assert.match(released, /alpha\.ts/, "a release restores the generic summary");
        assert.doesNotMatch(released, /summary-from-/);
    } finally {
        releaseFirst();
    }
    assert.equal(text(), initial, "the stale release leaves the unregistered rows in place");
});

test("structured block text is sanitized and every rendered row stays inside the card width", (t) => {
    const runtime = fixture(t);
    const hostile =
        "\x1b]8;;https://example.invalid\x07linked\x1b]8;;\x07 \x1b[9;35mstrip-me\x1b[0m \u0007";
    t.after(
        registerToolPresenter("lune_demo", {
            version: 1,
            presentHeading: () => ({ summary: "sanitizer demo" }),
            presentExpanded: () => ({
                blocks: [
                    {
                        kind: "meta",
                        items: [
                            { label: "Blank", value: "  " },
                            { label: "Tone", value: "kept", tone: "accent" },
                        ],
                    },
                    {
                        kind: "fields",
                        items: [
                            { label: "", value: "hidden-field-value" },
                            { label: "Note", value: `${hostile} ${"word ".repeat(40)}` },
                        ],
                    },
                    { kind: "text", text: hostile },
                ],
            }),
        }),
    );
    const card = runtime.add("lune_demo", { path: "alpha.ts" });
    card.setExpanded(true);

    for (const width of [24, 40, 77, 120]) {
        const rendered = card.render(width);
        for (const row of rendered)
            assert.ok(
                visibleWidth(row) <= width,
                `a ${visibleWidth(row)} column row fits the ${width} column card`,
            );
        const content = rendered.filter((row) =>
            /linked|strip-me|word/.test(stripVTControlCharacters(row)),
        );
        assert.ok(content.length > 0, "the hostile text renders");
        for (const row of content) {
            assert.ok(
                !row.includes("\x1b]8;;"),
                "OSC hyperlinks from tool text never reach the card",
            );
            assert.ok(!row.includes("\x1b[9;35m"), "raw SGR from tool text is stripped");
            assert.ok(!row.includes("\u0007"), "control characters never reach the card");
        }
    }

    const text = runtime.lines(card, 40).join("\n");
    assert.match(text, /linked/);
    assert.match(text, /strip-me/);
    assert.doesNotMatch(text, /example\.invalid/, "the stripped OSC payload leaves no URL");
    assert.doesNotMatch(text, /hidden-field-value/, "a field without a label emits nothing");
});

test("a presenter's step words and voice reach the heading as safe text, or not at all", (t) => {
    const runtime = fixture(t);
    const present = (heading: object) =>
        presentToolHeading(
            runtime.theme,
            { version: 1, presentHeading: () => heading },
            {
                toolName: "lune_demo",
                toolCallId: "call",
                args: {},
                cwd: process.cwd(),
                isPartial: false,
                isError: false,
            },
        );

    const actual = present({
        told: { verb: "Set\n", live: "Setting\u0007", one: "watch" },
        voice: { name: "WATCH", mark: "◇", status: "two\nlines", items: ["a", 3, ""] },
    });
    assert.doesNotMatch(JSON.stringify(actual?.told), /\\[nu]/);
    assert.equal(actual?.voice?.status, "two lines");
    assert.deepEqual(actual?.voice?.items, ["a"]);

    for (const heading of [
        { told: { verb: "Set" }, voice: { name: "WATCH" } },
        { told: { verb: 1, one: "watch" }, voice: { name: "WATCH", mark: "◇" } },
        { told: "Set", voice: "WATCH" },
    ])
        assert.equal(present(heading), undefined, JSON.stringify(heading));
});
