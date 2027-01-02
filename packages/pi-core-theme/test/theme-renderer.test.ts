import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import {
    AssistantMessageComponent,
    CustomMessageComponent,
    getMarkdownTheme,
    type Theme,
    initTheme,
    ToolExecutionComponent,
    UserMessageComponent,
    createReadToolDefinition,
    createEditToolDefinition,
    createWriteToolDefinition,
    createBashToolDefinition,
    createFindToolDefinition,
    createGrepToolDefinition,
    createLsToolDefinition,
    createPowerShellToolDefinition,
    BashExecutionComponent,
    BranchSummaryMessageComponent,
    CompactionSummaryMessageComponent,
    type ExtensionAPI,
    type ExtensionContext,
    type ExtensionToolContext,
    type ToolDefinition,
    type ToolRenderers,
    SkillInvocationMessageComponent,
    type SlashCommandInfo,
} from "@earendil-works/pi-coding-agent";
import {
    Container,
    getCapabilities,
    hyperlink,
    Markdown,
    mixColors,
    setCapabilities,
    Spacer,
    Text,
    TuiAltScreen,
    type Terminal,
    visibleWidth,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import {
    getThemeByName,
    setThemeInstance,
} from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { CustomEntryComponent } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-entry.js";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
    THINKING_FPS,
    THINKING_FRAME_MS,
    thinkingFrame,
} from "../src/renderer/thinking-animation.ts";
import {
    commandName,
    commandSummary,
    fitSummary,
    toolBrief,
    toolSummary,
} from "../src/renderer/tool/summary.ts";
import { createPalette } from "../src/palette.ts";
import { palettes } from "../src/palettes/index.ts";
import { attentionCounts, renderToolLine } from "../src/renderer/tool/presentation.ts";
import { parseColor } from "@earendil-works/pi-tui";
import {
    hoverText,
    inkText,
    moonlightColor,
    SHOW_LESS,
    SHOW_MORE,
    stageText,
} from "../src/ui/style.ts";
import { CHANGE_LEAD, framedRow } from "../src/renderer/cards.ts";
import { changeFiles, phrase } from "../src/renderer/narrative.ts";
import {
    SPINE_GUTTER,
    SpineProse,
    SpineTracker,
    spineEnd,
    spineMoon,
    spineRail,
    spineStart,
} from "../src/renderer/spine.ts";
import { richDiffSummary } from "../src/renderer/tool/diff/index.ts";
import {
    createWriteMetadataAdapter,
    type WriteExecutionMeta,
} from "../src/renderer/tool/diff/write-execution.ts";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createThemeRendererHost } from "../src/renderer/index.ts";
import {
    luneThemeRenderer,
    registerToolPresenters,
    ThemedCard,
    type LuneRecord,
    type LuneVoice,
} from "@lune_99/pi-lune-extensions-core/theme";
import { config, DEFAULT_CONFIG, setConfig } from "../src/config/config.ts";
import { WriteExecutionMetadataStore } from "../src/renderer/tool/diff/write-execution.ts";
import { shikiHighlightCache } from "../src/renderer/tool/diff/shiki-highlight.ts";
import { TURN_VERBS } from "../src/renderer/thinking-animation.ts";
import { ACTIVITY_FRAME_MS } from "../src/renderer/tool/activity.ts";
import { workingStatusWidth } from "../src/ui/prompt-editor.ts";
import { sessionImages } from "../src/ui/image-placeholders.ts";
import { enableBoldStyling } from "./harness/theme.ts";

type Resolver = Parameters<ExtensionAPI["registerToolRenderer"]>[0];
type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
interface FixtureOptions {
    columns?: number;
    /** Pi's slash commands, which list the skills it has loaded. */
    commands?: SlashCommandInfo[];
    /** Names of the tools registered in Pi, which tell whether Lune Memory is loaded. */
    tools?: string[];
}
type StatusCall =
    | { method: "setWorkingMessage"; args: [string?] }
    | { method: "setWorkingIndicator"; args: [{ frames: string[] }?] };
function fixture(
    t: TestContext,
    mode: "on" | "narrative" = "on",
    nativeMouse = false,
    options: FixtureOptions = {},
) {
    const previous = { ...config, excludeRenderers: [...config.excludeRenderers] };
    // Color interpolation is only observable with truecolor; 256-color terminals quantize frames together.
    const previousColorTerm = process.env.COLORTERM;
    process.env.COLORTERM = "truecolor";
    t.after(() => {
        if (previousColorTerm === undefined) delete process.env.COLORTERM;
        else process.env.COLORTERM = previousColorTerm;
    });
    initTheme("dark");
    const theme = getThemeByName("dark")!;
    setThemeInstance(theme);
    setConfig({ ...DEFAULT_CONFIG, mode, editDiffCollapsedLines: 0 });
    const chat = new Container();
    const widgets = new Map<string, Component>();
    let resolver: Resolver;
    let requests = 0;
    let immediateFrames = 0;
    const listeners = new Map<string, Set<(event: never) => void>>();
    const api = {
        registerToolRenderer(value: Resolver) {
            resolver = value;
        },
        on(name: string, listener: (event: never) => void) {
            const values = listeners.get(name) ?? new Set();
            values.add(listener);
            listeners.set(name, values);
            return () => values.delete(listener);
        },
        getCommands: () => [...(options.commands ?? [])],
        getAllTools: () => (options.tools ?? []).map((name) => ({ name })),
    } as unknown as ExtensionAPI;
    let terminalInput: ((data: string) => void) | undefined;
    let outputPanel: Component | undefined;
    let outputReady: ((panel: Component) => void) | undefined;
    const notices: string[] = [];
    const statusCalls: StatusCall[] = [];
    const terminal: Terminal = {
        columns: options.columns ?? 120,
        rows: 40,
        kittyProtocolActive: false,
        start(input) {
            terminalInput = input;
        },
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
    const checkOutput = () => {
        if (
            outputPanel &&
            outputReady &&
            // The full-output panel is recognized by its Esc key cap in the footer.
            lines(outputPanel).some((line) => line.includes("Esc close"))
        ) {
            outputReady(outputPanel);
            outputReady = undefined;
        }
    };
    const nativeTui = nativeMouse ? new TuiAltScreen(terminal) : undefined;
    const tui = nativeTui ?? {
        mode: "fullscreen",
        terminal,
        children: [chat],
        requestRender() {
            requests++;
            checkOutput();
        },
        renderNow() {
            immediateFrames++;
        },
    };
    if (nativeTui) {
        nativeTui.addChild(chat);
        const requestRender = nativeTui.requestRender.bind(nativeTui);
        nativeTui.requestRender = (force) => {
            requests++;
            checkOutput();
            requestRender(force);
        };
        nativeTui.start();
        t.after(() => nativeTui.stop());
    }
    const context = {
        cwd: process.cwd(),
        mode: "tui",
        hasUI: true,
        ui: {
            theme,
            setWidget(
                key: string,
                factory?: (host: typeof tui, theme: typeof context.ui.theme) => Component,
            ) {
                if (factory) widgets.set(key, factory(tui, theme));
                else widgets.delete(key);
            },
            onTerminalInput(listener: (data: string) => void) {
                return (
                    nativeTui?.addInputListener((data) => {
                        listener(data);
                        return undefined;
                    }) ?? (() => {})
                );
            },
            notify(message: string) {
                notices.push(message);
            },
            setWorkingMessage(...args: [string?]) {
                statusCalls.push({ method: "setWorkingMessage", args });
            },
            setWorkingIndicator(...args: [{ frames: string[] }?]) {
                statusCalls.push({ method: "setWorkingIndicator", args });
            },
            custom(
                factory: Parameters<ExtensionContext["ui"]["custom"]>[0],
                options?: Parameters<ExtensionContext["ui"]["custom"]>[1],
            ) {
                return new Promise<void>((resolve) => {
                    let overlay: ReturnType<TuiAltScreen["showOverlay"]> | undefined;
                    outputPanel = factory(tui as never, theme, {} as never, () => {
                        overlay?.hide();
                        outputPanel = undefined;
                        resolve();
                    }) as Component;
                    if (nativeTui)
                        overlay = nativeTui.showOverlay(
                            outputPanel,
                            typeof options?.overlayOptions === "function"
                                ? options.overlayOptions()
                                : options?.overlayOptions,
                        );
                });
            },
        },
    } as unknown as ExtensionContext;
    const runningTools = new Set<ToolExecutionComponent>();
    const host = createThemeRendererHost(api, new WriteExecutionMetadataStore());
    const mounted = host.mount(context);
    t.after(() => {
        // Restoring a partial native bash renderer starts Pi's duration timer; retire fixture calls first.
        for (const card of runningTools)
            card.updateResult({ content: [], details: undefined, isError: false });
        mounted.dispose();
        shikiHighlightCache.clear();
        setConfig(previous);
    });
    const nativeTools = new Map(
        [
            createReadToolDefinition,
            createEditToolDefinition,
            createWriteToolDefinition,
            createBashToolDefinition,
            createFindToolDefinition,
            createGrepToolDefinition,
            createLsToolDefinition,
            createPowerShellToolDefinition,
        ].map((create) => {
            const tool = create(process.cwd());
            return [tool.name, tool] as const;
        }),
    );
    let sequence = 0;
    const create = (name: string, args: Record<string, unknown>) => {
        const native = nativeTools.get(name) as ToolRenderers | undefined;
        const renderers = resolver(name, () => native);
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
        running = false,
        started = true,
    ) => {
        const card = create(name, args);
        if (started) card.markExecutionStarted();
        card.setArgsComplete();
        card.updateResult({ ...result, isError: false }, running);
        if (running) runningTools.add(card);
        if (separator) chat.addChild(new Text("Separator", 0, 0));
        chat.addChild(card);
        return card;
    };
    // Pi mounts a card while the model is still writing its arguments: no result, not executing.
    const stream = (name: string, args: Record<string, unknown> = {}) => {
        const card = create(name, args);
        runningTools.add(card);
        chat.addChild(new Text("Separator", 0, 0));
        chat.addChild(card);
        return card;
    };
    const target = (card: Component) =>
        chat.children.find(
            (component) => component instanceof Container && component.children.includes(card),
        ) ?? card;
    const emit = (name: string, event: unknown) => {
        for (const listener of listeners.get(name) ?? []) listener(event as never);
    };
    return {
        add,
        stream,
        target,
        emit,
        chat,
        context,
        theme,
        tui,
        terminalInput: (data: string) => terminalInput?.(data),
        nextOutput: () =>
            new Promise<Component>((resolve) => {
                outputReady = resolve;
            }),
        outputPanel: () => outputPanel,
        notices,
        statusCalls,
        immediateFrames: () => immediateFrames,
        mounted,
        widgets,
        listeners,
        requests: () => requests,
        // Pi's rebuild recreates components under the same tool call ids.
        rebuildChat() {
            chat.clear();
            sequence = 0;
        },
    };
}
// A running call shows a moon phase instead of a status word.
const RUNNING_MARK = "[◐◓◑◒]";
// Expanded cards frame their section labels; matching the whole row avoids hits on prose.
const INPUT_LABEL = /^ │ │ (?: {2})?INPUT ─+/m;
const SCRIPT_LABEL = /^ │ │ (?: {2})?SCRIPT ─+/m;
function lines(component: Component, width = 120) {
    return component.render(width).map(stripVTControlCharacters);
}
function output(component: Component) {
    return lines(component).join("\n");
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
function clickDisclosure(component: Component) {
    const rendered = lines(component);
    const row = rendered.findIndex((line) => /\[\+\] more/.test(line));
    if (row < 0) {
        click(component, 1, 1);
        return;
    }
    const column = rendered[row]!.search(/\[\+\] more/);
    click(component, row, column);
}

test("collapsed cards open only from hints and every expanded panel closes from content", (t) => {
    const runtime = fixture(t);
    for (const name of [
        "read",
        "bash",
        "powershell",
        "grep",
        "find",
        "ls",
        "edit",
        "write",
        "codemode",
        "multi_tool_use.parallel",
        "mcp__server__tool",
    ]) {
        const args =
            name === "codemode"
                ? { code: "text(1);" }
                : name === "write"
                  ? { path: "file.ts", content: "after\n" }
                  : { path: "file.ts", command: "echo done", pattern: "value" };
        const details =
            name === "edit"
                ? { diff: "-1 before\n+1 after" }
                : name === "write"
                  ? {
                        luneThemeWrite: {
                            previousContent: "before\n",
                            fileExistedBeforeWrite: true,
                        },
                    }
                  : undefined;
        const card = runtime.add(name, args, {
            content: [{ type: "text", text: "first line\nsecond line" }],
            details,
        });
        const target = runtime.target(card);
        const collapsed = output(target);
        assert.equal((collapsed.match(/\[\+\] more/g) ?? []).length, 1, name);
        assert.doesNotMatch(collapsed, /▸ expand|\[preview\]/);
        click(target, 0, 0);
        click(card, 1, 1);
        click(target, target.render(120).length - 1, 20);
        assert.equal(output(target), collapsed, name);
        clickDisclosure(target);
        const expanded = output(target);
        assert.match(expanded, name === "codemode" ? SCRIPT_LABEL : INPUT_LABEL);
        assert.doesNotMatch(expanded, /Collapse|\[\+\] more|\[preview\]|↳/);
        click(target, 3, 1);
        assert.equal(output(target), collapsed, name);
    }
});

test("expanded card backgrounds survive clipped summaries, syntax resets and nested diff backgrounds", (t) => {
    const assertBackground = (row: string, skipSpine = false) => {
        let background = false;
        let inside = false;
        let column = 0;
        for (const token of row.matchAll(/\x1b\[([\d;]*)m|([^\x1b]+)/g)) {
            if (token[1] !== undefined) {
                const parameters = token[1] ? token[1].split(";").map(Number) : [0];
                for (let index = 0; index < parameters.length; index++) {
                    const code = parameters[index]!;
                    if (code === 0 || code === 49) background = false;
                    else if (
                        code === 48 ||
                        (code >= 40 && code <= 47) ||
                        (code >= 100 && code <= 107)
                    )
                        background = true;
                    if (code === 38 || code === 48) index += parameters[index + 1] === 2 ? 4 : 2;
                }
            } else {
                for (const character of token[2]!) {
                    if (character === "│" && (!skipSpine || column >= SPINE_GUTTER)) inside = true;
                    if (inside)
                        assert.ok(
                            background,
                            `Expanded content lost its background: ${JSON.stringify(row)}`,
                        );
                    column += 1;
                }
            }
        }
    };
    const runtime = fixture(t);
    const calls = [
        {
            name: "read",
            args: { path: "deep/".repeat(30) + "source.ts" },
            status: "ok",
            durationMs: 82,
        },
    ];
    for (const name of ["bash", "read", "codemode", "multi_tool_use.parallel"]) {
        const args =
            name === "codemode"
                ? {
                      code: `text(await tools.read({ path: '${"deep/".repeat(30)}source.ts' }));`,
                  }
                : name === "multi_tool_use.parallel"
                  ? { tool_uses: [{ recipient_name: "read", parameters: calls[0]!.args }] }
                  : {
                        path: calls[0]!.args.path,
                        command: `python3 -c '${"print(123); ".repeat(30)}'`,
                    };
        const card = runtime.add(name, args, {
            content: [{ type: "text", text: "output ".repeat(100) }],
            details:
                name === "codemode" || name === "multi_tool_use.parallel" ? { calls } : undefined,
        });
        const target = runtime.target(card);
        clickDisclosure(target);
        const rendered = target.render(78);
        assert.ok(
            rendered.some((row) => row.includes("…")),
            "The scenario includes actual clipping",
        );
        for (const row of rendered.filter((line) => stripVTControlCharacters(line).includes("│")))
            assertBackground(row, true);
    }
    for (const hovered of [false, true])
        assertBackground(
            framedRow(
                runtime.theme,
                `clipped…\x1b[0m tail ${runtime.theme.bg("toolErrorBg", "nested diff")} restored`,
                78,
                hovered,
            ),
        );
});

test("tool and composite headers use phase-specific status marks before and after expansion", (t) => {
    const runtime = fixture(t);
    const result: Result = { content: [{ type: "text", text: "finished" }], details: undefined };
    type Phase = "running" | "done" | "failed" | "cancelled";
    const colors = {
        running: "muted",
        done: "success",
        failed: "error",
        cancelled: "dim",
    } as const;
    const assertHeading = (component: Component, name: string, status: Phase) => {
        // Running calls wax through the moon phases; settled calls are full or new moons.
        const marks =
            status === "running" ? ["◐", "◓", "◑", "◒"] : [status === "cancelled" ? "○" : "●"];
        const heading = component
            .render(120)
            .find((row) =>
                marks.some((mark) => stripVTControlCharacters(row).includes(`${mark} ${name}`)),
            );
        assert.ok(heading, `${name} has a ${status} mark`);
        assert.ok(
            marks.some((mark) => heading.includes(runtime.theme.fg(colors[status], mark))),
            `${name} uses ${colors[status]} for its ${status} mark`,
        );
    };
    const bash = runtime.add("bash", { command: "npm run typecheck" }, result);
    for (const phase of [
        { partial: false, error: false, status: "done" },
        { partial: true, error: false, status: "running" },
        { partial: false, error: true, status: "failed" },
    ] as const) {
        bash.updateResult({ ...result, isError: phase.error }, phase.partial);
        for (const expanded of [false, true]) {
            bash.setExpanded(expanded);
            assertHeading(bash, "bash", phase.status);
        }
    }
    for (const name of ["codemode", "multi_tool_use.parallel"]) {
        const card = runtime.add(
            name,
            name === "codemode"
                ? { code: "text(await tools.read({path:'file.ts'}));" }
                : { tool_uses: [{ recipient_name: "read", parameters: { path: "file.ts" } }] },
            result,
        );
        for (const phase of [
            { statuses: ["ok", "ok"], partial: false, error: false, status: "done" },
            { statuses: ["ok", "running"], partial: true, error: false, status: "running" },
            { statuses: ["error", "running"], partial: true, error: false, status: "failed" },
            { statuses: ["ok", "ok"], partial: false, error: true, status: "failed" },
            {
                statuses: ["cancelled", "cancelled"],
                partial: false,
                error: false,
                status: "cancelled",
            },
        ] as const) {
            card.updateResult(
                {
                    ...result,
                    isError: phase.error,
                    details: {
                        calls: phase.statuses.map((status, index) => ({
                            name: "read",
                            args: { path: `file-${index}.ts` },
                            status,
                        })),
                    },
                },
                phase.partial,
            );
            for (const expanded of [false, true]) {
                card.setExpanded(expanded);
                assertHeading(card, name, phase.status);
            }
        }
    }
    const read = runtime.add("read");
    const groupedBash = runtime.add("bash", { command: "echo done" }, result, false);
    const group = runtime.target(read);
    assertHeading(group, "tools", "done");
    groupedBash.updateResult({ ...result, isError: false }, true);
    assertHeading(group, "tools", "running");
    groupedBash.updateResult({ ...result, isError: true });
    assertHeading(group, "tools", "failed");
    clickDisclosure(group);
    assertHeading(group, "tools", "failed");
    assertHeading(group, "read", "done");
    assertHeading(group, "bash", "failed");
});

test("groups expand through one hint, opening another card collapses the previous group and the next assistant message leaves the new card open", (t) => {
    const runtime = fixture(t);
    const first = runtime.add("read");
    runtime.add("bash", { command: "echo done" }, undefined, false);
    const group = runtime.target(first);
    assert.match(output(group), /● tools {2}2 calls +\[\+\] more/);
    assert.equal((output(group).match(/\[\+\] more/g) ?? []).length, 1);
    clickDisclosure(group);
    assert.doesNotMatch(output(group), /Collapse/);
    assert.match(output(group), INPUT_LABEL);
    const other = runtime.add("ls");
    clickDisclosure(runtime.target(other));
    assert.match(output(group), /\[\+\] more/);
    assert.doesNotMatch(output(group), INPUT_LABEL);
    runtime.emit("message_start", { message: { role: "assistant" } });
    assert.match(output(other), INPUT_LABEL);
});

test("unchanged completed tools and groups reuse rendering while results, width and configuration stay live", (t) => {
    const runtime = fixture(t);
    const card = runtime.add("read");
    let styles = 0;
    const fg = runtime.theme.fg.bind(runtime.theme);
    runtime.theme.fg = (...args) => {
        styles++;
        return fg(...args);
    };
    t.after(() => {
        runtime.theme.fg = fg;
    });
    const expected = output(card);
    const before = styles;
    for (let frame = 0; frame < 100; frame++) assert.equal(output(card), expected);
    assert.equal(
        styles,
        before,
        "Unchanged historical frames do not recolor and relayout the card",
    );
    card.updateResult({
        content: [{ type: "text", text: "one\ntwo\nthree\nfour\nfive\nsix" }],
        details: undefined,
        isError: false,
    });
    assert.match(output(card), /6 lines/);
    assert.ok(styles > before);
    for (const width of [1, 2, 8, 18, 40, 120])
        for (const row of card.render(width)) assert.ok(visibleWidth(row) <= width);
    const second = runtime.add(
        "write",
        { path: "file.ts", content: "after\n" },
        {
            content: [{ type: "text", text: "written" }],
            details: {
                luneThemeWrite: { previousContent: "before\n", fileExistedBeforeWrite: true },
            },
        },
        false,
    );
    const group = runtime.target(card);
    const groupExpected = output(group);
    const groupBefore = styles;
    for (let frame = 0; frame < 100; frame++) assert.equal(output(group), groupExpected);
    assert.equal(styles, groupBefore, "Completed groups do not reparse diff counts on every frame");
    second.updateResult({
        content: [{ type: "text", text: "failed" }],
        details: undefined,
        isError: true,
    });
    assert.match(output(group), /1 failed/);
    assert.doesNotMatch(output(group), /\[X\]/);
    setConfig({ ...config, previewLines: 0 });
    assert.doesNotMatch(output(group), /file\.ts/);
    clickDisclosure(group);
    assert.doesNotMatch(output(group), /Collapse/);
});

test("expanded overwrite diffs show changed lines without laying out long unchanged files", (t) => {
    const runtime = fixture(t);
    const before = Array.from(
        { length: 800 },
        (_, index) => `export const value${index} = 1;`,
    ).join("\n");
    const after = before.replace("value400 = 1", "value400 = 2");
    const card = runtime.add(
        "write",
        { path: "file.ts", content: after },
        {
            content: [{ type: "text", text: "File written" }],
            details: { luneThemeWrite: { previousContent: before, fileExistedBeforeWrite: true } },
        },
    );
    assert.match(output(card), /\+1.*-1/);
    clickDisclosure(card);
    const actual = output(card);
    assert.match(actual, /value400 = 1/);
    assert.match(actual, /value400 = 2/);
    assert.doesNotMatch(actual, /value200 = 1/);
    assert.ok(card.render(120).length < 80);
    assert.doesNotMatch(actual, /Collapse/);
});

test("reused streaming result and diff objects refresh rather than retaining cached content", (t) => {
    const runtime = fixture(t);
    const result = {
        content: [{ type: "text" as const, text: "one" }],
        details: undefined,
        isError: false,
    };
    const card = runtime.add("read", { path: "file.ts" }, result);
    assert.match(output(card), /● read {2}file\.ts +1 line · /);
    result.content[0]!.text = "one\ntwo\nthree\nfour\nfive\nsix";
    card.updateResult(result, true);
    assert.doesNotMatch(output(card), /six/, "A collapsed streaming card shows no output rows");
    clickDisclosure(card);
    assert.match(
        output(card),
        /six/,
        "Expanded streaming shows the newest lines of the reused result",
    );
    result.content[0]!.text += "\nseven";
    card.updateResult(result, true);
    assert.match(output(card), /seven/, "The reused, mutated result refreshes the expanded card");
    result.content[0]!.text = "one\ntwo\nthree\nfour\nfive\nsix";
    click(card, 1, 1);
    assert.doesNotMatch(output(card), /1 line\b/);
    card.updateResult(result);
    assert.match(output(card), /● read {2}file\.ts +6 lines · /);
    result.content[0]!.text = "finished";
    card.updateResult(result);
    clickDisclosure(card);
    assert.match(output(card), /finished/);
    assert.doesNotMatch(output(card), /three/);

    const edited = {
        content: [{ type: "text" as const, text: "edited" }],
        details: { diff: "-1 before\n+1 after" },
        isError: false,
    };
    const edit = runtime.add("edit", { path: "file.ts" }, edited);
    assert.match(output(edit), /● edit {2}file\.ts +\+1 -1 · .*\[\+\] more/);
    assert.equal(lines(edit).length, 2, "Continuing edit card renders rail spacer + heading");
    assert.equal(lines(edit)[0], " │ ");
    assert.equal(
        lines(edit).filter((row) => row.trim() && row !== " │ ").length,
        1,
        "A collapsed edit card has no diff body row when no collapsed lines are configured",
    );
    edited.details.diff += "\n+2 another";
    edit.updateResult(edited);
    assert.match(output(edit), /\+2.*-1/);
});

test("call trees show five rows, overflow opens every call, and panel clicks close it", (t) => {
    const runtime = fixture(t);
    const first = runtime.add("read", { path: "file-0.ts" });
    for (let index = 1; index < 5; index++)
        runtime.add("read", { path: `file-${index}.ts` }, undefined, false);
    const group = runtime.target(first);
    assert.equal(lines(group).filter((row) => /[├└] ● read/.test(row)).length, 5);
    assert.doesNotMatch(output(group), /more call|↳/);
    runtime.add("bash", { command: "echo six" }, undefined, false);
    const collapsed = output(group);
    assert.match(collapsed, /\[\+\] 1 more call\b/);
    assert.match(collapsed, /echo six/, "A settled list keeps its newest calls");
    assert.doesNotMatch(collapsed, /file-0\.ts/);
    const rendered = lines(group);
    const row = rendered.findIndex((line) => line.includes("[+] 1 more call"));
    click(group, row, rendered[row]!.indexOf("1 more call"));
    assert.match(output(group), /file-0\.ts/);
    assert.match(output(group), /echo six/);
    assert.doesNotMatch(output(group), /Collapse|\[\+\] more|more call/);
    click(group, 3, 100);
    assert.equal(output(group), collapsed);
});

test("codemode replays a compact call ledger without nested write or edit diffs", (t) => {
    const runtime = fixture(t);
    const calls = Array.from({ length: 6 }, (_, index) => ({
        id: `nested-${index}`,
        name: index === 0 ? "write" : "edit",
        args: { path: `file-${index}.ts`, content: "new_content\n" },
        status: index === 5 ? "failed" : "done",
        durationMs: 60,
        result: {
            content: [],
            details: {
                diff: "-1 old_content\n+1 new_content",
                luneThemeWrite: { previousContent: "old_content\n", fileExistedBeforeWrite: true },
            },
        },
    }));
    const card = runtime.add(
        "codemode",
        { code: "text('script');" },
        {
            content: [{ type: "text", text: "script completed" }],
            details: { calls, luneThemeNestedDiffs: calls },
        },
    );
    runtime.add("read", { path: "neighbour.ts" }, undefined, false);
    assert.equal(runtime.target(card), card, "A neighbouring call never groups codemode");
    const collapsed = output(card);
    assert.match(collapsed, /● codemode {2}6 calls · 1 failed +\[\+\] more/);
    assert.doesNotMatch(collapsed, /0 running|0 failed|\(|:|\[X\]/);
    assert.match(collapsed, /├ ● edit {2}file-1\.ts · \+1 -1 · 60ms/);
    assert.match(collapsed, /└ ● edit {2}file-5\.ts · 60ms/);
    assert.doesNotMatch(collapsed, /file-0.ts|old_content|new_content|diff|↳/);
    assert.match(collapsed, /\[\+\] 1 more call\b/);
    clickDisclosure(card);
    const expanded = output(card);
    assert.match(expanded, SCRIPT_LABEL);
    assert.match(expanded, /└ ● edit {2}file-5\.ts · 60ms/);
    assert.doesNotMatch(expanded, /\[X\]|· failed/);
    assert.doesNotMatch(expanded, /old_content|new_content|^\s*│ DIFF ─+|diff \+|Collapse/m);
    click(card, 4, 100);
    assert.equal(output(card), collapsed);
});

test("shell summaries describe command chains and keep outcome metadata next to the command", (t) => {
    const runtime = fixture(t);
    const command =
        "bash .scripts/format-ts.sh && npm run typecheck && node --experimental-strip-types --test test/core/theme-renderer.test.ts && node /tmp/verify.mjs";
    const expected = "bash .scripts/format-ts.sh · npm run typecheck · +2 commands";
    assert.equal(commandSummary(command), expected);
    assert.equal(
        commandSummary("bash -lc 'npm run build && npm test'"),
        "npm run build · npm test",
    );
    assert.equal(commandSummary("printf '%s' 'a && b' | wc -l"), "printf %s a && b | wc -l");
    const card = runtime.add("bash", { command });
    const head = lines(card)[1]!;
    assert.match(
        head,
        /● bash {2}bash .scripts\/format-ts.sh · npm run typecheck · \+2 commands +2 lines/,
    );
    assert.doesNotMatch(head, /\{"command"|experimental-strip-types|\bdone\b/);
    clickDisclosure(card);
    assert.match(
        output(card),
        /experimental-strip-types/,
        "Expanded input retains the actual command",
    );
});

test("command summaries fit whole commands greedily and never clip the hidden-command suffix", () => {
    assert.equal(commandSummary("a && b && c"), "a · b · +1 command");
    assert.equal(commandSummary("a; b; c; d"), "a · b · +2 commands");
    assert.equal(commandSummary("a && b"), "a · b");
    assert.equal(commandSummary("printf 'step\\n' && a"), "a", "A printf label takes no slot");
    const wide = `tool ${"a".repeat(36)} ${"b".repeat(36)}`;
    // The second command would overflow 80 columns, so only the clipped first one is shown.
    const dropped = commandSummary(`${wide} && next`);
    assert.equal(dropped, `tool ${"a".repeat(36)} ${"b".repeat(24)}… · +1 command`);
    const clipped = commandSummary(`${wide} ${"c".repeat(36)} && next && x`);
    assert.ok(visibleWidth(clipped) <= 80, `width ${visibleWidth(clipped)} exceeds 80`);
    assert.ok(clipped.endsWith("… · +2 commands"), clipped);
    assert.equal(commandSummary("tool a b c d"), "tool a b c +1 arg");
    assert.equal(commandSummary("tool a b c d e"), "tool a b c +2 args");
});

test("a command is named by its program and plain words, past the setup around it", () => {
    const actual = [
        "git log --oneline",
        "npm run build",
        "/usr/bin/python3 scripts/build.py",
        "cd pkg && CI=1 npm test",
        "printf '%s' x; sleep 1; date",
        "if [ -f x ]; then rg foo; fi",
        "bash -c 'cd pkg && npm test'",
        "sleep 30",
    ].map((command) => commandName(command));
    const expected = [
        "git log",
        "npm run build",
        "python3 build.py",
        "npm test",
        "date",
        "rg foo",
        "npm test",
        commandSummary("sleep 30"),
    ];
    assert.deepEqual(actual, expected);
});

test("a brief call name is a file's base name, a search's pattern or a command's name", () => {
    const actual = [
        toolBrief("read", { path: "src/deep/a.ts" }),
        toolBrief("grep", { pattern: "needle", path: "src" }),
        toolBrief("bash", { command: "git status --short" }),
    ];
    assert.deepEqual(actual, ["a.ts", "needle", "git status"]);
});

test("command summaries and fitSummary emit plain text without ANSI sequences", () => {
    const long = `grep ${"p".repeat(60)} && next ${"q".repeat(60)} && x`;
    assert.ok(!commandSummary(long).includes("\x1b"));
    assert.ok(!commandSummary(`curl https://example.com/${"x".repeat(60)}`).includes("\x1b"));
    // Trailing whitespace before the ellipsis is trimmed.
    assert.equal(fitSummary("abcd efghij", 6, 0), "abcd…");
    assert.equal(fitSummary("abcdefghij", 20, 5), "abcd…");
    assert.equal(fitSummary("short", 20, 0), "short");
    assert.ok(!fitSummary(`tool ${"z".repeat(80)}`, 30, 0).includes("\x1b"));
});

test("command summaries keep path tails but URL and plain argument heads", () => {
    const path = "/Users/someone/projects/app/node_modules/@scope/pkg-name";
    const pathSummary = commandSummary(`ls ${path}`);
    assert.match(pathSummary, /^ls …\/.*\/@scope\/pkg-name$/);
    assert.ok(visibleWidth(pathSummary.slice(3)) <= 36);
    const url = `https://example.com/${"x".repeat(50)}`;
    const urlSummary = commandSummary(`curl ${url}`);
    assert.ok(urlSummary.startsWith("curl https://example.com/x"), urlSummary);
    assert.ok(urlSummary.endsWith("…") && !urlSummary.includes("…/"), urlSummary);
    assert.equal(commandSummary(`grep ${"p".repeat(50)}`), `grep ${"p".repeat(35)}…`);
    assert.equal(commandSummary("ls short/path"), "ls short/path");
});

test("command summaries treat redirection ampersands as arguments, not separators", () => {
    assert.equal(commandSummary("make 2>&1"), "make 2>&1");
    assert.equal(commandSummary("make 2>&1 | tee build.log"), "make 2>&1 | tee build.log");
    assert.equal(commandSummary("cmd &> out.txt && next"), "cmd &> out.txt · next");
    assert.equal(commandSummary("a & b"), "a · b", "A real background ampersand still separates");
});

test("command summaries count a pipeline as one command and use dots between commands", () => {
    assert.equal(commandSummary("ls x | wc -l"), "ls x | wc -l");
    assert.equal(commandSummary("a | b | c"), "a | b | c");
    assert.equal(commandSummary("a | b | c && d && e"), "a | b | c · d · +1 command");
    assert.equal(commandSummary("a ; b"), "a · b");
    assert.equal(commandSummary("a || b"), "a · b");
    assert.equal(commandSummary("a\nb"), "a · b");
});

test("command summaries skip cd and bare echo noise unless nothing else remains", () => {
    assert.equal(commandSummary("cd /x && make"), "make");
    assert.equal(commandSummary("cd /x && echo a && make && ls"), "make · ls");
    assert.equal(commandSummary("echo start && npm test"), "npm test");
    assert.equal(commandSummary("echo hi"), "echo hi");
    assert.equal(commandSummary("cd /x && echo hi"), "cd /x · echo hi");
    assert.equal(commandSummary("echo hi | wc -c"), "echo hi | wc -c");
    assert.equal(commandSummary("echo x > out.txt && ls"), "echo x > out.txt · ls");
});

test("command summaries drop units whose summary is empty", () => {
    assert.equal(commandSummary("bash -c '' && ls"), "ls");
    assert.equal(commandSummary("bash -c ''"), "");
});

test("command summaries skip heredoc bodies but not here-strings", () => {
    assert.equal(
        commandSummary("git commit -F - <<'EOF'\nfeat: x\n\nbody && more; a | b\nEOF\ngit push"),
        "git commit -F - · git push",
    );
    assert.equal(commandSummary("cat <<-EOF\n\tbody && x\n\tEOF\nls"), "cat · ls");
    assert.equal(commandSummary("cat <<EOF | wc -l\nhello && x\nEOF"), "cat | wc -l");
    assert.equal(commandSummary("cat <<EOF\nbody && never-terminated"), "cat");
    assert.equal(commandSummary("cat <<< hello && ls"), "cat <<< hello · ls");
});

test("command summaries stay readable for long real-world command chains", () => {
    const logs =
        "cd /Users/sy/.pi/agent/local-extensions && " +
        'echo "=== pi-compaction init ===" && git -C pi-compaction log -1 --format=%B c61eadc && ' +
        'echo "=== pi-recap init ===" && git -C pi-recap log -1 --format=%B 5bc7936 && ' +
        "echo \"=== pi-lune-core theme commits ===\" && git -C pi-lune-core log --format='%h%n%B---' -3 1c307df && " +
        'echo "=== pi-brave init ===" && git -C pi-brave-support log -1 --format=%B b0cbc25';
    assert.equal(
        commandSummary(logs),
        "git -C pi-compaction log +3 args · git -C pi-recap log +3 args · +2 commands",
    );
    const staged =
        "cd /x/pi-core-theme && git add -A && git status --short | head -5 && " +
        'echo "=== staged count ===" && git diff --cached --name-only | wc -l && ' +
        'echo "=== secrets scan ===" && git diff --cached --name-only | grep -Ei \'\\.env|token\' || echo "none"';
    assert.equal(commandSummary(staged), "git add -A · git status --short | head -5 · +2 commands");
});

test("command summaries keep scanning commands after a very long heredoc body", () => {
    const body = "console.log('line of script; a && b | c');\n".repeat(1200);
    const command = `cat > /tmp/x.mjs <<'EOF'\n${body}EOF\nnode /tmp/x.mjs && echo done`;
    assert.ok(command.length > 50_000);
    assert.equal(commandSummary(command), "cat > /tmp/x.mjs · node /tmp/x.mjs");
});

test("command summaries bound very long chains by the scan limit", () => {
    const command = Array.from(
        { length: 600 },
        (_, index) => `git -C repo${index} log -1 --format=%B abc${index}`,
    ).join(" && ");
    const actual = commandSummary(command);
    const prefix = "git -C repo0 log +3 args · git -C repo1 log +3 args · +";
    assert.ok(actual.startsWith(prefix), actual);
    assert.ok(actual.endsWith(" commands"), actual);
});

test("command summaries are stable across repeated calls and cache eviction", () => {
    const first = commandSummary("bash -lc 'npm run build && npm test'");
    assert.equal(first, "npm run build · npm test");
    assert.equal(commandSummary("bash -lc 'npm run build && npm test'"), first);
    const commands = Array.from(
        { length: 200 },
        (_, index) => `tool-${index} arg && next-${index}`,
    );
    const expected = commands.map((_, index) => `tool-${index} arg · next-${index}`);
    const firstPass = commands.map((command) => commandSummary(command));
    assert.deepEqual(firstPass, expected);
    // Earlier entries were evicted by now; recomputed output must be unchanged.
    assert.deepEqual(
        commands.map((command) => commandSummary(command)),
        expected,
    );
    assert.equal(commandSummary("bash -lc 'npm run build && npm test'"), first);
});

test("thinking follows streamed tokens and animation frames request throttled renders without re-laying out text", (t) => {
    t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 1000 });
    const runtime = fixture(t);
    const message = {
        role: "assistant",
        content: [
            {
                type: "thinking",
                thinking: Array.from({ length: 12 }, (_, index) => `thought-${index}`).join("\n"),
            },
        ],
        timestamp: 1000,
    } as AssistantMessage;
    const assistant = new AssistantMessageComponent(message, false, getMarkdownTheme());
    runtime.chat.addChild(assistant);
    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
    });
    assistant.updateContent(message, true);
    assert.match(output(assistant), /thought-11/);
    assert.doesNotMatch(output(assistant), /thought-0\b/);
    message.content[0] = { type: "thinking", thinking: "latest-live-token" };
    assistant.updateContent(message, true);
    assert.match(output(assistant), /latest-live-token/);
    assert.doesNotMatch(output(assistant), /thought-11/);
    clickDisclosure(assistant);
    message.content[0] = { type: "thinking", thinking: "latest-live-token\nexpanded-live-token" };
    assistant.updateContent(message, true);
    assert.match(output(assistant), /expanded-live-token/);
    output(assistant);
    const nativeRender = Markdown.prototype.render;
    const nativeTextRender = Text.prototype.render;
    let layouts = 0;
    t.mock.method(Text.prototype, "render", function (this: Text, width: number) {
        layouts++;
        return nativeTextRender.call(this, width);
    });
    t.mock.method(Markdown.prototype, "render", function (this: Markdown, width: number) {
        layouts++;
        return nativeRender.call(this, width);
    });
    const requestsBefore = runtime.requests();
    const animatedHeading = () =>
        assistant.render(120).find((line) => /Thinking\b/.test(stripVTControlCharacters(line)))!;
    const ticks = 120;
    const animatedFrames = new Set<string>([animatedHeading()]);
    for (let index = 0; index < ticks; index++) {
        t.mock.timers.tick(THINKING_FRAME_MS);
        animatedFrames.add(animatedHeading());
    }
    assert.ok(animatedFrames.size > 1, "Active thinking animates its shimmer across frames");
    assert.equal(layouts, 0, "Animation frames reuse unchanged text and Markdown layouts");
    assert.equal(runtime.immediateFrames(), 0, "Animation never forces an immediate render");
    const requested = runtime.requests() - requestsBefore;
    assert.ok(
        requested >= ticks - 2 && requested <= ticks + 2,
        `Animation requests about one render per tick, got ${requested}`,
    );
    assert.equal(THINKING_FPS, 30, "The thinking clock runs at 30fps");
    const frame = thinkingFrame();
    t.mock.timers.tick(THINKING_FRAME_MS);
    assert.equal(thinkingFrame(), frame + 1, "The clock advances one frame per frame interval");
    runtime.emit("message_end", { message });
    const requestsAtEnd = runtime.requests();
    t.mock.timers.tick(1000);
    assert.equal(
        runtime.requests(),
        requestsAtEnd,
        "Thinking completion stops the animation timer",
    );
    assert.equal(runtime.immediateFrames(), 0);
});

test("native write captures new-file and overwrite diffs, including large replacement blocks", async (t) => {
    const runtime = fixture(t);
    const directory = await mkdtemp(join(tmpdir(), "lune-write-diff-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    type WriteDefinition = ToolDefinition<
        ReturnType<typeof createWriteToolDefinition>["parameters"],
        { luneThemeWrite?: WriteExecutionMeta } | undefined
    >;
    let writer: WriteDefinition | undefined;
    const adapter = createWriteMetadataAdapter(
        {
            getAllTools: () => [{ name: "write", sourceInfo: { source: "builtin" } }],
            getActiveTools: () => ["write"],
            registerTool: (tool: WriteDefinition) => {
                writer = tool;
            },
        } as unknown as ExtensionAPI,
        new WriteExecutionMetadataStore(),
        () => true,
    );
    const context = { cwd: directory } as ExtensionToolContext;
    adapter.ensure(context);
    const created = await writer!.execute(
        "created",
        { path: "probe.ts", content: "export const created = true;\n" },
        undefined,
        undefined,
        context,
    );
    const newFile = runtime.add(
        "write",
        { path: "probe.ts", content: "export const created = true;\n" },
        created,
    );
    assert.match(output(newFile), /● write {2}probe\.ts +new file · \+1 -0/);
    const before = Array.from({ length: 1500 }, (_, index) => `const old_${index} = 1;`).join("\n");
    const after = Array.from({ length: 1500 }, (_, index) => `const new_${index} = 2;`).join("\n");
    await writeFile(join(directory, "probe.ts"), before);
    const result = await writer!.execute(
        "overwritten",
        { path: "probe.ts", content: after },
        undefined,
        undefined,
        context,
    );
    assert.equal(result.details?.luneThemeWrite?.previousContent, before);
    assert.equal(await readFile(join(directory, "probe.ts"), "utf8"), after);
    const card = runtime.add("write", { path: "probe.ts", content: after }, result);
    assert.match(output(card), /● write {2}probe\.ts +\+1500 -1500/);
    setConfig({ ...config, diffViewMode: "split" });
    clickDisclosure(card);
    const actual = output(card);
    assert.match(actual, /old_0/);
    assert.match(actual, /new_0/);
    assert.doesNotMatch(actual, /diff omitted|↳/);
    assert.ok(card.render(120).length < 80);
});

test("empty thinking has no disclosure and streamed text updates without rebuilding assistant content", (t) => {
    const runtime = fixture(t);
    const message = {
        role: "assistant",
        content: [{ type: "thinking", thinking: "" }],
        timestamp: 1234,
    } as AssistantMessage;
    const assistant = new AssistantMessageComponent(
        message,
        true,
        getMarkdownTheme(),
        undefined,
        undefined,
        [() => ""],
    );
    runtime.chat.addChild(assistant);
    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    assert.match(output(assistant), /Thinking\b/);
    assert.doesNotMatch(output(assistant), /\[\+\] more|Collapse/);
    const initialThinking = (
        assistant as unknown as { contentContainer: Container }
    ).contentContainer.children.find((component) => /Thinking\b/.test(output(component)));
    const thinking = { type: "thinking" as const, thinking: "```mermaid\ngraph TD; newest_token" };
    message.content[0] = thinking;
    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
    });
    assert.match(output(assistant), /newest_token/);
    assert.match(output(assistant), /\[\+\] more/);
    const heading = lines(assistant).findIndex((line) => /Thinking\b/.test(line));
    assert.match(
        lines(assistant)[heading]!,
        / Thinking( · [\d.]+s)? +\[\+\] more$/,
        "The hint trails the heading row",
    );
    assert.match(
        lines(assistant)[heading + 1]!,
        /^ │ \S/,
        "Preview rows align with the spine rail",
    );
    assert.equal(
        (assistant as unknown as { contentContainer: Container }).contentContainer.children.find(
            (component) => /Thinking\b/.test(output(component)),
        ),
        initialThinking,
    );
    clickDisclosure(assistant);
    thinking.thinking += "\nexpanded_stream_token";
    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
    });
    assert.match(output(assistant), /expanded_stream_token/);
    assert.doesNotMatch(output(assistant), /Collapse|\[\+\] more/);
    click(assistant, 2, 90);
    assert.match(output(assistant), /\[\+\] more/);
    const stateBefore = structuredClone(message);
    runtime.emit("message_end", { message });
    assert.match(
        output(assistant),
        /^ ◐ ✻ Thinking/m,
        "Completed thinking keeps a dim ✻ mark before Thinking",
    );
    const settledRow = assistant.render(120).find((line) => /Thinking\b/.test(line))!;
    const expectedHeading = `${runtime.theme.fg("dim", "✻")} ${runtime.theme.fg("accent", "Thinking")}`;
    assert.ok(
        settledRow.includes(expectedHeading),
        "The settled heading renders ✻ in dim and Thinking in accent",
    );
    assert.doesNotMatch(
        settledRow,
        /\x1b\[(?:4[0-8]|10[0-7])[;m]/,
        "The settled Thinking heading paints no background",
    );
    assert.doesNotMatch(output(assistant), /✓/);
    assert.deepEqual(message, stateBefore, "Rendering never changes the model's thinking content");
});

test("planned parallel calls follow actual execution and match same-name calls by arguments", (t) => {
    const runtime = fixture(t);
    const tool_uses = Array.from({ length: 8 }, (_, index) => ({
        recipient_name: "read",
        parameters: { path: `planned-${index}.ts` },
    }));
    const card = runtime.add(
        "multi_tool_use.parallel",
        { tool_uses },
        { content: [], details: undefined },
        true,
        true,
    );
    assert.match(output(card), /planned-0\.ts/);
    assert.doesNotMatch(output(card), /planned-7\.ts/);
    runtime.emit("tool_execution_start", {
        toolCallId: "tool-0",
        toolName: "multi_tool_use.parallel",
        args: { tool_uses },
    });
    runtime.emit("tool_execution_start", {
        toolCallId: "child-7",
        parentToolCallId: "tool-0",
        toolName: "read",
        args: { path: "planned-7.ts" },
    });
    assert.equal(
        (output(card).match(/planned-7\.ts/g) ?? []).length,
        1,
        "A live call is not also attached to an unrelated same-name planned call",
    );
    runtime.emit("tool_execution_end", {
        toolCallId: "child-7",
        parentToolCallId: "tool-0",
        isError: false,
    });
    runtime.emit("tool_execution_start", {
        toolCallId: "child-0",
        parentToolCallId: "tool-0",
        toolName: "read",
        args: { path: "planned-0.ts" },
    });
    assert.match(output(card), new RegExp(`${RUNNING_MARK} read {2}planned-0\\.ts`));
    assert.doesNotMatch(output(card), /planned-7\.ts/);
    clickDisclosure(card);
    const actual = lines(card)
        .filter((line) => /[├└]/.test(line) && /read /.test(line))
        .join("\n");
    assert.match(actual, /● read {2}planned-7\.ts/);
    assert.match(actual, new RegExp(`${RUNNING_MARK} read {2}planned-0\\.ts`));
    for (let index = 0; index < 8; index++)
        assert.equal((actual.match(new RegExp(`planned-${index}\\.ts`, "g")) ?? []).length, 1);
});

test("precreated tool groups follow execution starts rather than their unstarted tail", (t) => {
    const runtime = fixture(t);
    const cards = Array.from({ length: 8 }, (_, index) =>
        runtime.add(
            "read",
            { path: `queued-${index}.ts` },
            { content: [], details: undefined },
            index === 0,
            true,
            false,
        ),
    );
    const group = runtime.target(cards[0]!);
    assert.match(output(group), /queued-0\.ts/);
    assert.doesNotMatch(output(group), /queued-7\.ts/);
    for (let index = 0; index < 8; index++) {
        const card = cards[index]!;
        card.markExecutionStarted();
        runtime.emit("tool_execution_start", {
            toolCallId: `tool-${index}`,
            toolName: "read",
            args: { path: `queued-${index}.ts` },
        });
        assert.match(output(group), new RegExp(`${RUNNING_MARK} read {2}queued-${index}\\.ts`));
        if (index < 7) assert.doesNotMatch(output(group), /queued-7\.ts/);
        card.updateResult({ content: [], details: undefined, isError: false });
        runtime.emit("tool_execution_end", { toolCallId: `tool-${index}`, isError: false });
    }
    clickDisclosure(group);
    for (let index = 0; index < 8; index++)
        assert.match(output(group), new RegExp(`● read {2}queued-${index}\\.ts`));
});

test("running codemode follows each new call beyond five and retains the complete expanded ledger", (t) => {
    const runtime = fixture(t);
    const card = runtime.add(
        "codemode",
        { code: "text(await tools.read({ path: 'step.ts' }));" },
        { content: [], details: { calls: [] } },
        true,
        true,
    );
    runtime.emit("tool_execution_start", {
        toolCallId: "tool-0",
        toolName: "codemode",
        args: {},
    });
    for (let index = 0; index < 8; index++) {
        const id = `nested-${index}`;
        runtime.emit("tool_execution_start", {
            toolCallId: id,
            parentToolCallId: "tool-0",
            toolName: "read",
            args: { path: `step-${index}.ts` },
        });
        const actual = output(card);
        assert.match(actual, new RegExp(`${RUNNING_MARK} read {2}step-${index}\\.ts`));
        if (index >= 5) assert.doesNotMatch(actual, /step-0\.ts/);
        runtime.emit("tool_execution_end", {
            toolCallId: id,
            parentToolCallId: "tool-0",
            isError: false,
            durationMs: 10,
        });
    }
    const callRows = (component: Component) =>
        lines(component).filter((row) => /step-\d|more call/.test(row));
    const running = callRows(card);
    // The parent script is still running even though all eight nested calls settled.
    assert.match(output(card), new RegExp(`${RUNNING_MARK} codemode {2}8 calls +\\[\\+\\] more`));
    assert.match(output(card), /\[\+\] 3 more calls/);
    clickDisclosure(card);
    const expanded = output(card);
    for (let index = 0; index < 8; index++)
        assert.equal((expanded.match(new RegExp(`step-${index}\\.ts`, "g")) ?? []).length, 1);
    click(card, 2, 95);
    card.updateResult({ content: [], details: { calls: [] }, isError: false });
    runtime.emit("tool_execution_end", { toolCallId: "tool-0", isError: false });
    // Settling keeps the same calls in the same rows instead of jumping back to the first five.
    const settled = callRows(card);
    assert.deepEqual(settled, running);
    assert.match(output(card), /● read {2}step-7\.ts/);
    assert.doesNotMatch(output(card), /step-0\.ts/);
    assert.match(output(card), /\[\+\] 3 more calls/);
});

test("grouped tools keep the newest calls when they settle and show live output only after expansion", (t) => {
    const runtime = fixture(t);
    setConfig({ ...config, expandedOutputMaxLines: 3 });
    const cards: ToolExecutionComponent[] = [];
    for (let index = 0; index < 7; index++) {
        const card = runtime.add(
            "bash",
            { command: `echo step-${index}` },
            { content: [], details: undefined },
            index === 0,
            true,
        );
        cards.push(card);
        runtime.emit("tool_execution_start", {
            toolCallId: `tool-${index}`,
            toolName: "bash",
            args: {},
        });
        if (index < 6) {
            card.updateResult({
                content: [{ type: "text", text: `completed-${index}` }],
                details: undefined,
                isError: false,
            });
            runtime.emit("tool_execution_end", { toolCallId: `tool-${index}`, isError: false });
        }
    }
    const last = cards.at(-1)!;
    const group = runtime.target(last);
    assert.match(output(group), /7 calls · 1 running +\[\+\] more/);
    assert.match(output(group), new RegExp(`${RUNNING_MARK} bash {2}echo step-6`));
    assert.doesNotMatch(output(group), /step-0/);
    const partial = {
        content: [
            {
                type: "text" as const,
                text:
                    Array.from({ length: 40 }, (_, index) => `earlier-group-${index}`).join("\n") +
                    "\nlatest-group-token",
            },
        ],
        details: undefined,
    };
    runtime.emit("tool_execution_update", {
        toolCallId: "tool-6",
        toolName: "bash",
        partialResult: partial,
    });
    last.updateResult({ ...partial, isError: false }, true);
    assert.doesNotMatch(output(group), /latest-group-token/, "Collapsed groups show no output");
    const running = lines(group);
    clickDisclosure(group);
    assert.match(output(group), /step-0/);
    assert.match(output(group), /latest-group-token/);
    assert.doesNotMatch(output(group), /earlier-group-0\b/);
    const next = {
        ...partial,
        content: [
            {
                type: "text" as const,
                text: partial.content[0]!.text + "\nexpanded-group-token",
            },
        ],
    };
    runtime.emit("tool_execution_update", {
        toolCallId: "tool-6",
        toolName: "bash",
        partialResult: next,
    });
    last.updateResult({ ...next, isError: false }, true);
    assert.match(output(group), /expanded-group-token/);
    assert.doesNotMatch(output(group), /earlier-group-0\b/);
    last.updateResult({
        content: [{ type: "text", text: "completed-output" }],
        details: undefined,
        isError: false,
    });
    runtime.emit("tool_execution_end", { toolCallId: "tool-6", isError: false });
    assert.match(output(group), /● bash {2}7 calls +\[-\] less\s*$/m);
    click(group, 0, 100);
    const settled = lines(group);
    assert.equal(settled.length, running.length, "Settling keeps the collapsed row count");
    assert.deepEqual(
        settled.filter((row) => /echo step/.test(row)),
        running.filter((row) => /echo step/.test(row)).map((row) => row.replace(/[◐◓◑◒]/, "●")),
        "Settling keeps the same calls in the same rows",
    );
    const expected = group.render(120);
    assert.equal(group.render(120), expected, "Completed groups reuse their rendered rows");
});

test("collapsed group keeps its height while children stream output and complete", (t) => {
    const runtime = fixture(t);
    const cards = [0, 1].map((index) => {
        // Pi's bash reports an empty partial result as soon as it starts.
        const card = runtime.add(
            "bash",
            { command: `sleep ${index}` },
            { content: [], details: undefined },
            index === 0,
            true,
        );
        runtime.emit("tool_execution_start", {
            toolCallId: `tool-${index}`,
            toolName: "bash",
            args: {},
        });
        return card;
    });
    const group = runtime.target(cards[1]!);
    const update = (index: number, text?: string) => {
        const partialResult = {
            content: text === undefined ? [] : [{ type: "text" as const, text }],
            details: undefined,
        };
        runtime.emit("tool_execution_update", {
            toolCallId: `tool-${index}`,
            toolName: "bash",
            partialResult,
        });
        cards[index]!.updateResult({ ...partialResult, isError: false }, true);
    };
    assert.match(output(group), /2 calls · 2 running/);
    update(0);
    update(1, "\n  \n");
    // The header and one tree row per child; no output row for either blank result.
    const actual = lines(group);
    assert.equal(actual.length, 3, `Unexpected rows: ${actual.join("|")}`);
    assert.match(actual[1]!, /├.*sleep 0/);
    assert.match(actual[2]!, /└.*sleep 1/);
    update(1, "visible-partial-token");
    const rows = lines(group);
    assert.equal(rows.length, 3, "Nonempty partial output adds no row to a collapsed group");
    assert.doesNotMatch(output(group), /visible-partial-token/);
    for (const index of [0, 1]) {
        cards[index]!.updateResult({
            content: [{ type: "text", text: "done" }],
            details: undefined,
            isError: false,
        });
        runtime.emit("tool_execution_end", { toolCallId: `tool-${index}`, isError: false });
    }
    assert.equal(lines(group).length, 3, "Completing keeps the collapsed group height");
});

test("standalone collapsed card keeps its height while streaming and expanded output follows the newest lines", (t) => {
    const runtime = fixture(t);
    setConfig({ ...config, expandedOutputMaxLines: 3 });
    const partial = {
        content: [
            {
                type: "text" as const,
                text:
                    Array.from({ length: 40 }, (_, index) => `earlier-output-${index}`).join("\n") +
                    "\nlatest-output-token",
            },
        ],
        details: undefined,
    };
    const card = runtime.add("bash", { command: "npm run build" }, partial, true, true);
    const target = runtime.target(card);
    const height = target.render(120).length;
    assert.doesNotMatch(output(target), /latest-output-token/, "Collapsed cards hide output");
    for (const step of ["one", "two", "three"]) {
        card.updateResult(
            {
                content: [{ type: "text", text: `${step}\n`.repeat(30) + "tail" }],
                details: undefined,
                isError: false,
            },
            true,
        );
        assert.equal(target.render(120).length, height, `Height changed while streaming ${step}`);
    }
    card.updateResult({ ...partial, isError: false }, true);
    clickDisclosure(target);
    assert.match(output(target), /latest-output-token/);
    assert.doesNotMatch(output(target), /earlier-output-0\b/);
    const next = {
        ...partial,
        content: [
            {
                type: "text" as const,
                text: partial.content[0]!.text + "\nexpanded-output-token",
            },
        ],
    };
    card.updateResult({ ...next, isError: false }, true);
    assert.match(output(target), /expanded-output-token/);
    card.updateResult({ ...next, isError: false });
    assert.match(output(target), /earlier-output-0\b/);
    click(target, 1, 1);
    assert.equal(target.render(120).length, height, "Settling keeps the collapsed height");
});

test("collapsed call lists keep the same newest calls when seven tool calls settle", (t) => {
    const runtime = fixture(t);
    const cards = Array.from({ length: 7 }, (_, index) => {
        const card = runtime.add(
            "read",
            { path: `list-${index}.ts` },
            { content: [], details: undefined },
            index === 0,
            true,
        );
        runtime.emit("tool_execution_start", {
            toolCallId: `tool-${index}`,
            toolName: "read",
            args: {},
        });
        return card;
    });
    const group = runtime.target(cards[6]!);
    const callRows = () => lines(group).filter((row) => /list-\d|more call/.test(row));
    for (const [index, card] of cards.entries()) {
        card.updateResult({
            content: [{ type: "text", text: "ok" }],
            details: undefined,
            isError: false,
        });
        runtime.emit("tool_execution_end", { toolCallId: `tool-${index}`, isError: false });
    }
    const settled = callRows();
    assert.equal(settled.length, 6, "Five calls and the overflow row");
    assert.match(settled[0]!, /list-2\.ts/);
    assert.match(settled[4]!, /list-6\.ts/);
    assert.match(settled[5]!, /\[\+\] 2 more calls/);
});

test(`on failed standalone collapsed card carries the error on its heading without growing`, (t) => {
    const runtime = fixture(t, "on");
    const partial = {
        content: [{ type: "text" as const, text: "building..." }],
        details: undefined,
    };
    const card = runtime.add("bash", { command: "npm test" }, partial, true, true);
    const target = runtime.target(card);
    const runningRows = target.render(120).length;
    card.updateResult({
        content: [{ type: "text", text: "Error: boom\nmore detail" }],
        details: undefined,
        isError: true,
    });
    const failed = lines(target);
    assert.equal(failed.length, runningRows, "Failing must not add a row");
    const errorRows = failed.filter((row) => row.includes("Error: boom"));
    assert.equal(errorRows.length, 1, "Error text appears on exactly one row");
    assert.match(errorRows[0]!, /npm test/);
    assert.doesNotMatch(errorRows[0]!, /\[X\]|· failed/);
    const failedHeading = target
        .render(120)
        .find((row) => stripVTControlCharacters(row).includes("npm test"))!;
    assert.ok(failedHeading.includes(runtime.theme.fg("error", "●")));
    clickDisclosure(target);
    const expanded = lines(target);
    assert.ok(
        expanded.some((row) => /^ │ │ Error: boom\s*$/.test(row)),
        "Body shows first line",
    );
    assert.ok(
        expanded.some((row) => /^ │ │ more detail\s*$/.test(row)),
        "Body shows full output",
    );
    assert.doesNotMatch(expanded.find((row) => row.includes("npm test")) ?? "", /Error: boom/);
});

test(`on failed collapsed card clips a very long error so the command stays visible`, (t) => {
    const runtime = fixture(t, "on");
    const partial = { content: [], details: undefined };
    const card = runtime.add("bash", { command: "npm run lint" }, partial, true, true);
    const target = runtime.target(card);
    card.updateResult({
        content: [{ type: "text", text: `Error: ${"x".repeat(400)}` }],
        details: undefined,
        isError: true,
    });
    const heading = lines(target).find((row) => row.includes("npm run lint"));
    assert.ok(heading, "Heading row exists");
    const coloredHeading = target
        .render(120)
        .find((row) => stripVTControlCharacters(row).includes("npm run lint"))!;
    assert.ok(coloredHeading.includes(runtime.theme.fg("error", "●")));
    assert.match(heading, /npm run lint/);
    assert.match(heading, /…/);
    assert.doesNotMatch(heading, /x{200}/);
});

for (const name of ["codemode", "multi_tool_use.parallel"]) {
    test(`${name} headings inherit a shared stage and use toolTitle for mixed or empty lists`, (t) => {
        const runtime = fixture(t);
        enableBoldStyling(t, runtime.theme);
        const sharedStage = stageText(runtime.theme, "read", name);
        const toolTitle = runtime.theme.fg("toolTitle", name);
        for (const [children, title] of [
            [["read", "read"], sharedStage],
            [["read", "edit"], toolTitle],
            [[], toolTitle],
        ] as const) {
            const args =
                name === "codemode"
                    ? {}
                    : {
                          tool_uses: children.map((recipient_name) => ({
                              recipient_name,
                              parameters: {},
                          })),
                      };
            const details =
                name === "codemode"
                    ? { calls: children.map((child) => ({ name: child, status: "done" })) }
                    : undefined;
            const card = runtime.add(name, args, { content: [], details });
            const heading = () =>
                card.render(120).find((row) => stripVTControlCharacters(row).includes(name));
            const expected = runtime.theme.bold(title);
            assert.ok(
                heading()?.includes(expected),
                `collapsed heading for ${JSON.stringify(children)}`,
            );
            card.setExpanded(true);
            assert.ok(
                heading()?.includes(expected),
                `expanded heading for ${JSON.stringify(children)}`,
            );
        }
    });

    test(`${name} nested partial events repaint output and expose all hidden lines`, async (t) => {
        const runtime = fixture(t);
        const card = runtime.add(name, {}, { content: [], details: { calls: [] } }, true, true);
        runtime.add("read", { path: "neighbour.ts" }, undefined, false);
        assert.equal(
            runtime.target(card),
            card,
            "Composite calls keep their own ledger before arguments arrive",
        );
        runtime.emit("tool_execution_start", { toolCallId: "tool-0", toolName: name, args: {} });
        runtime.emit("tool_execution_start", {
            toolCallId: "child",
            parentToolCallId: "tool-0",
            toolName: "bash",
            args: { command: "npm run build" },
        });
        clickDisclosure(card);
        const partial = {
            content: [
                {
                    type: "text" as const,
                    text:
                        Array.from({ length: 40 }, (_, index) => `nested-line-${index}`).join(
                            "\n",
                        ) + "\nnewest-nested-token",
                },
            ],
            details: undefined,
        };
        const requests = runtime.requests();
        runtime.emit("tool_execution_update", {
            toolCallId: "child",
            parentToolCallId: "tool-0",
            toolName: "bash",
            partialResult: partial,
        });
        assert.ok(
            runtime.requests() > requests,
            "Nested partial output requests an immediate repaint",
        );
        assert.match(output(card), /newest-nested-token/);
        assert.doesNotMatch(output(card), /nested-line-0\b/);
        const hidden = lines(card).findIndex((line) =>
            line.includes("[+] more output · open full output"),
        );
        assert.ok(hidden >= 0);
        const ready = runtime.nextOutput();
        click(card, hidden, 12);
        const panel = await ready;
        assert.match(output(panel), /nested-line-0\b/);
        panel.handleInput?.("\x1b[F");
        assert.match(output(panel), /newest-nested-token/);
        panel.handleInput?.("\x1b");
        // The call has no arguments, so an expanded parent is recognized by its missing hint.
        const parent = output(card);
        assert.match(
            parent,
            /nested-line-39/,
            "Browsing a child output preserves its expanded parent",
        );
        assert.doesNotMatch(lines(card)[0]!, /\[\+\] more/);
        runtime.emit("tool_execution_end", {
            toolCallId: "child",
            parentToolCallId: "tool-0",
            isError: true,
            result: {
                content: [{ type: "text", text: "nested-build-failed" }],
                details: undefined,
            },
        });
        assert.match(output(card), /1 failed/);
        assert.doesNotMatch(output(card), /\[X\]/);
        assert.match(output(card), /nested-build-failed/);
    });
}

test("thinking uses live summary stages, reserves its initial row and retains all expanded content", (t) => {
    const runtime = fixture(t, "on", true);
    const initial = {
        role: "assistant",
        api: "openai-codex-responses",
        content: [{ type: "thinking", thinking: "" }],
        timestamp: 2468,
    } as AssistantMessage;
    const assistant = new AssistantMessageComponent(initial, true, getMarkdownTheme());
    runtime.chat.addChild(assistant);
    runtime.emit("message_update", {
        message: initial,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    const expectedRow = lines(assistant).findIndex((line) => /Thinking\b/.test(line));
    assert.doesNotMatch(output(assistant), /\[\+\] more/);
    const first = structuredClone(initial);
    first.content[0] = { type: "thinking", thinking: "**First stage**\n\nfirst-stage-body" };
    runtime.emit("message_update", {
        message: first,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
    });
    assistant.updateContent(first, true);
    assert.equal(
        lines(assistant).findIndex((line) => /Thinking\b/.test(line)),
        expectedRow,
    );
    const latest = structuredClone(first);
    latest.content[0] = {
        type: "thinking",
        thinking:
            "**First stage**\n\nfirst-stage-body\n**Latest stage**\n\n```mermaid\ngraph TD; newest-thinking-token",
        thinkingSignature: JSON.stringify({
            type: "reasoning",
            summary: [{ type: "summary_text", text: "**First stage**\n\nfirst-stage-body" }],
        }),
    };
    runtime.emit("message_update", {
        message: latest,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
    });
    assistant.updateContent(latest, true);
    const native = runtime.tui as TuiAltScreen;
    native.renderNow();
    const actual = native.getScreenLines().map(stripVTControlCharacters).join("\n");
    assert.match(actual, /Latest stage/);
    assert.match(actual, /newest-thinking-token/);
    assert.doesNotMatch(actual, /first-stage-body/);
    clickDisclosure(assistant);
    assert.match(output(assistant), /first-stage-body/);
    assert.match(output(assistant), /newest-thinking-token/);
    const completed = structuredClone(latest);
    completed.content[0] = {
        type: "thinking",
        thinking: "**First stage**\n\nfirst-stage-body\n**Latest stage**\n\nnewest-thinking-token",
        thinkingSignature: JSON.stringify({
            type: "reasoning",
            summary: [{ type: "summary_text", text: "**Final stage**\n\ncanonical-final-body" }],
        }),
    };
    runtime.emit("message_update", {
        message: completed,
        assistantMessageEvent: { type: "thinking_end", contentIndex: 0 },
    });
    runtime.emit("message_end", { message: completed });
    assistant.updateContent(completed, false);
    click(assistant, 2, 100);
    assert.match(output(assistant), /Final stage/);
    assert.match(output(assistant), /canonical-final-body/);
});

test("thinking tokens survive late native refreshes and final messages remain authoritative", (t) => {
    const runtime = fixture(t);
    const initial = {
        role: "assistant",
        content: [{ type: "thinking", thinking: "first-token" }],
        timestamp: 3579,
    } as AssistantMessage;
    const assistant = new AssistantMessageComponent(initial, true, getMarkdownTheme());
    runtime.chat.addChild(assistant);
    runtime.emit("message_update", {
        message: initial,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    const latest = structuredClone(initial);
    latest.content[0] = { type: "thinking", thinking: "first-token\nnewest-token" };
    runtime.emit("message_update", {
        message: latest,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
    });
    assistant.updateContent(initial, true);
    assert.match(output(assistant), /newest-token/);
    clickDisclosure(assistant);
    const expanded = structuredClone(latest);
    expanded.content[0] = {
        type: "thinking",
        thinking: "first-token\nnewest-token\nexpanded-newest-token",
    };
    runtime.emit("message_update", {
        message: expanded,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
    });
    assistant.updateContent(latest, true);
    assert.match(output(assistant), /expanded-newest-token/);
    assert.doesNotMatch(output(assistant), /\[\+\] more/);
    const completed = structuredClone(expanded);
    completed.content[0] = { type: "thinking", thinking: "authoritative-final-thinking" };
    runtime.emit("message_end", { message: completed });
    assistant.updateContent(completed, false);
    assert.match(output(assistant), /authoritative-final-thinking/);
    assert.doesNotMatch(output(assistant), /expanded-newest-token/);
});

test("thinking run assembly preserves interleaved native prose, streamed bodies and native errors", (t) => {
    const runtime = fixture(t);
    const initial = {
        role: "assistant",
        content: [
            { type: "thinking", thinking: "earlier-thinking" },
            { type: "text", text: "Native assistant prose" },
            { type: "thinking", thinking: "" },
        ],
        timestamp: 4680,
    } as AssistantMessage;
    const assistant = new AssistantMessageComponent(initial, true, getMarkdownTheme());
    runtime.chat.addChild(assistant);
    runtime.emit("message_update", {
        message: initial,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 2 },
    });
    const before = output(assistant);
    assert.match(before, /Native assistant prose/);
    assert.match(before, /earlier-thinking/);
    const expectedRow = lines(assistant).findLastIndex((line) => /Thinking\b/.test(line));
    const latest = structuredClone(initial);
    latest.content[2] = { type: "thinking", thinking: "latest-thinking-after-prose" };
    runtime.emit("message_update", {
        message: latest,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 2 },
    });
    assistant.updateContent(latest, true);
    const actual = output(assistant);
    assert.equal(
        lines(assistant).findLastIndex((line) => /Thinking\b/.test(line)),
        expectedRow,
    );
    assert.equal((actual.match(/Native assistant prose/g) ?? []).length, 1);
    assert.equal((actual.match(/earlier-thinking/g) ?? []).length, 1);
    assert.equal((actual.match(/latest-thinking-after-prose/g) ?? []).length, 1);
    const completed = {
        ...latest,
        stopReason: "error" as const,
        errorMessage: "provider-stream-error",
    };
    runtime.emit("message_end", { message: completed });
    assistant.updateContent(completed, false);
    assert.match(output(assistant), /Error: provider-stream-error/);
    runtime.mounted.dispose();
    assistant.setHideThinkingBlock(false);
    assert.match(output(assistant), /Native assistant prose/);
    assert.match(output(assistant), /latest-thinking-after-prose/);
});

test("codemode shows live nested calls despite empty or stale partial metadata and advances moon-phase marks at the minimum interval", (t) => {
    t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 3000 });
    const runtime = fixture(t);
    const parent = "tool-0";
    const card = runtime.add(
        "codemode",
        { code: "text(await tools.read({ path: 'live.ts' }));" },
        { content: [], details: { calls: [] } },
        true,
        true,
    );
    runtime.emit("tool_execution_start", { toolCallId: parent, toolName: "codemode", args: {} });
    // The parent is not a call: before the first nested call the heading counts none, but its mark still runs.
    assert.match(output(card), new RegExp(`${RUNNING_MARK} codemode {2}0 calls`));
    assert.doesNotMatch(output(card), /1 call|running/);
    assert.doesNotMatch(output(card), /tools\.read|Preparing script/, "No script preview");
    assert.equal(
        lines(card).filter((row) => row.trim()).length,
        1,
        "Only the heading row shows until the first nested call",
    );
    runtime.emit("tool_execution_start", {
        toolCallId: "nested-read",
        parentToolCallId: parent,
        toolName: "read",
        args: { path: "live.ts" },
    });
    // Mocked time 3000ms at the 300ms minimum interval lands on the third phase.
    assert.match(output(card), /└ ◑ read {2}live\.ts$/m);
    assert.doesNotMatch(output(card), /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/);
    assert.doesNotMatch(output(card), /read.*running/, "Running rows show a mark, not a word");
    const first = output(card);
    t.mock.timers.tick(150);
    assert.equal(output(card), first);
    t.mock.timers.tick(150);
    assert.match(output(card), /└ ◒ read {2}live\.ts$/m, "The mark advances one phase");
    runtime.emit("tool_execution_end", {
        toolCallId: "nested-read",
        parentToolCallId: parent,
        isError: false,
        durationMs: 60,
    });
    assert.match(output(card), /● read {2}live\.ts · 60ms/);
    const partial = {
        content: [],
        details: { calls: [{ name: "read", args: '{"path":"live.ts"}', status: "running" }] },
        isError: false,
    };
    card.updateResult(partial, true);
    runtime.emit("tool_execution_start", {
        toolCallId: "nested-bash",
        parentToolCallId: parent,
        toolName: "bash",
        args: { command: "npm run build" },
    });
    const active = output(card);
    assert.match(active, /2 calls · 1 running/);
    assert.match(active, /● read {2}live\.ts/);
    assert.match(active, new RegExp(`${RUNNING_MARK} bash {2}npm run build`));
    assert.equal(
        (active.match(/read {2}live.ts/g) ?? []).length,
        1,
        "Metadata and execution events describe one call",
    );
    runtime.emit("tool_execution_end", {
        toolCallId: "nested-bash",
        parentToolCallId: parent,
        isError: true,
        durationMs: 90,
    });
    assert.match(output(card), /2 calls · 1 failed/);
    assert.doesNotMatch(output(card), /running|\[X\]|· failed/);
    assert.match(output(card), /● bash {2}npm run build · 90ms/);
});

const helperOutput = "Script completed\nWall time 0.1 seconds\nOutput:\nread, bash, edit";

test("codemode that makes no nested calls reports 0 calls while streaming and after completion", (t) => {
    const runtime = fixture(t);
    const card = runtime.stream("codemode");
    card.updateArgs({ code: "text(ALL_TOOLS.join(', '));" });
    card.setArgsComplete();
    card.markExecutionStarted();
    runtime.emit("tool_execution_start", {
        toolCallId: "tool-0",
        toolName: "codemode",
        args: {},
    });
    card.updateResult({ content: [], details: { calls: [] }, isError: false }, true);
    const running = output(card);
    assert.match(running, new RegExp(`${RUNNING_MARK} codemode {2}0 calls`));
    assert.doesNotMatch(running, /1 call/);
    card.updateResult({
        content: [{ type: "text", text: helperOutput }],
        details: { calls: [] },
        isError: false,
    });
    runtime.emit("tool_execution_end", { toolCallId: "tool-0", isError: false });
    const finished = output(card);
    assert.match(finished, /● codemode {2}0 calls/);
    assert.doesNotMatch(finished, /1 call|running/);
    assert.equal(
        lines(card).filter((row) => row.trim()).length,
        1,
        "No call row exists under the heading",
    );
});

test("replayed codemode with no nested calls reports 0 calls and with one nested call shows exactly one row", (t) => {
    const runtime = fixture(t);
    const empty = runtime.add(
        "codemode",
        { code: "text(ALL_TOOLS.join(', '));" },
        { content: [{ type: "text", text: helperOutput }], details: { calls: [] } },
    );
    const emptyOutput = output(empty);
    assert.match(emptyOutput, /● codemode {2}0 calls/);
    assert.doesNotMatch(emptyOutput, /1 call/);

    const single = runtime.add(
        "codemode",
        { code: "text(await tools.bash({ command: 'ls' }));" },
        {
            content: [{ type: "text", text: helperOutput }],
            details: {
                calls: [
                    {
                        id: "tool-0/1",
                        name: "bash",
                        args: '{"command":"ls"}',
                        status: "ok",
                        durationMs: 12,
                    },
                ],
            },
        },
    );
    const singleLines = lines(single);
    assert.match(output(single), /● codemode {2}1 call\b/);
    assert.doesNotMatch(output(single), /1 calls|0 calls/);
    const rows = singleLines.filter((row) => /[├└] /.test(row));
    assert.equal(rows.length, 1);
    assert.match(rows[0]!, /└ ● bash {2}ls/);
});

test("streaming codemode keeps its collapsed card script-free and only adds call rows", (t) => {
    const runtime = fixture(t);
    const parent = "tool-0";
    const script = [
        "const listing = await tools.bash({ command: 'ls -la' });",
        "const source = await tools.read({ path: 'src/index.ts' });",
        "text(listing + source);",
    ].join("\n");
    // Raw code or the empty-script placeholder would flash before the call tree replaces it.
    const scriptPreview = /const |tools\.|text\(|Preparing script/;
    // Status marks and durations change in place; the call name and summary identify the row.
    const callLabel = (row: string) =>
        row.replace(/^(?: │ )?\s*[├└] \S /, "").replace(/ · \d+ms$/, "");
    const card = runtime.stream("codemode");
    const frames: string[][] = [];
    const capture = () => {
        const rows = lines(card);
        const previous = frames.at(-1) ?? [];
        assert.doesNotMatch(
            rows.join("\n"),
            scriptPreview,
            "The collapsed card never previews the script",
        );
        assert.ok(
            rows.length >= previous.length,
            `The card shrank from ${previous.length} to ${rows.length} rows`,
        );
        assert.match(rows[1]!, /codemode/);
        for (const [index, row] of previous.entries())
            if (index >= 2)
                assert.equal(callLabel(rows[index]!), callLabel(row), `Row ${index} moved`);
        frames.push(rows);
        return rows;
    };
    capture();
    // The first update can arrive before any code has streamed.
    for (const code of ["", "const lis", script.slice(0, 70), script]) {
        card.updateArgs({ code });
        capture();
    }
    card.setArgsComplete();
    card.markExecutionStarted();
    runtime.emit("tool_execution_start", {
        toolCallId: parent,
        toolName: "codemode",
        args: { code: script },
    });
    assert.equal(capture().length, 2, "Only the heading follows the leading spacer");
    const nested = [
        { id: "nested-bash", name: "bash", args: { command: "ls -la" } },
        { id: "nested-read", name: "read", args: { path: "src/index.ts" } },
    ];
    for (const call of nested) {
        runtime.emit("tool_execution_start", {
            toolCallId: call.id,
            parentToolCallId: parent,
            toolName: call.name,
            args: call.args,
        });
        capture();
        runtime.emit("tool_execution_end", {
            toolCallId: call.id,
            parentToolCallId: parent,
            isError: false,
            durationMs: 20,
        });
        capture();
    }
    card.updateResult({
        content: [{ type: "text", text: "Script completed\nWall time 0.1 seconds\nOutput:\ndone" }],
        details: {
            calls: nested.map((call) => ({
                name: call.name,
                args: JSON.stringify(call.args),
                status: "done",
            })),
        },
        isError: false,
    });
    runtime.emit("tool_execution_end", { toolCallId: parent, isError: false });
    const actual = capture().slice(2).map(callLabel);
    const expected = ["bash  ls -la", "read  src/index.ts"];
    assert.deepEqual(actual, expected);
    card.setExpanded(true);
    const expanded = output(card);
    assert.match(expanded, SCRIPT_LABEL);
    for (const row of script.split("\n")) assert.ok(expanded.includes(row), row);
});

test("expanded tool and group hidden rows open wrapped output and scrolling reaches its final line", async (t) => {
    for (const grouped of [false, true]) {
        const runtime = fixture(t);
        setConfig({ ...config, expandedOutputMaxLines: 3 });
        const content = [
            ...Array.from(
                { length: 7000 },
                (_, index) => `output-${index}: ${"payload ".repeat(15)}`,
            ),
            `${"x".repeat(500)}far-column-sentinel`,
        ].join("\n");
        const card = runtime.add(
            "read",
            { path: "large.log" },
            { content: [{ type: "text", text: content }], details: undefined },
        );
        if (grouped) runtime.add("bash", { command: "echo other" }, undefined, false);
        const target = runtime.target(card);
        assert.equal(target !== card, grouped);
        clickDisclosure(target);
        assert.doesNotMatch(output(target), /output-6999/);
        const rendered = lines(target);
        const hidden = rendered.findIndex((line) =>
            line.includes("[+] more output · open full output"),
        );
        assert.ok(hidden >= 0);
        const ready = runtime.nextOutput();
        click(target, hidden, rendered[hidden]!.indexOf("open full"));
        assert.ok(
            runtime.outputPanel(),
            "The hidden-output row opens a browser instead of collapsing its parent",
        );
        const panel = await ready;
        const panelRows = lines(panel);
        const footerRow = panelRows.findIndex((row) => row.includes("Esc close"));
        assert.equal(
            footerRow,
            panelRows.length - 2,
            "Key hints occupy the bottom footer below output",
        );
        assert.match(panelRows[footerRow - 1]!, /^├─+┤$/);
        assert.match(panelRows[footerRow]!, / c copy +Esc close/);
        assert.doesNotMatch(panelRows[footerRow]!, /\[|\]/);
        assert.doesNotMatch(panelRows[1]!, /↑↓|PgUp|copy|Esc/);
        assert.match(
            output(target),
            INPUT_LABEL,
            "Opening hidden output keeps the expanded tool panel open",
        );
        assert.match(output(panel), /output-0/);
        panel.handleInput?.("\x1b[F");
        assert.match(output(panel), /output-6999/);
        assert.match(output(panel), /7001 lines/);
        assert.match(output(panel), /far-column-sentinel/);
        const wrappedTail = output(panel);
        panel.handleInput?.("\x1b[C");
        panel.handleInput?.("\x1b[D");
        assert.equal(output(panel), wrappedTail, "Wrapped output has no horizontal navigation");
        panel.handleInput?.("\x1b[H");
        assert.match(output(panel), /output-0/);
        for (const width of [1, 2, 8, 20, 40, 120])
            for (const row of panel.render(width)) assert.ok(visibleWidth(row) <= width);
        panel.handleInput?.("\x1b");
        assert.equal(runtime.outputPanel(), undefined);
        assert.deepEqual(runtime.notices, []);
        click(target, 3, 100);
        assert.doesNotMatch(output(target), INPUT_LABEL);
        runtime.mounted.dispose();
    }
});

test("hidden edit and write diff rows browse changes outside the inline preview", async (t) => {
    const runtime = fixture(t);
    setConfig({ ...config, expandedPreviewMaxLines: 8 });
    const before = Array.from({ length: 120 }, (_, index) => `old_${index}`).join("\n");
    const after = Array.from({ length: 120 }, (_, index) => `new_${index}`).join("\n");
    for (const name of ["edit", "write"] as const) {
        const details =
            name === "edit"
                ? {
                      diff: [
                          ...before.split("\n").map((line, index) => `-${index + 1} ${line}`),
                          ...after.split("\n").map((line, index) => `+${index + 1} ${line}`),
                      ].join("\n"),
                  }
                : { luneThemeWrite: { previousContent: before, fileExistedBeforeWrite: true } };
        const card = runtime.add(
            name,
            { path: "file.ts", content: after },
            { content: [{ type: "text", text: "changed" }], details },
        );
        clickDisclosure(card);
        const rendered = lines(card);
        const hidden = rendered.findIndex((line) =>
            line.includes("[+] more diff · open full diff"),
        );
        assert.ok(hidden >= 0, name);
        const ready = runtime.nextOutput();
        click(card, hidden, 40);
        assert.ok(runtime.outputPanel(), "The diff footer opens a full-output browser");
        const panel = await ready;
        panel.handleInput?.("\x1b[F");
        assert.match(output(panel), /new_119/);
        panel.handleInput?.("\x1b[H");
        assert.match(output(panel), /old_0/);
        panel.handleInput?.("\x1b");
        click(card, 3, 100);
        assert.doesNotMatch(output(card), INPUT_LABEL);
    }
});

test("archived native output is loaded in full and disposal closes its output overlay", async (t) => {
    const runtime = fixture(t);
    const directory = await mkdtemp(join(tmpdir(), "lune-full-output-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const fullOutputPath = join(directory, "output.log");
    await writeFile(
        fullOutputPath,
        "native archive first\n" + "full native output\n".repeat(100) + "native archive last",
    );
    const card = runtime.add(
        "bash",
        { command: "node runner.mjs" },
        { content: [{ type: "text", text: "short native preview" }], details: { fullOutputPath } },
    );
    clickDisclosure(card);
    const rendered = lines(card);
    const hidden = rendered.findIndex((line) =>
        line.includes("[+] more output · open full output"),
    );
    const ready = runtime.nextOutput();
    click(card, hidden, 40);
    assert.ok(runtime.outputPanel(), "Archived output opens a full-output browser");
    const panel = await ready;
    assert.match(output(panel), /native archive first/);
    assert.doesNotMatch(output(panel), /short native preview/);
    panel.handleInput?.("\x1b[F");
    assert.match(output(panel), /native archive last/);
    runtime.mounted.dispose();
    assert.equal(runtime.outputPanel(), undefined);
});

test("native fullscreen motion clears disclosure hover after leaving a hint or the transcript", async (t) => {
    const runtime = fixture(t, "on", true);
    const card = runtime.add("read");
    const baseline = card.render(120).join("\n");
    runtime.tui.renderNow();
    const rendered = lines(runtime.chat);
    const row = rendered.findIndex((line) => line.includes("[+] more"));
    const column = rendered[row]!.indexOf("[+] more");
    runtime.terminalInput(`\x1b[<35;${column + 1};${row + 1}M`);
    assert.notEqual(
        card.render(120).join("\n"),
        baseline,
        "Native mouse dispatch highlights the hint",
    );
    runtime.terminalInput("\x1b[<35;119;39M");
    await Promise.resolve();
    assert.equal(
        card.render(120).join("\n"),
        baseline,
        "Moving into empty viewport space removes the highlight",
    );
    runtime.terminalInput(`\x1b[<35;${column + 1};${row + 1}M`);
    assert.notEqual(card.render(120).join("\n"), baseline);
    runtime.terminalInput("\x1b[<35;4;3M");
    await Promise.resolve();
    assert.equal(
        card.render(120).join("\n"),
        baseline,
        "Moving onto non-clickable card content removes the highlight",
    );
});

test("native fullscreen clicks open a grouped output browser, its keys scroll, and content clicks close the group", async (t) => {
    const runtime = fixture(t, "on", true);
    setConfig({ ...config, expandedOutputMaxLines: 3 });
    const text = Array.from({ length: 100 }, (_, index) => `native-row-${index}`).join("\n");
    const card = runtime.add(
        "read",
        { path: "native.log" },
        { content: [{ type: "text", text }], details: undefined },
    );
    runtime.add("bash", { command: "echo other" }, undefined, false);
    assert.notEqual(runtime.target(card), card, "The two calls form one group");
    assert.ok(runtime.tui instanceof TuiAltScreen);
    const native = runtime.tui;
    const sendClick = (label: string) => {
        native.renderNow();
        const screen = native.getScreenLines().map(stripVTControlCharacters);
        const row = screen.findIndex((line) => line.includes(label));
        assert.ok(row >= 0, label);
        const column = screen[row]!.indexOf(label);
        runtime.terminalInput(`\x1b[<0;${column + 1};${row + 1}M`);
        runtime.terminalInput(`\x1b[<0;${column + 1};${row + 1}m`);
    };
    sendClick("[+] more");
    assert.match(output(runtime.chat), INPUT_LABEL);
    const ready = runtime.nextOutput();
    sendClick("[+] more output · open full output");
    assert.ok(runtime.outputPanel());
    const panel = await ready;
    native.renderNow();
    const screen = native.getScreenLines().map(stripVTControlCharacters);
    const hintRow = screen.findIndex((line) => line.includes("Esc close"));
    const column = screen[hintRow]!.indexOf("Esc close");
    const panelWidth = visibleWidth(screen[hintRow - 1]!.trim());
    const baseline = panel.render(panelWidth).join("\n");
    runtime.terminalInput(`\x1b[<35;${column + 2};${hintRow + 1}M`);
    assert.equal(
        panel.render(panelWidth).join("\n"),
        baseline,
        "Keyboard hints have no hover styling",
    );
    runtime.terminalInput("\x1b[<35;1;1M");
    await Promise.resolve();
    assert.equal(
        panel.render(panelWidth).join("\n"),
        baseline,
        "Moving outside the panel keeps plain keyboard hints unchanged",
    );
    runtime.terminalInput("\x1b[F");
    native.renderNow();
    assert.match(native.getScreenLines().map(stripVTControlCharacters).join("\n"), /native-row-99/);
    sendClick("Esc close");
    assert.equal(runtime.outputPanel(), panel, "Clicking a keyboard hint has no action");
    runtime.terminalInput("\x1b");
    assert.equal(runtime.outputPanel(), undefined);
    assert.match(output(runtime.chat), INPUT_LABEL);
    sendClick("native-row-0");
    assert.doesNotMatch(output(runtime.chat), INPUT_LABEL);
});

test("mouse-disabled tool cards never fall through to Pi's whole-card expansion and disposal retires hooks", (t) => {
    const runtime = fixture(t);
    const card = runtime.add("read");
    setConfig({ ...config, fullscreenMouse: false });
    const expected = output(card);
    clickDisclosure(card);
    click(card, 1, 1);
    assert.equal(output(card), expected);
    runtime.mounted.dispose();
    assert.equal(runtime.widgets.size, 0);
    assert.equal(
        [...runtime.listeners.values()].reduce((count, values) => count + values.size, 0),
        0,
    );
});

test("a mounted host publishes the activity renderer, which renders the host's expand key, and dispose retires it", (t) => {
    const runtime = fixture(t);

    const published = luneThemeRenderer();
    setConfig({ ...config, previewLines: 0 });
    const activity = published?.renderActivity(
        { title: "Agents", entries: [{ name: "run", status: "done", output: "a\nb" }] },
        { expanded: false },
        runtime.theme,
    );
    const rendered = activity ? lines(activity) : [];
    runtime.mounted.dispose();
    runtime.mounted.dispose();

    assert.equal(published?.version, 1);
    assert.deepEqual(rendered.slice(-1), ["       [+] 2 lines · ctrl+o to expand"]);
    assert.equal(luneThemeRenderer(), undefined);
});

type Expandable = Component & { setExpanded(expanded: boolean): void };
const assistantStart = { message: { role: "assistant" } };

test("a group or card expanded by Pi's own toggle survives the next assistant message", (t) => {
    const runtime = fixture(t);
    const single = runtime.add("ls");
    runtime.chat.addChild(new Text("Separator", 0, 0));
    const first = runtime.add("read");
    runtime.add("bash", { command: "echo done" }, undefined, false);
    const group = runtime.target(first) as Expandable;

    (single as unknown as Expandable).setExpanded(true);
    group.setExpanded(true);
    runtime.emit("message_start", assistantStart);

    assert.match(output(single), INPUT_LABEL);
    assert.match(output(group), INPUT_LABEL);
});

test("a click-opened card stays open at a text start and at the next assistant message", (t) => {
    const runtime = fixture(t);
    const card = runtime.add("read");
    clickDisclosure(card);
    assert.match(output(card), INPUT_LABEL);

    runtime.emit("message_update", {
        message: { role: "assistant", content: [] },
        assistantMessageEvent: { type: "text_start", contentIndex: 0 },
    });
    assert.match(output(card), INPUT_LABEL);

    runtime.emit("message_start", assistantStart);
    assert.match(output(card), INPUT_LABEL);
});

function emitNewRound(runtime: ReturnType<typeof fixture>) {
    const message = {
        role: "assistant",
        content: [{ type: "thinking", thinking: "" }],
        timestamp: 4242,
    } as AssistantMessage;
    runtime.chat.addChild(new AssistantMessageComponent(message, true, getMarkdownTheme()));
    runtime.emit("message_start", { message });
    for (const assistantMessageEvent of [
        { type: "thinking_start", contentIndex: 0 },
        { type: "thinking_delta", contentIndex: 0, delta: "plan" },
        { type: "thinking_end", contentIndex: 0, content: "plan" },
        { type: "text_start", contentIndex: 1 },
    ])
        runtime.emit("message_update", { message, assistantMessageEvent });
}

test("a click-opened card or group stays expanded through a new round's thinking and text events", (t) => {
    const runtime = fixture(t);
    const card = runtime.add("ls");
    clickDisclosure(card);
    const first = runtime.add("read");
    runtime.add("bash", { command: "echo done" }, undefined, false);
    const group = runtime.target(first);
    clickDisclosure(group);
    assert.match(output(group), INPUT_LABEL);

    emitNewRound(runtime);
    assert.match(output(group), INPUT_LABEL);

    const lone = runtime.add("find");
    clickDisclosure(runtime.target(lone));
    assert.match(output(lone), INPUT_LABEL);
    emitNewRound(runtime);
    assert.match(output(lone), INPUT_LABEL);
});

test("a group formed around a click-opened card starts open and stays open at the next assistant message", (t) => {
    const runtime = fixture(t);
    const first = runtime.add("read");
    clickDisclosure(first);
    assert.match(output(first), INPUT_LABEL);

    runtime.add("bash", { command: "echo done" }, undefined, false);
    const group = runtime.target(first);
    const opened = output(group);
    assert.notEqual(group, first);
    assert.match(opened, INPUT_LABEL);
    assert.doesNotMatch(opened, /\[\+\] more/);

    runtime.emit("message_start", assistantStart);
    assert.match(output(group), INPUT_LABEL);
    assert.doesNotMatch(output(group), /\[\+\] more/);
});

test("opening another card collapses a group that inherited its open card", (t) => {
    const runtime = fixture(t);
    const first = runtime.add("read");
    clickDisclosure(first);
    runtime.add("bash", { command: "echo done" }, undefined, false);
    const group = runtime.target(first);
    assert.match(output(group), INPUT_LABEL);

    const other = runtime.add("ls");
    clickDisclosure(runtime.target(other));

    assert.match(output(group), /\[\+\] more/);
    assert.doesNotMatch(output(group), INPUT_LABEL);
    assert.match(output(other), INPUT_LABEL);
});

function activityFixture(t: TestContext) {
    const runtime = fixture(t);
    setConfig({ ...config, previewLines: 3 });
    const published = luneThemeRenderer()!;
    const activity = {
        title: "Agents",
        entries: [
            {
                name: "run",
                status: "done" as const,
                output: Array.from({ length: 6 }, (_, index) => `out ${index + 1}`).join("\n"),
            },
        ],
    };
    const render = (key: object | undefined, expanded = false) =>
        published.renderActivity(activity, { expanded, key }, runtime.theme);
    return { runtime, render };
}
function mouse(
    component: Component,
    type: "click" | "move",
    row: number,
    column: number,
    button: "left" | "right" = "left",
) {
    const width = 120;
    return component.handleMouse?.({
        type,
        button,
        x: column,
        y: row,
        screenX: column,
        screenY: row,
        width,
        height: component.render(width).length,
    } as TuiMouseEvent);
}
function hintAt(component: Component, pattern: RegExp) {
    const rendered = lines(component);
    const row = rendered.findIndex((line) => pattern.test(line));
    return { row, column: rendered[row]?.search(pattern) ?? -1 };
}

test("a keyed activity card shows clickable hints instead of the keyboard hint", (t) => {
    const { render } = activityFixture(t);

    const actual = lines(render({}));

    assert.match(actual[0]!, /^● Agents.*\[\+\] more$/);
    assert.ok(actual.some((row) => /\[\+\] 3 earlier lines$/.test(row)));
    assert.ok(actual.every((row) => !/ctrl\+o/.test(row)));
});

test("clicking the heading hint expands a keyed card and clicking its content collapses it", (t) => {
    const { render } = activityFixture(t);
    const card = render({});
    const { row, column } = hintAt(card, /\[\+\] more/);

    const opened = mouse(card, "click", row, column);

    assert.equal(opened?.handled, true);
    assert.match(output(card), /out 1\b/);
    assert.doesNotMatch(output(card), /\[\+\] more|earlier lines/);

    const closed = mouse(card, "click", 1, 5);
    assert.equal(closed?.handled, true);
    assert.doesNotMatch(output(card), /out 1\b/);
    assert.match(output(card), /\[\+\] more/);
});

test("clicking the earlier-lines row expands a keyed card", (t) => {
    const { render } = activityFixture(t);
    const card = render({});
    const { row, column } = hintAt(card, /\[\+\] 3 earlier lines/);

    const result = mouse(card, "click", row, column);

    assert.equal(result?.handled, true);
    assert.match(output(card), /out 1\b/);
});

test("clicks away from the hints, with other buttons or with mouse disabled do not expand a keyed card", (t) => {
    const { render } = activityFixture(t);
    const card = render({});
    const baseline = output(card);
    const { row, column } = hintAt(card, /\[\+\] more/);

    const onEntry = mouse(card, "click", 1, 5);
    const rightButton = mouse(card, "click", row, column, "right");
    setConfig({ ...config, fullscreenMouse: false });
    const disabled = mouse(card, "click", row, column);

    assert.equal(onEntry, undefined);
    assert.equal(rightButton, undefined);
    assert.equal(disabled, undefined);
    assert.equal(output(card), baseline);
});

test("hovering a hint highlights it with the accent color and moving away restores it", (t) => {
    const { runtime, render } = activityFixture(t);
    const card = render({});
    const rawHint = (rows: readonly string[]) => rows[0]!.slice(rows[0]!.indexOf("[+] more") - 20);
    const accent = hoverText(runtime.theme, "[+] more");
    const dim = runtime.theme.fg("dim", "[+] more");
    const { row, column } = hintAt(card, /\[\+\] more/);
    assert.ok(rawHint(card.render(120)).includes(dim));

    const over = mouse(card, "move", row, column);
    const hovered = card.render(120);
    const off = mouse(card, "move", 1, 5);
    const restored = card.render(120);

    assert.equal(over?.handled, true);
    assert.equal(over?.render, true);
    assert.ok(hovered[0]!.endsWith(accent));
    assert.equal(off?.render, true);
    assert.ok(restored[0]!.endsWith(dim));
});

test("a card rebuilt with the same key stays open, another key and a changed host value do not", (t) => {
    const { render } = activityFixture(t);
    const key = {};
    const first = render(key);
    const { row, column } = hintAt(first, /\[\+\] more/);
    mouse(first, "click", row, column);

    const sameKey = output(render(key));
    const otherKey = output(render({}));
    const hostOpened = output(render(key, true));
    const hostClosed = output(render(key, false));

    assert.match(sameKey, /out 1\b/);
    assert.doesNotMatch(otherKey, /out 1\b/);
    assert.match(otherKey, /\[\+\] more/);
    assert.match(hostOpened, /out 1\b/);
    assert.doesNotMatch(hostClosed, /out 1\b/);
});

test("opening another card collapses a click-opened activity card, an assistant message does not", (t) => {
    const { runtime, render } = activityFixture(t);
    const key = {};
    const open = () => {
        const card = render(key);
        const { row, column } = hintAt(card, /\[\+\] more/);
        mouse(card, "click", row, column);
        return card;
    };

    const first = open();
    assert.match(output(first), /out 1\b/);
    const other = runtime.add("ls");
    clickDisclosure(runtime.target(other));
    assert.doesNotMatch(output(render(key)), /out 1\b/);

    const second = open();
    assert.match(output(second), /out 1\b/);
    runtime.emit("message_start", assistantStart);
    assert.match(output(render(key)), /out 1\b/);
});

test("an activity card that Pi's expand toggle took over is not closed by opening another card", (t) => {
    const { runtime, render } = activityFixture(t);
    const key = {};
    const card = render(key);
    const { row, column } = hintAt(card, /\[\+\] more/);
    mouse(card, "click", row, column);

    assert.match(output(render(key, true)), /out 1\b/);
    const other = runtime.add("ls");
    clickDisclosure(runtime.target(other));

    assert.match(output(render(key, true)), /out 1\b/);
});

test("an activity card without a key has no click targets", (t) => {
    const { render } = activityFixture(t);
    const card = render(undefined);

    const result = mouse(card, "click", 0, 5);

    assert.equal(result, undefined);
    assert.doesNotMatch(output(card), /\[\+\] more/);
    assert.match(output(card), /\[\+\] 3 earlier lines · ctrl\+o to expand/);
});

const FULL_OUTPUT_ROW = "[+] more output · open full output";

function numbered(prefix: string, count: number) {
    return Array.from({ length: count }, (_, index) => `${prefix} ${index + 1}`).join("\n");
}

function expandedActivity(
    t: TestContext,
    entries: { name: string; output: string; fullOutputPath?: string }[],
    maxLines: number,
) {
    const runtime = fixture(t);
    setConfig({ ...config, previewLines: 3, expandedOutputMaxLines: maxLines });
    const published = luneThemeRenderer()!;
    const activity = {
        title: "Agents",
        entries: entries.map((entry) => ({ ...entry, status: "done" as const })),
    };
    const key = {};
    const render = (options: { key?: object } = { key }) =>
        published.renderActivity(activity, { expanded: false, ...options }, runtime.theme);
    const card = render();
    const { row, column } = hintAt(card, /\[\+\] more/);
    mouse(card, "click", row, column);
    return { runtime, card, render };
}

test("an expanded keyed card shows only the last expandedOutputMaxLines of output and a full-output row right after it", (t) => {
    const { card } = expandedActivity(t, [{ name: "run", output: numbered("out", 6) }], 4);

    const actual = lines(card);

    const last = actual.findIndex((row) => /out 6\b/.test(row));
    assert.deepEqual(
        actual.filter((row) => /out \d/.test(row)).map((row) => row.match(/out \d/)![0]),
        ["out 3", "out 4", "out 5", "out 6"],
    );
    assert.ok(actual[last + 1]!.includes(FULL_OUTPUT_ROW));
    assert.equal(actual.filter((row) => row.includes(FULL_OUTPUT_ROW)).length, 1);
});

test("an expanded keyed card whose output fits shows no full-output row", (t) => {
    const { card } = expandedActivity(t, [{ name: "run", output: numbered("out", 6) }], 6);

    const actual = output(card);

    assert.match(actual, /out 1\b/);
    assert.doesNotMatch(actual, /open full output/);
});

test("with two entries only the one whose output is cut gets a full-output row, placed after its own output", (t) => {
    const { card } = expandedActivity(
        t,
        [
            { name: "alpha", output: numbered("a", 6) },
            { name: "beta", output: numbered("b", 2) },
        ],
        3,
    );

    const actual = lines(card);

    const lastAlpha = actual.findIndex((row) => /a 6\b/.test(row));
    const beta = actual.findIndex((row) => /beta/.test(row));
    assert.equal(actual.filter((row) => row.includes(FULL_OUTPUT_ROW)).length, 1);
    assert.ok(actual[lastAlpha + 1]!.includes(FULL_OUTPUT_ROW));
    assert.equal(beta, lastAlpha + 2);
    assert.match(output(card), /b 1\b[\s\S]*b 2\b/);
});

test("clicking the full-output row opens the complete output under the entry's title and keeps the card expanded", async (t) => {
    const full = numbered("out", 6);
    const { runtime, card } = expandedActivity(t, [{ name: "run", output: full }], 3);
    const { row, column } = hintAt(card, /open full output/);
    const ready = runtime.nextOutput();

    const result = mouse(card, "click", row, column);

    assert.equal(result?.handled, true);
    assert.ok(runtime.outputPanel());
    const panel = await ready;
    assert.match(output(panel), /run · full output/);
    assert.match(output(panel), /out 1\b[\s\S]*out 6\b/);
    assert.match(output(card), /out 4\b/);
    assert.match(output(card), /open full output/);
    assert.doesNotMatch(lines(card)[0]!, /\[\+\] more/);
});

test("clicking an expanded card away from its full-output row still collapses it", (t) => {
    const { runtime, card } = expandedActivity(t, [{ name: "run", output: numbered("out", 6) }], 3);

    const result = mouse(card, "click", 1, 5);

    assert.equal(result?.handled, true);
    assert.equal(runtime.outputPanel(), undefined);
    assert.match(output(card), /\[\+\] more/);
    assert.doesNotMatch(output(card), /open full output/);
});

test("hovering one entry's full-output row lights only that row and moving away restores it", (t) => {
    const { runtime, card } = expandedActivity(
        t,
        [
            { name: "alpha", output: numbered("a", 6) },
            { name: "beta", output: numbered("b", 6) },
        ],
        3,
    );
    // The row is repainted on the active surface, so compare the styled text start rather than the closing codes.
    const hoverStart = hoverText(runtime.theme, FULL_OUTPUT_ROW);
    const accent = hoverStart.slice(
        0,
        hoverStart.indexOf(FULL_OUTPUT_ROW) + FULL_OUTPUT_ROW.length,
    );
    const dim = runtime.theme.fg("dim", FULL_OUTPUT_ROW);
    const rows = lines(card);
    const first = rows.findIndex((row) => row.includes(FULL_OUTPUT_ROW));
    const second = rows.findIndex((row, index) => index > first && row.includes(FULL_OUTPUT_ROW));
    const count = (text: string, part: string) => text.split(part).length - 1;
    assert.equal(count(card.render(120).join("\n"), dim), 2);

    const over = mouse(card, "move", second, rows[second]!.indexOf("open full"));
    const hovered = card.render(120);
    const off = mouse(card, "move", 1, 5);
    const restored = card.render(120).join("\n");

    assert.equal(over?.render, true);
    assert.ok(hovered[first]!.includes(dim));
    assert.ok(hovered[second]!.includes(accent));
    assert.equal(count(hovered.join("\n"), accent), 1);
    assert.equal(off?.render, true);
    assert.equal(count(restored, accent), 0);
    assert.equal(count(restored, dim), 2);
});

test("hovering the earlier-lines row of a collapsed keyed card lights the heading hint with it", (t) => {
    const { runtime, render } = activityFixture(t);
    const card = render({});
    const accent = (text: string) => hoverText(runtime.theme, text);
    const { row, column } = hintAt(card, /\[\+\] 3 earlier lines/);

    const over = mouse(card, "move", row, column);
    const hovered = card.render(120);

    assert.equal(over?.render, true);
    assert.ok(hovered[0]!.endsWith(accent("[+] more")));
    assert.ok(hovered[row]!.includes(accent("[+] 3 earlier lines")));
});

test("an expanded card without a key shows all output and no full-output row", (t) => {
    const runtime = fixture(t);
    setConfig({ ...config, expandedOutputMaxLines: 3 });
    const published = luneThemeRenderer()!;
    const card = published.renderActivity(
        {
            title: "Agents",
            entries: [{ name: "run", status: "done", output: numbered("out", 8) }],
        },
        { expanded: true },
        runtime.theme,
    );

    const actual = output(card);

    assert.match(actual, /out 1\b[\s\S]*out 8\b/);
    assert.doesNotMatch(actual, /open full output/);
});

test("with mouse disabled the full-output row neither opens the browser nor highlights", (t) => {
    const { runtime, card } = expandedActivity(t, [{ name: "run", output: numbered("out", 6) }], 3);
    const { row, column } = hintAt(card, /open full output/);
    const baseline = card.render(120).join("\n");
    setConfig({ ...config, fullscreenMouse: false });

    const move = mouse(card, "move", row, column);
    const click = mouse(card, "click", row, column);

    assert.equal(move, undefined);
    assert.equal(click, undefined);
    assert.equal(runtime.outputPanel(), undefined);
    assert.equal(card.render(120).join("\n"), baseline);
});

async function spilledLog(t: TestContext, content: string) {
    const directory = await mkdtemp(join(tmpdir(), "lune-activity-log-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const path = join(directory, "output.log");
    await writeFile(path, content);
    return path;
}

test("an expanded keyed card whose retained tail fits still shows the full-output row when the entry has a spilled log", async (t) => {
    const fullOutputPath = await spilledLog(t, "spilled log");
    const { card } = expandedActivity(
        t,
        [{ name: "run", output: numbered("out", 2), fullOutputPath }],
        6,
    );

    const actual = lines(card);

    const last = actual.findIndex((row) => /out 2\b/.test(row));
    assert.match(output(card), /out 1\b/);
    assert.ok(actual[last + 1]!.includes(FULL_OUTPUT_ROW));
});

test("clicking the full-output row of an entry with a spilled log browses the file instead of the tail", async (t) => {
    const fullOutputPath = await spilledLog(
        t,
        "log first line\n" + "log middle\n".repeat(80) + "log last line",
    );
    const { runtime, card } = expandedActivity(
        t,
        [{ name: "run", output: numbered("tail", 2), fullOutputPath }],
        6,
    );
    const { row, column } = hintAt(card, /open full output/);
    assert.ok(row >= 0, "The spilled log has a full-output row");
    const ready = runtime.nextOutput();

    const result = mouse(card, "click", row, column);

    assert.equal(result?.handled, true);
    assert.ok(runtime.outputPanel(), "The row opens a full-output browser");
    const panel = await ready;
    assert.match(output(panel), /run · full output/);
    assert.match(output(panel), /log first line/);
    assert.doesNotMatch(output(panel), /tail 1\b/);
    panel.handleInput?.("\x1b[F");
    assert.match(output(panel), /log last line/);
});

test("an unreadable spilled log reports the failure and closes the full-output browser", async (t) => {
    const fullOutputPath = join(tmpdir(), "lune-activity-log-missing", "absent.log");
    const { runtime, card } = expandedActivity(
        t,
        [{ name: "run", output: numbered("out", 2), fullOutputPath }],
        6,
    );
    const { row, column } = hintAt(card, /open full output/);
    assert.ok(row >= 0, "The spilled log has a full-output row");

    mouse(card, "click", row, column);
    for (let attempt = 0; attempt < 200 && runtime.notices.length === 0; attempt++)
        await new Promise((resolve) => setTimeout(resolve, 5));

    assert.equal(runtime.notices.length, 1);
    assert.match(runtime.notices[0]!, /^Full output: .*ENOENT/);
    assert.equal(runtime.outputPanel(), undefined);
});

test("a keyless card with a spilled log shows no full-output row", async (t) => {
    const runtime = fixture(t);
    const fullOutputPath = await spilledLog(t, "spilled log");
    const published = luneThemeRenderer()!;

    const card = published.renderActivity(
        {
            title: "Agents",
            entries: [{ name: "run", status: "done", output: numbered("out", 2), fullOutputPath }],
        },
        { expanded: true },
        runtime.theme,
    );

    assert.doesNotMatch(output(card), /open full output/);
});

test("a click-opened tool card is expanded again after Pi rebuilds the transcript", (t) => {
    const runtime = fixture(t);
    clickDisclosure(runtime.add("ls"));

    runtime.rebuildChat();
    const rebuilt = runtime.add("ls");

    assert.match(output(rebuilt), INPUT_LABEL);
    assert.doesNotMatch(output(rebuilt), /\[\+\] more/);
});

test("a click-opened group re-forms expanded after a rebuild, whether it has two or three calls", (t) => {
    for (const extra of [1, 2]) {
        const runtime = fixture(t);
        const first = runtime.add("read");
        for (let index = 0; index < extra; index++)
            runtime.add("bash", { command: `echo ${index}` }, undefined, false);
        clickDisclosure(runtime.target(first));
        assert.match(output(runtime.target(first)), INPUT_LABEL);

        runtime.rebuildChat();
        const rebuiltFirst = runtime.add("read");
        for (let index = 0; index < extra; index++)
            runtime.add("bash", { command: `echo ${index}` }, undefined, false);

        const group = runtime.target(rebuiltFirst);
        assert.notEqual(group, rebuiltFirst, `${extra + 1} calls form a group`);
        assert.match(output(group), INPUT_LABEL);
        assert.doesNotMatch(output(group), /\[\+\] more/);
        runtime.mounted.dispose();
    }
});

test("a tool card that was not click-opened stays collapsed after a rebuild", (t) => {
    const runtime = fixture(t);
    runtime.add("ls");

    runtime.rebuildChat();
    const rebuilt = runtime.add("ls");

    assert.match(output(rebuilt), /\[\+\] more/);
    assert.doesNotMatch(output(rebuilt), INPUT_LABEL);
});

test("a tool card the user collapsed again stays collapsed after a rebuild", (t) => {
    const runtime = fixture(t);
    const card = runtime.add("ls");
    clickDisclosure(card);
    assert.match(output(card), INPUT_LABEL);
    clickDisclosure(card);
    assert.doesNotMatch(output(card), INPUT_LABEL);

    runtime.rebuildChat();
    const rebuilt = runtime.add("ls");

    assert.match(output(rebuilt), /\[\+\] more/);
    assert.doesNotMatch(output(rebuilt), INPUT_LABEL);
});

test("opening another card after a rebuild collapses the reopened card", (t) => {
    const runtime = fixture(t);
    clickDisclosure(runtime.add("ls"));
    runtime.rebuildChat();
    const reopened = runtime.add("ls");
    assert.match(output(reopened), INPUT_LABEL);

    const other = runtime.add("read");
    clickDisclosure(runtime.target(other));

    assert.match(output(reopened), /\[\+\] more/);
    assert.doesNotMatch(output(reopened), INPUT_LABEL);
    assert.match(output(other), INPUT_LABEL);
});

test("a collapsed tool group keeps its cached lines when another target is hovered, an expanded group does not", (t) => {
    const runtime = fixture(t);
    const addGroup = () => {
        const first = runtime.add("read");
        runtime.add("read", { path: "other.ts" }, undefined, false);
        return runtime.target(first);
    };
    const collapsed = addGroup();
    const expanded = addGroup();
    const hovered = addGroup();
    assert.notEqual(collapsed, expanded);
    const open = hintAt(expanded, /\[\+\] more/);
    mouse(expanded, "click", open.row, open.column);
    assert.match(output(expanded), INPUT_LABEL);
    const collapsedBefore = collapsed.render(120);
    const expandedBefore = expanded.render(120);
    assert.equal(collapsed.render(120), collapsedBefore, "Baseline render is cached");

    const hint = hintAt(hovered, /\[\+\] more/);
    const over = mouse(hovered, "move", hint.row, hint.column);
    const collapsedOver = collapsed.render(120);
    const expandedOver = expanded.render(120);
    const off = mouse(hovered, "move", 1, 1);
    const collapsedOff = collapsed.render(120);
    const expandedOff = expanded.render(120);

    assert.equal(over?.render, true);
    assert.equal(off?.render, true);
    assert.equal(collapsedOver, collapsedBefore);
    assert.equal(collapsedOff, collapsedBefore);
    assert.notEqual(expandedOver, expandedBefore);
    assert.notEqual(expandedOff, expandedOver);
});

test("a collapsed group still re-renders when its own hint is hovered", (t) => {
    const runtime = fixture(t);
    runtime.add("read");
    runtime.add("read", { path: "other.ts" }, undefined, false);
    const group = runtime.target(runtime.chat.children.at(-1)!);
    const before = group.render(120);
    const hint = hintAt(group, /\[\+\] more/);

    mouse(group, "move", hint.row, hint.column);
    const actual = group.render(120);

    assert.notEqual(actual, before);
    assert.notDeepEqual(actual, before);
});

function writeDetails(previousContent: string, fileExistedBeforeWrite: boolean) {
    return { luneThemeWrite: { previousContent, fileExistedBeforeWrite } };
}

test("write diff stats refresh when a reused details object or its arguments change", (t) => {
    const { theme } = fixture(t);
    const summary = (content: string, details: object) =>
        stripVTControlCharacters(richDiffSummary(theme, "write", { content }, details));
    const details = writeDetails("a\nb\nc\n", true);

    const first = summary("a\nb\nc\nd\n", details);
    const repeated = summary("a\nb\nc\nd\n", details);
    const otherContent = summary("a\nc\n", details);
    details.luneThemeWrite.previousContent = "a\nb\n";
    const otherPrevious = summary("a\nc\n", details);
    // A file that did not exist has no previous content.
    Reflect.deleteProperty(details.luneThemeWrite, "previousContent");
    details.luneThemeWrite.fileExistedBeforeWrite = false;
    const created = summary("a\nc\n", details);

    assert.equal(first, "+1 -0");
    assert.equal(repeated, first);
    assert.equal(otherContent, "+0 -1");
    assert.equal(otherPrevious, "+1 -1");
    assert.equal(created, "new file · +2 -0");
});

test("write diff stats in a group row follow in-place changes to the reused details", (t) => {
    const runtime = fixture(t);
    const details = writeDetails("a\nb\n", true);
    const args = { path: "w.ts", content: "a\nb\nc\n" };
    const card = runtime.add("write", args, { content: [{ type: "text", text: "ok" }], details });
    runtime.add("read", { path: "other.ts" }, undefined, false);
    const group = runtime.target(card);
    assert.match(output(group), /\+1 -0/);

    // Streaming publishes a fresh result wrapper around the same mutated details object.
    details.luneThemeWrite.previousContent = "a\nb\nc\nd\n";
    card.updateResult({ content: [{ type: "text", text: "ok" }], details, isError: false }, false);
    const rows = output(group);

    assert.match(rows, /\+0 -1/);
});

test("tool rows color all staged tool names with the palette stage color and unknown tools with toolTitle", () => {
    const row = (theme: Theme, name: string) =>
        renderToolLine(theme, 120, { name, summary: "", status: "done" });
    const builtin = getThemeByName("dark")!;
    for (const palette of Object.keys(palettes) as (keyof typeof palettes)[]) {
        const theme = createPalette(palette, builtin);
        const { vars } = palettes[palette].definition;
        const stages = {
            read: vars.read,
            grep: vars.search,
            edit: vars.edit,
            bash: vars.run,
            subagent_start: vars.agent,
        } as const;
        for (const [name, hex] of Object.entries(stages)) {
            const expected = theme.style(name, { fg: parseColor(hex!) });
            assert.ok(row(theme, name).includes(expected), `${palette} ${name}`);
        }
        assert.ok(
            row(theme, "mcp__server__tool").includes(theme.fg("toolTitle", "mcp__server__tool")),
            `${palette} mcp__server__tool`,
        );
    }
    // Without palette stage vars, external themes fall back to semantic and syntax tokens.
    const read = builtin.style("read", { fg: builtin.colors.syntaxFunction });
    const grep = builtin.style("grep", { fg: builtin.colors.syntaxString });
    const edit = builtin.style("fs.edit", { fg: builtin.colors.syntaxKeyword });
    const bash = builtin.style("bash", { fg: builtin.colors.bashMode });
    const agent = builtin.style("subagent_start", { fg: builtin.colors.syntaxType });
    assert.ok(row(builtin, "read").includes(read), "builtin read");
    assert.ok(row(builtin, "grep").includes(grep), "builtin grep");
    assert.ok(row(builtin, "fs.edit").includes(edit), "builtin fs.edit");
    assert.ok(row(builtin, "bash").includes(bash), "builtin bash");
    assert.ok(row(builtin, "subagent_start").includes(agent), "builtin subagent_start");
    assert.ok(
        row(builtin, "mcp__server__tool").includes(builtin.fg("toolTitle", "mcp__server__tool")),
    );
});

test("the running status mark and the running count use the muted color", () => {
    const theme = getThemeByName("dark")!;
    const line = renderToolLine(theme, 120, { name: "bash", summary: "", status: "running" });
    assert.ok(new RegExp(`${RUNNING_MARK}`).test(stripVTControlCharacters(line)));
    const mark = [...stripVTControlCharacters(line)][0]!;
    assert.ok(line.includes(theme.fg("muted", mark)), "running mark is muted");
    const counts = attentionCounts(theme, ["running", "running", "done"]);
    assert.ok(counts.includes(theme.fg("muted", "2 running")));
});

test("renderToolLine marks failed, waiting, and cancelled calls via statusMark only, and attentionCounts omits bracket prefixes", () => {
    const theme = getThemeByName("dark")!;
    const failed = renderToolLine(theme, 120, {
        name: "bash",
        summary: "npm test",
        status: "failed",
        durationMs: 42,
    });
    const waiting = renderToolLine(theme, 120, {
        name: "ask_user_questions",
        summary: "confirm",
        status: "waiting",
    });
    const cancelled = renderToolLine(theme, 120, {
        name: "read",
        summary: "file.ts",
        status: "cancelled",
    });

    assert.equal(stripVTControlCharacters(failed), "● bash  npm test · 42ms");
    assert.ok(failed.startsWith(theme.fg("error", "●")));
    assert.equal(stripVTControlCharacters(waiting), "? ask_user_questions  confirm");
    assert.ok(waiting.startsWith(theme.fg("warning", "?")));
    assert.equal(stripVTControlCharacters(cancelled), "○ read  file.ts");
    assert.ok(cancelled.startsWith(theme.fg("dim", "○")));

    const counts = attentionCounts(theme, ["running", "waiting", "failed", "failed", "cancelled"]);
    assert.deepEqual(counts, [
        theme.fg("muted", "1 running"),
        theme.fg("warning", "1 waiting"),
        theme.fg("error", "2 failed"),
        "1 cancelled",
    ]);
});

test("grouped staged tools color the group header with their stage color while mixed groups use toolTitle", (t) => {
    const runtime = fixture(t);
    enableBoldStyling(t, runtime.theme);
    const bashA = runtime.add("bash", { command: "echo a" });
    runtime.add("bash", { command: "echo b" }, undefined, false);
    const bashGroup = runtime.target(bashA);
    assert.ok(
        bashGroup
            .render(120)[0]!
            .includes(runtime.theme.bold(stageText(runtime.theme, "run", "bash"))),
        "homogeneous bash group header uses run stage color",
    );

    const readA = runtime.add("read", { path: "a.ts" });
    runtime.add("grep", { pattern: "foo" }, undefined, false);
    const mixedGroup = runtime.target(readA);
    assert.ok(
        mixedGroup
            .render(120)[0]!
            .includes(runtime.theme.bold(runtime.theme.fg("toolTitle", "tools"))),
        "mixed tool group header uses toolTitle",
    );
});

test("different tools with a shared read stage render a bold read-colored group label", (t) => {
    const runtime = fixture(t);
    enableBoldStyling(t, runtime.theme);
    const first = runtime.add("read", { path: "alpha.ts" });
    runtime.add("subagent_status", { runId: "run-1" }, undefined, false);
    const group = runtime.target(first);
    const expected = runtime.theme.bold(stageText(runtime.theme, "read", "tools"));

    const collapsed = group.render(120)[0]!;
    assert.ok(collapsed.includes(expected), "collapsed group heading");
    clickDisclosure(group);
    const expanded = group.render(120)[0]!;
    assert.match(stripVTControlCharacters(expanded), /\[-\] less/);
    assert.ok(expanded.includes(expected), "expanded group heading");
});

test("a standalone tool name is bold while the same name in a group is regular weight", (t) => {
    const runtime = fixture(t, "on");
    enableBoldStyling(t, runtime.theme);
    const card = runtime.add("read", { path: "alpha.ts" });
    assert.equal(runtime.target(card), card);
    const regularName = stageText(runtime.theme, "read", "read");
    const boldName = runtime.theme.bold(regularName);
    assert.notEqual(boldName, regularName);
    const standalone = card.render(120).find((row) => row.includes(regularName));
    assert.ok(standalone?.includes(boldName), "standalone tool heading");

    runtime.add("grep", { pattern: "beta" }, undefined, false);
    const group = runtime.target(card);
    assert.notEqual(group, card);
    const collapsedChild = group
        .render(120)
        .slice(1)
        .find((row) => row.includes(regularName));
    assert.ok(collapsedChild, "collapsed child keeps its read color");
    assert.ok(!collapsedChild.includes(boldName), "collapsed child is regular weight");

    clickDisclosure(group);
    const expanded = group.render(120);
    assert.match(stripVTControlCharacters(expanded[0]!), /\[-\] less/);
    const expandedChild = expanded.slice(1).find((row) => row.includes(regularName));
    assert.ok(expandedChild, "expanded child keeps its read color");
    assert.ok(!expandedChild.includes(boldName), "expanded child is regular weight");
});

test("expanded ToolGroup uses one continuous outer frame, body colors for args/output, and accurate child hit testing", async (t) => {
    const runtime = fixture(t);
    setConfig({ ...config, expandedOutputMaxLines: 2 });
    const longOutput = Array.from({ length: 10 }, (_, index) => `group-out-${index}`).join("\n");
    const first = runtime.add(
        "read",
        { path: "alpha.ts" },
        { content: [{ type: "text", text: longOutput }], details: undefined },
    );
    runtime.add(
        "bash",
        { command: "echo beta" },
        { content: [{ type: "text", text: "beta-ok" }], details: undefined },
        false,
    );
    const group = runtime.target(first);
    clickDisclosure(group);

    const colored = group.render(100);
    const plainRows = colored.map(stripVTControlCharacters);
    assert.ok(
        plainRows.every(
            (row, index) =>
                row.startsWith(index === 0 ? " ╭ │ " : " │ │ ") && !row.slice(5).includes("│ "),
        ),
        "Expanded group wraps header and children in one outer frame inside the Lunar Spine",
    );
    assert.ok(
        plainRows.some((row) => /^ │ │ ├ ● read/.test(row)),
        "First child anchor keeps branch and alignment inside the outer frame",
    );
    assert.ok(
        plainRows.some((row) => /^ │ │ {3}INPUT /.test(row)),
        "Child sections align at CHILD_INDENT = 7 inside the spine and outer frame",
    );
    // Expanded argument values and non-error output use text color, while arg keys use muted.
    const argRow = colored.find((row) => stripVTControlCharacters(row).includes("path  alpha.ts"))!;
    assert.ok(argRow.includes(runtime.theme.fg("muted", "path")), "expanded arg key uses muted");
    assert.ok(
        argRow.includes(runtime.theme.fg("text", "alpha.ts")),
        "expanded arg value uses text",
    );
    const outRow = colored.find((row) => stripVTControlCharacters(row).includes("group-out-0"))!;
    assert.ok(
        outRow.includes(runtime.theme.fg("text", "group-out-0")),
        "expanded output uses text",
    );

    // Clicking the child's hidden-output disclosure opens the full output browser via CHILD_INDENT hit-testing.
    const hiddenRow = plainRows.findIndex((row) =>
        row.includes("[+] more output · open full output"),
    );
    assert.ok(hiddenRow >= 0);
    const ready = runtime.nextOutput();
    click(group, hiddenRow, plainRows[hiddenRow]!.indexOf("[+] more"));
    const panel = await ready;
    assert.match(output(panel), /group-out-0/);
    panel.handleInput?.("\x1b");
    assert.equal(runtime.outputPanel(), undefined);
    // Clicking away from the disclosure on a child row collapses the group.
    click(group, hiddenRow - 1, 8);
    assert.match(output(group), /\[\+\] more$/m);
});

test("active thinking follows the current theme accent while streaming and when settled", (t) => {
    t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 0 });
    const runtime = fixture(t);
    const message = {
        role: "assistant",
        content: [{ type: "thinking", thinking: "pondering" }],
        timestamp: 9999,
    } as AssistantMessage;
    const assistant = new AssistantMessageComponent(message, false, getMarkdownTheme());
    runtime.chat.addChild(assistant);
    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });

    const heading = () =>
        assistant.render(120).find((line) => /Thinking\b/.test(stripVTControlCharacters(line)))!;
    const firstHeading = heading();
    assert.match(stripVTControlCharacters(firstHeading), /^ ◐ [·✢✳✶✻✽] Thinking/);
    // The initial frame puts the first letter of the title at the peak of the color sweep.
    const inheritedAccent = ` ${runtime.theme.getFgAnsi("accent")}T`;
    assert.ok(
        firstHeading.includes(inheritedAccent),
        "The streaming title uses the Pi theme accent",
    );

    const palette = createPalette("pi-core-aurora", runtime.theme);
    const ui = runtime.context.ui as { theme: Theme };
    ui.theme = palette;
    const switchedHeading = heading();
    const paletteAccent = ` ${palette.getFgAnsi("accent")}T`;
    assert.ok(
        switchedHeading.includes(paletteAccent),
        "The same frame uses the new palette accent",
    );

    t.mock.timers.tick(120);
    assert.notEqual(heading(), switchedHeading, "The shimmer and rotating star update the heading");

    t.mock.timers.tick(300);
    runtime.emit("message_end", { message });
    const settled = heading();
    assert.match(stripVTControlCharacters(settled), /^ ◐ ✻ Thinking · 0\.4s +\[\+\] more$/);
    const expectedHeading = `${palette.fg("dim", "✻")} ${palette.fg("accent", "Thinking")}`;
    assert.ok(settled.includes(expectedHeading));
});

/** The foreground color codes that a terminal applies to the characters of a part of a row. */
function foregrounds(row: string, part: RegExp) {
    const colors: string[] = [];
    let current = "default";
    let text = "";
    for (const [token, parameters] of row.matchAll(/\x1b\[([\d;]*)m|[^\x1b]/gu)) {
        if (parameters === undefined) {
            text += token;
            colors.push(current);
        } else if (parameters.startsWith("38;")) current = parameters;
        else if (parameters === "" || parameters === "0" || parameters === "39")
            current = "default";
    }
    const match = part.exec(text);
    assert.ok(match, `${part} is in the row`);
    return new Set(colors.slice(match.index, match.index + match[0].length));
}

test("split diffs use borderMuted hairlines, uppercase OLD/NEW headers, and hoverText disclosure", (t) => {
    const runtime = fixture(t);
    setConfig({ ...config, diffViewMode: "split", expandedPreviewMaxLines: 8 });
    const before = Array.from({ length: 40 }, (_, index) => `const line_${index} = "old";`).join(
        "\n",
    );
    const after = Array.from({ length: 40 }, (_, index) => `const line_${index} = "new";`).join(
        "\n",
    );
    const diffText = [
        ...before.split("\n").map((line, index) => `-${index + 1} ${line}`),
        ...after.split("\n").map((line, index) => `+${index + 1} ${line}`),
    ].join("\n");
    const card = runtime.add(
        "edit",
        { path: "sample.ts" },
        { content: [{ type: "text", text: "updated" }], details: { diff: diffText } },
    );
    clickDisclosure(card);
    const rendered = card.render(120);
    const plainRows = rendered.map(stripVTControlCharacters);
    assert.ok(plainRows.some((row) => row.includes("OLD") && row.includes("NEW")));
    const hairline = /[─┬]*─┬─[─┬]*/;
    const topRow = rendered[plainRows.findIndex((row) => hairline.test(row))]!;
    assert.deepEqual(
        foregrounds(topRow, hairline),
        foregrounds(runtime.theme.fg("borderMuted", "─"), /─/),
        "split top hairline uses borderMuted",
    );
    const diffHintRow = plainRows.findIndex((row) =>
        row.includes("[+] more diff · open full diff"),
    );
    assert.ok(diffHintRow >= 0);
    const col = plainRows[diffHintRow]!.indexOf("[+] more diff · open full diff");
    card.handleMouse?.({
        type: "move",
        x: col + 2,
        y: diffHintRow,
        screenX: col + 2,
        screenY: diffHintRow,
        width: 120,
        height: rendered.length,
    } as TuiMouseEvent);
    const hoveredRow = card.render(120)[diffHintRow]!;
    const hoverStart = hoverText(runtime.theme, "[+] more diff · open full diff").split(
        "\x1b[49m",
    )[0]!;
    assert.ok(
        hoveredRow.includes(hoverStart),
        "hovered diff disclosure uses hoverText on surfaceActive",
    );
});

for (const { name, opened, diffWordWrap } of [
    { name: "an opened", opened: true, diffWordWrap: true },
    { name: "a collapsed", opened: false, diffWordWrap: true },
    { name: "an opened unwrapped", opened: true, diffWordWrap: false },
    { name: "a collapsed unwrapped", opened: false, diffWordWrap: false },
]) {
    test(`${name} side-by-side card shows the new line beside every old line of a long replacement`, (t) => {
        const runtime = fixture(t);
        setConfig({
            ...config,
            diffWordWrap,
            editDiffCollapsedLines: DEFAULT_CONFIG.editDiffCollapsedLines,
        });
        // Far longer than either preview.
        const numbers = Array.from({ length: 100 }, (_, index) => index + 101);
        const diff = [
            ...numbers.map((number) => `-${number} old_${number}`),
            ...numbers.map((number) => `+${number} new_${number}`),
        ].join("\n");
        const card = runtime.add(
            "edit",
            { path: "notes.txt" },
            { content: [{ type: "text", text: "updated" }], details: { diff } },
        );
        if (opened) clickDisclosure(card);
        const rows = lines(card, 160);

        const shown = rows.flatMap((row) => /old_(\d+)/.exec(row)?.[1] ?? []);
        const beside = rows.flatMap((row) => /old_(\d+)\b.*\bnew_\1\b/.exec(row)?.[1] ?? []);
        assert.ok(shown.length > 10, "The preview shows replaced lines");
        assert.deepEqual(beside, shown);
    });
}

test("an edit result with a diff in another format than Pi's still shows the text of its lines", (t) => {
    const runtime = fixture(t);
    setConfig({ ...config, editDiffCollapsedLines: DEFAULT_CONFIG.editDiffCollapsedLines });
    const diffLines = ["@@ -1 +1 @@", "-const limit = 1;", "+const limit = 2;"];
    const card = runtime.add(
        "edit",
        { path: "file.ts" },
        {
            content: [{ type: "text", text: "updated" }],
            details: { diff: diffLines.join("\n") },
        },
    );
    for (const width of [80, 160]) {
        const rendered = lines(card, width).join("\n");
        for (const line of diffLines) assert.ok(rendered.includes(line), `${width}: ${line}`);
    }
});

for (const mode of ["on", "narrative"] as const) {
    test(`an edit card in ${mode} display claims no line counts for a diff in another format than Pi's`, (t) => {
        const runtime = fixture(t, mode);
        const diff = "@@ -1 +1 @@\n-const limit = 1;\n+const limit = 2;";
        const card = runtime.add(
            "edit",
            { path: "file.ts" },
            { content: [{ type: "text", text: "updated" }], details: { diff } },
        );
        const counts = /\+\d+ -\d+|\b(added|removed) \d+ lines?\b/i;

        const collapsed = output(card);
        clickDisclosure(card);
        const opened = output(card);

        assert.ok(opened.includes("+const limit = 2;"), "The card opened to its diff");
        assert.doesNotMatch(collapsed, counts);
        assert.doesNotMatch(opened, counts);
    });
}

/** One character of a mark at an explicit rise from the accent to full moonlight. */
const raisedChar = (theme: Theme, char: string, rise: number) =>
    theme.style(char, {
        fg: mixColors(theme.colors.accent, moonlightColor(theme), rise, "srgb"),
        bold: true,
    });
/** The wide `YOU ❯` mark rises by character, with an unstyled space between its words. */
const wideMark = (theme: Theme) =>
    [
        raisedChar(theme, "Y", 0),
        raisedChar(theme, "O", 1 / 3),
        raisedChar(theme, "U", 2 / 3),
        " ",
        raisedChar(theme, "❯", 1),
    ].join("");
/** The compact `❯` mark sits at full moonlight. */
const compactMark = (theme: Theme) => raisedChar(theme, "❯", 1);

test("UserMessageComponent renders its turn's ╭─ YOU ❯ head, narrow fallback, OSC 133 prompt zones, live palette switch, and clean dispose", (t) => {
    const runtime = fixture(t);
    const paletteTheme = createPalette("pi-core-dark", runtime.theme);
    const ui = runtime.context.ui as { theme: Theme };
    ui.theme = paletteTheme;
    setThemeInstance(paletteTheme);
    const userMessage = new UserMessageComponent("first line\nsecond line", getMarkdownTheme());
    runtime.chat.addChild(userMessage);

    const wideRaw = userMessage.render(48);
    const widePlain = wideRaw.map(stripVTControlCharacters);
    assert.equal(wideRaw.length, 2, "one row per line, with no blank padding rows");
    for (const line of widePlain) assert.equal(visibleWidth(line), 48);
    assert.ok(wideRaw[0]!.startsWith("\x1b]133;A\x07"), "preserves OSC 133 zone start");
    assert.ok(
        wideRaw.at(-1)!.startsWith("\x1b]133;B\x07\x1b]133;C\x07"),
        "preserves OSC 133 zone end",
    );
    assert.match(widePlain[0]!, /^ ╭─ YOU ❯ first line +$/);
    assert.match(widePlain[1]!, /^ │ {8}second line +$/);
    const expectedWide = wideMark(paletteTheme);
    assert.ok(wideRaw[0]!.includes(expectedWide), wideRaw[0]);
    assert.ok(
        !wideRaw[0]!.includes(paletteTheme.bold(paletteTheme.fg("accent", "YOU ❯"))),
        "the wide mark is not a solid accent",
    );
    assert.ok(wideRaw[0]!.includes(paletteTheme.fg("accent", "╭─")));
    assert.ok(wideRaw[0]!.includes(inkText(paletteTheme, "first line")));
    assert.ok(wideRaw[1]!.includes(fadedRail(paletteTheme, 1 / 3)));
    for (const row of wideRaw) assert.doesNotMatch(row, /\x1b\[48;/, "no painted background");

    // Narrow (< 24 columns) shrinks the mark to `❯`.
    const narrowRaw = userMessage.render(20);
    const narrowPlain = narrowRaw.map(stripVTControlCharacters);
    assert.match(narrowPlain[0]!, /^ ╭─ ❯ first line +$/);
    assert.match(narrowPlain[1]!, /^ │ {4}second line +$/);
    const expectedCompact = compactMark(paletteTheme);
    assert.ok(narrowRaw[0]!.includes(expectedCompact), narrowRaw[0]);
    assert.ok(
        !narrowRaw[0]!.includes(paletteTheme.bold(paletteTheme.fg("accent", "❯"))),
        "the compact mark is not accent-colored",
    );

    // Switching palettes repaints the mark and the text live.
    const lightPalette = createPalette("pi-core-light", runtime.theme);
    ui.theme = lightPalette;
    setThemeInstance(lightPalette);
    const switched = userMessage.render(48);
    assert.ok(switched[0]!.includes(wideMark(lightPalette)), switched[0]);
    assert.ok(
        !switched[0]!.includes(lightPalette.bold(lightPalette.fg("accent", "YOU ❯"))),
        "the switched mark is not a solid accent",
    );
    assert.ok(switched[0]!.includes(inkText(lightPalette, "first line")));

    // Disposing restores Pi's native UserMessageComponent rendering without the YOU ❯ head.
    assert.ok("setExpanded" in UserMessageComponent.prototype);
    runtime.mounted.dispose();
    assert.ok(!("setExpanded" in UserMessageComponent.prototype));
    const afterDispose = userMessage.render(48).map(stripVTControlCharacters).join("\n");
    assert.doesNotMatch(afterDispose, /YOU ❯/);
    assert.match(afterDispose, /first line/);
});

test("a user message's mark rises by character from accent to moonlight and its compact form is full moonlight", (t) => {
    const runtime = fixture(t);
    const theme = createPalette("pi-core-dark", runtime.theme);
    const ui = runtime.context.ui as { theme: Theme };
    ui.theme = theme;
    setThemeInstance(theme);
    const message = new UserMessageComponent("first line", getMarkdownTheme());
    runtime.chat.addChild(message);

    const wide = message.render(48)[0]!;
    for (const [char, rise] of [
        ["Y", 0],
        ["O", 1 / 3],
        ["U", 2 / 3],
        ["❯", 1],
    ] as const) {
        const painted = raisedChar(theme, char, rise);
        assert.ok(painted.includes("\x1b[1m"), `${char} is bold: ${JSON.stringify(painted)}`);
        assert.ok(wide.includes(painted), `${char} rises to ${rise}: ${JSON.stringify(wide)}`);
    }
    const between = `${raisedChar(theme, "U", 2 / 3)} ${raisedChar(theme, "❯", 1)}`;
    assert.ok(
        wide.includes(between),
        `words are separated by an unstyled space: ${JSON.stringify(wide)}`,
    );
    assert.ok(wide.includes(wideMark(theme)), JSON.stringify(wide));

    const narrow = message.render(20)[0]!;
    const compact = compactMark(theme);
    assert.equal(
        compact,
        theme.style("❯", { fg: moonlightColor(theme), bold: true }),
        "the compact mark is bold moonlight",
    );
    assert.ok(narrow.includes(compact), JSON.stringify(narrow));
    assert.ok(
        !narrow.includes(raisedChar(theme, "❯", 0)),
        "the compact mark is not accent-colored",
    );
});

// Local time, so the labels do not depend on the time zone.
const SENT_NOW = new Date(2026, 11, 22, 14, 32);
const YESTERDAY = new Date(2026, 11, 21, 14, 32);
const sendClock = (t: TestContext) =>
    t.mock.timers.enable({ apis: ["Date"], now: SENT_NOW.getTime() });
/** A message as Pi replays it from a session, with the time it was sent. */
const replayed = (text: string, sent: Date) =>
    new UserMessageComponent(
        text,
        getMarkdownTheme(),
        1,
        [],
        undefined,
        sent.toISOString() as ConstructorParameters<typeof UserMessageComponent>[5],
    );

test("a live user message shows the time it was built, flush right from width 64", (t) => {
    sendClock(t);
    const runtime = fixture(t);
    const message = new UserMessageComponent("hello", getMarkdownTheme());
    runtime.chat.addChild(message);
    t.mock.timers.setTime(SENT_NOW.getTime() + 5 * 60_000);

    const [wide] = lines(message, 64);
    assert.match(wide!, /^ ╭─ YOU ❯ hello +14:32 $/);
    assert.equal(visibleWidth(wide!), 64);
    assert.ok(message.render(64)[0]!.includes(runtime.theme.fg("dim", "14:32")));
    assert.match(lines(message, 63)[0]!, /^ ╭─ YOU ❯ hello +$/);
});

test("a cached message gains its date when the session crosses local midnight", (t) => {
    sendClock(t);
    const runtime = fixture(t);
    const message = new UserMessageComponent("overnight", getMarkdownTheme());
    runtime.chat.addChild(message);
    const day = SENT_NOW.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    assert.ok(!lines(message, 80)[0]!.includes(day));
    t.mock.timers.setTime(new Date(2026, 11, 23).getTime());
    assert.ok(lines(message, 80)[0]!.endsWith(`  ${day} 14:32 `));
});

test("a replayed user message from an older day shows its date before its time", (t) => {
    sendClock(t);
    const runtime = fixture(t);
    const message = replayed("hello", YESTERDAY);
    runtime.chat.addChild(message);
    const day = YESTERDAY.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    assert.ok(lines(message, 80)[0]!.endsWith(`  ${day} 14:32 `), lines(message, 80)[0]);
});

test("a message on screen before the theme shows a time only if Pi told it", (t) => {
    sendClock(t);
    initTheme("dark");
    const untimed = new UserMessageComponent("untimed", getMarkdownTheme());
    const timed = replayed("timed", new Date(2026, 11, 22, 9, 5));
    const runtime = fixture(t);
    runtime.chat.addChild(untimed);
    runtime.chat.addChild(timed);
    runtime.emit("session_tree", {});
    assert.match(lines(untimed, 80)[0]!, /^ ╭─ YOU ❯ untimed +$/);
    assert.match(lines(timed, 80)[0]!, /^ ╭─ YOU ❯ timed +09:05 $/);
});

const numberedMessage = (count: number) =>
    new UserMessageComponent(
        Array.from({ length: count }, (_, index) => `item ${index + 1}.`).join("\n"),
        getMarkdownTheme(),
    );
const itemRows = (message: Component) =>
    lines(message, 60).filter((row) => /item \d+\./.test(row)).length;

test("a user message of twelve rows shows whole and a longer one folds to eight", (t) => {
    const runtime = fixture(t);
    const short = numberedMessage(12);
    const long = numberedMessage(13);
    runtime.chat.addChild(short);
    runtime.chat.addChild(long);

    assert.equal(itemRows(short), 12);
    assert.doesNotMatch(lines(short, 60).join("\n"), /\[\+\] more/);
    assert.equal(itemRows(long), 8);
    const folded = lines(long, 60);
    assert.equal(folded.length, 9);
    assert.match(folded.at(-1)!, /^ ┊ +\+5 lines +\[\+\] more *$/);
});

test("Pi's host expansion opens a folded user message and folds it again", (t) => {
    const runtime = fixture(t);
    const message = numberedMessage(13);
    runtime.chat.addChild(message);

    hostExpand(runtime, true);
    assert.equal(itemRows(message), 13);
    assert.match(lines(message, 60).at(-1)!, /^ │ +\[-\] less *$/);
    hostExpand(runtime, false);
    assert.equal(itemRows(message), 8);
});

test("only a click on the hint toggles a folded user message", (t) => {
    const runtime = fixture(t);
    const message = numberedMessage(13);
    runtime.chat.addChild(message);
    const clickHint = (label: string) => {
        const rows = lines(message, 60);
        const row = rows.findIndex((line) => line.includes(label));
        return click(message, row, rows[row]!.indexOf(label), 60);
    };

    assert.equal(click(message, 1, 12, 60)?.handled ?? false, false);
    assert.equal(itemRows(message), 8);
    assert.equal(clickHint(SHOW_MORE)?.handled, true);
    assert.equal(itemRows(message), 13);
    assert.equal(clickHint(SHOW_LESS)?.handled, true);
    assert.equal(itemRows(message), 8);
    setConfig({ ...config, fullscreenMouse: false });
    assert.equal(clickHint(SHOW_MORE)?.handled ?? false, false);
    assert.equal(itemRows(message), 8);
});

test("Lunar Spine connects thinking, tools, and prose across turns and resets on user or summary boundaries", (t) => {
    const runtime = fixture(t, "on");

    // 1. Standalone pure-prose turn opens with ` ◐ ` and indents continuation lines.
    const pureProse = new AssistantMessageComponent(
        {
            role: "assistant",
            content: [{ type: "text", text: "solo line one\nsolo line two" }],
            timestamp: 1001,
        } as AssistantMessage,
        false,
        getMarkdownTheme(),
        undefined,
        1,
    );
    runtime.chat.addChild(pureProse);
    const pureLines = pureProse.render(80);
    const purePlain = pureLines.map(stripVTControlCharacters);
    assert.equal(purePlain[0], "");
    assert.match(purePlain[1]!, /^ ◐ solo line one/);
    assert.match(purePlain[2]!, /^ {3}solo line two/);
    assert.ok(pureLines[1]!.includes(runtime.theme.fg("accent", "◐")));

    // 2. Multi-step turn: User -> Thinking -> Tool -> Final prose.
    runtime.chat.addChild(new UserMessageComponent("next turn", getMarkdownTheme()));
    const openingThinking = new AssistantMessageComponent(
        {
            role: "assistant",
            content: [
                { type: "thinking", thinking: "pondering turn" },
                { type: "text", text: "checking files" },
                { type: "toolCall", id: "tc-1", name: "read", arguments: { path: "a.ts" } },
            ],
            timestamp: 1002,
        } as unknown as AssistantMessage,
        false,
        getMarkdownTheme(),
        undefined,
        1,
    );
    runtime.chat.addChild(openingThinking);
    const toolCard = runtime.add("read", { path: "a.ts" });
    const finalProse = new AssistantMessageComponent(
        {
            role: "assistant",
            content: [{ type: "text", text: "final answer" }],
            timestamp: 1003,
        } as AssistantMessage,
        false,
        getMarkdownTheme(),
        undefined,
        1,
    );
    runtime.chat.addChild(finalProse);

    const thinkingOut = openingThinking.render(80);
    const thinkingPlain = thinkingOut.map(stripVTControlCharacters);
    assert.match(thinkingPlain[1]!, /^ ◐ ✻ Thinking/);
    assert.match(thinkingPlain[2]!, /^ │ pondering turn/);
    assert.match(thinkingPlain[3]!, /^ │ $/);
    assert.match(thinkingPlain[4]!, /^ │ checking files/);
    assert.ok(thinkingOut[1]!.includes(spineMoon(runtime.theme).trim()));
    assert.ok(thinkingOut[2]!.includes(spineRail(runtime.theme).trim()));

    const toolOut = toolCard.render(80);
    const toolPlain = toolOut.map(stripVTControlCharacters);
    assert.equal(toolPlain[0], " │ ");
    assert.ok(toolOut[0]!.includes(spineRail(runtime.theme)));
    assert.match(toolPlain[1]!, /^ │ ● read {2}a\.ts/);
    assert.ok(toolOut[1]!.includes(spineRail(runtime.theme).trim()));

    const finalOut = finalProse.render(80);
    const finalPlain = finalOut.map(stripVTControlCharacters);
    assert.equal(finalPlain[0], " ╰─");
    assert.ok(finalOut[0]!.includes(spineEnd(runtime.theme)));
    assert.match(finalPlain[1]!, /^ {3}final answer/);

    // 3. A Summary boundary resets the turn so the following tool opens with ` ╭ ` and `""` spacer.
    runtime.chat.addChild(
        new BranchSummaryMessageComponent(
            { role: "branchSummary", summary: "left", fromId: "a", timestamp: 1 },
            getMarkdownTheme(),
        ),
    );
    const freshTool = runtime.add("bash", { command: "echo fresh" });
    const freshOut = freshTool.render(80);
    const freshPlain = freshOut.map(stripVTControlCharacters);
    assert.equal(freshPlain[0], "");
    assert.match(freshPlain[1]!, /^ ╭ ● bash {2}echo fresh/);
    assert.ok(freshOut[1]!.includes(spineStart(runtime.theme)));

    // 4. Disposing restores ToolExecutionComponent's native render and Spacer(1) without spine prefixes.
    runtime.mounted.dispose();
    const afterDisposeFresh = freshTool.render(80).map(stripVTControlCharacters);
    const afterDisposeContinued = toolCard.render(80).map(stripVTControlCharacters);
    assert.equal(afterDisposeFresh[0], "");
    assert.equal(afterDisposeContinued[0], "");
    assert.doesNotMatch(afterDisposeFresh.join("\n"), /[╭│╰◐]/);
    assert.doesNotMatch(afterDisposeContinued.join("\n"), /[╭│╰◐]/);
});

test("collapsed cards, groups, thinking, and activities leave 1 column on the right for Pi's scrollbar", (t) => {
    const runtime = fixture(t, "on");
    const width = 80;
    const standalone = runtime.add("read", { path: "margin.ts" });
    const groupA = runtime.add("bash", { command: "echo one" });
    runtime.add("bash", { command: "echo two" }, undefined, false);
    const group = runtime.target(groupA);
    const assistant = new AssistantMessageComponent(
        {
            role: "assistant",
            content: [{ type: "thinking", thinking: "pondering margin" }],
            timestamp: 7777,
        } as AssistantMessage,
        false,
        getMarkdownTheme(),
    );
    runtime.chat.addChild(assistant);
    const published = luneThemeRenderer()!;
    const activityCard = published.renderActivity(
        {
            title: "Agents",
            entries: [{ name: "run", status: "done", output: "out 1\nout 2\nout 3\nout 4" }],
        },
        { expanded: false, key: {} },
        runtime.theme,
    );

    for (const [label, component] of [
        ["standalone tool", standalone],
        ["tool group", group],
        ["thinking card", assistant],
        ["activity card", activityCard],
    ] as const) {
        const collapsed = component.render(width);
        for (const row of collapsed) {
            assert.ok(
                visibleWidth(row) <= width - 1,
                `${label} leaves column ${width - 1} free for scrollbar (got ${visibleWidth(row)})`,
            );
        }
        const hintRow = collapsed.find((row) =>
            stripVTControlCharacters(row).includes("[+] more"),
        )!;
        assert.equal(
            visibleWidth(hintRow),
            width - 1,
            `${label} [+] more ends at column ${width - 2}, aligned with expanded [-] less`,
        );
    }

    // Expanded standalone card puts [-] less at column width - 2 inside the trailing space of framedRow.
    clickDisclosure(standalone);
    const expandedHeader = stripVTControlCharacters(
        standalone.render(width).find((row) => stripVTControlCharacters(row).includes("[-] less"))!,
    );
    assert.equal(expandedHeader.indexOf("[-] less") + "[-] less".length, width - 1);
});

test("renderToolLine right-aligns metadata when room permits and collapsed cards ignore clicks in the whitespace gap", (t) => {
    const runtime = fixture(t, "on");
    const wide = stripVTControlCharacters(
        renderToolLine(
            runtime.theme,
            60,
            { name: "read", summary: "file.ts", status: "done", detail: "4 lines", durationMs: 12 },
            " ╭ ",
            "right",
        ),
    );
    assert.equal(visibleWidth(wide), 60);
    assert.match(wide, /^ ╭ ● read {2}file\.ts {2,}4 lines · 12ms$/);

    const tight = stripVTControlCharacters(
        renderToolLine(
            runtime.theme,
            24,
            { name: "read", summary: "file.ts", status: "done", detail: "4 lines", durationMs: 12 },
            " ╭ ",
            "right",
        ),
    );
    assert.match(tight, /· 4 lines · 12ms$/);

    const card = runtime.add("read", { path: "gap.ts" });
    const collapsed = output(card);
    click(card, 1, 60);
    assert.equal(output(card), collapsed, "clicking whitespace gap does not expand");
    click(card, 1, 115);
    assert.match(output(card), INPUT_LABEL, "clicking right-aligned [+] more expands");
});

test("SpineTracker raises the stamp of a touched row's turn and of the rows below it", () => {
    initTheme("dark");
    const call = (id: string) =>
        new ToolExecutionComponent(
            "read",
            id,
            { path: `${id}.ts` },
            { showImages: false },
            undefined,
            { terminal: { rows: 40, columns: 80 }, requestRender() {} } as never,
            process.cwd(),
        );
    const alone = new Container();
    const [first, second] = [call("t1"), call("t2")];
    alone.addChild(first);
    alone.addChild(second);
    const roles = new SpineTracker();
    roles.sync(alone, () => false);
    assert.equal(roles.role(first).continued, false);
    assert.equal(roles.role(second).continued, true);

    const earlier = [new UserMessageComponent("one", getMarkdownTheme()), call("a"), call("b")];
    const later = [new Spacer(1), new UserMessageComponent("two", getMarkdownTheme()), call("c")];
    const rows: Component[] = [...earlier, ...later];
    const container = new Container();
    for (const row of rows) container.addChild(row);
    const tracker = new SpineTracker();
    tracker.sync(container, () => false);
    const stamps = () => rows.map((row) => tracker.stampOf(row));
    /** Which rows have a higher stamp than in `before`. */
    const raised = (before: readonly number[]) =>
        stamps().map((stamp, index) => stamp > before[index]!);

    let before = stamps();
    rows.forEach((row) => tracker.role(row));
    assert.deepEqual(stamps(), before, "reading changes nothing");

    tracker.touch(later.at(-1));
    assert.deepEqual(raised(before), [false, false, false, true, true, true]);

    before = stamps();
    tracker.touch(earlier.at(-1));
    assert.deepEqual(raised(before), [true, true, true, true, true, true]);

    before = stamps();
    tracker.touch();
    assert.deepEqual(raised(before), [true, true, true, true, true, true]);
});

test("unchanged Markdown keeps its rendered spine rows while content, layout and color changes repaint", () => {
    initTheme("dark");
    let theme = getThemeByName("dark")!;
    let mode: "rail" | "standalone" = "rail";
    const body = new Markdown("one line of prose", 0, 0, getMarkdownTheme());
    const prose = new SpineProse(
        body,
        () => theme,
        () => mode,
        0,
    );
    const initial = prose.render(48);
    assert.equal(prose.render(48), initial);
    assert.ok(prose.render(12).length > initial.length);
    body.setText("updated");
    assert.match(stripVTControlCharacters(prose.render(48)[0]!), /updated/);
    mode = "standalone";
    const standalone = prose.render(48);
    assert.ok(standalone[0]!.startsWith(spineMoon(theme)));
    theme = getThemeByName("light")!;
    assert.ok(prose.render(48)[0]!.startsWith(spineMoon(theme)));
    prose.invalidate();
    assert.match(stripVTControlCharacters(prose.render(48)[0]!), /updated/);
});

test("Lunar Spine rails, connectors, and non-hovered framedRow left bar use border color instead of borderMuted", () => {
    initTheme("dark");
    const theme = getThemeByName("dark")!;
    assert.equal(spineRail(theme), ` ${theme.fg("border", "│")} `);
    assert.equal(spineStart(theme), ` ${theme.fg("border", "╭")} `);
    assert.equal(spineEnd(theme), ` ${theme.fg("border", "╰─")}`);

    const prose = new SpineProse(
        new Text("rail line", 1, 0),
        () => theme,
        () => "rail",
        1,
    );
    assert.ok(prose.render(40)[0]!.startsWith(` ${theme.fg("border", "│")}`));

    const resting = framedRow(theme, "body", 20, false);
    const hovered = framedRow(theme, "body", 20, true);
    assert.ok(resting.includes(theme.fg("border", "│")));
    assert.ok(!resting.includes(theme.fg("borderMuted", "│")));
    assert.ok(hovered.includes(theme.fg("text", "│")));
});

// ---------------------------------------------------------------------------------------------
// Narrative tool display
// ---------------------------------------------------------------------------------------------
const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
const MORE = new RegExp(escapeRegExp(SHOW_MORE));
const LESS = new RegExp(escapeRegExp(SHOW_LESS));
const clickLabel = (component: Component, label: string) => {
    const rendered = lines(component);
    const row = rendered.findIndex((line) => line.includes(label));
    assert.ok(row >= 0, `${label} is rendered`);
    click(component, row, rendered[row]!.indexOf(label));
};
// Pi's ctrl+o expands every top-level chat child.
const hostExpand = (runtime: ReturnType<typeof fixture>, expanded: boolean) => {
    for (const child of runtime.chat.children)
        (child as Component & { setExpanded?(value: boolean): void }).setExpanded?.(expanded);
};
const fail = (card: ToolExecutionComponent) =>
    card.updateResult({
        content: [{ type: "text", text: "boom" }],
        isError: true,
        details: undefined,
    });

/** How a narrative change's result hangs beside the rail. */
const CHANGE_ROW = ` │ ${CHANGE_LEAD}`;
// Ledger rows lead with a node on the spine; the row's verb and noun follow it.
const LEDGER_ROW = /● (?:Read|Ran|Listed|Searched|Started)\b/;
// Calls that take turns between two kinds, so a ledger condenses them into two rows.
const condensedChat = (t: TestContext) => {
    const runtime = fixture(t, "narrative");
    runtime.add("read", { path: "a.ts" });
    runtime.add("bash", { command: "cmd-1" }, undefined, false);
    runtime.add("read", { path: "b.ts" }, undefined, false);
    const last = runtime.add("bash", { command: "cmd-2" }, undefined, false);
    return { runtime, group: runtime.target(last) };
};

test("narrative tells a round as one row per kind with the hint on its first row", (t) => {
    const { group } = condensedChat(t);
    const rendered = lines(group);
    assert.equal(rendered.length, 2, rendered.join("\n"));
    assert.match(rendered[0]!, /^ ● Read 2 files {2,}a\.ts, b\.ts +\[\+\] more$/);
    assert.match(rendered[1]!, /^ ● Ran 2 commands {2,}cmd-1, cmd-2$/);
    assert.doesNotMatch(output(group), INPUT_LABEL);
});

test("narrative rows leave the hint's column free so their outcomes line up", (t) => {
    const runtime = fixture(t, "narrative");
    fail(runtime.add("read", { path: "a.ts" }));
    runtime.add("read", { path: "b.ts" }, undefined, false);
    const bash = runtime.add("bash", { command: "npm test" }, undefined, false);
    fail(bash);
    const rows = lines(runtime.target(bash));
    assert.match(rows[0]!, /1 failed +\[\+\] more$/);
    assert.match(rows[1]!, /failed$/);
    assert.equal(rows[1]!.indexOf("failed"), rows[0]!.indexOf("failed"), rows.join("\n"));
});

test("a narrative round of single calls has no hint", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.add("read", { path: "a.ts" });
    runtime.add("ls", { path: "." }, undefined, false);
    const last = runtime.add("bash", { command: "npm test" }, undefined, false);
    const rows = lines(runtime.target(last));
    assert.equal(rows.length, 3);
    assert.doesNotMatch(rows.join("\n"), MORE);
});

test("narrative names several commands by program and a lone command in full", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.add("bash", { command: "git log --oneline" });
    const last = runtime.add("bash", { command: "npm run build" }, undefined, false);
    const group = runtime.target(last);
    assert.match(lines(group)[0]!, /● Ran 2 commands {2,}git log, npm run build/);
    clickLabel(group, SHOW_MORE);
    assert.match(lines(group)[0]!, /● Ran 1 command {2,}git log --oneline/);
});

test("narrative tells even a single call as a ledger row", (t) => {
    const runtime = fixture(t, "narrative");
    const card = runtime.add("bash", { command: "echo hi" });
    const rendered = lines(runtime.target(card));
    assert.equal(rendered.length, 1);
    assert.match(rendered[0]!, /● Ran 1 command {2,}echo hi$/);
});

test("narrative keeps a failed call on its own row with its outcome flush right at narrow widths", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.add("read", { path: "a.ts" });
    const bash = runtime.add("bash", { command: "npm test" }, undefined, false);
    fail(bash);
    const group = runtime.target(bash);
    const rendered = lines(group);
    assert.match(rendered[0]!, /● Read 1 file {2,}a\.ts$/);
    assert.match(rendered[1]!, /✕ Ran 1 command {2,}npm test +failed$/);
    // At 25 columns, less the scrollbar's, the label and the outcome only just fit side by side.
    for (const width of [40, 32, 28, 25]) {
        const rows = lines(group, width);
        assert.equal(rows.length, 2);
        for (const row of rows) assert.ok(visibleWidth(row) <= width, row);
        assert.match(rows[1]!, /failed$/, `keeps the failure at ${width}`);
    }
});

test("narrative keeps edit and write cards standalone and splits the runs around them", (t) => {
    const runtime = fixture(t, "narrative");
    const diff = {
        content: [{ type: "text" as const, text: "ok" }],
        details: { diff: "+1 added line", firstChangedLine: 1 },
    };
    runtime.add("read", { path: "a.ts" });
    const edit = runtime.add("edit", { path: "a.ts", oldText: "x", newText: "y" }, diff);
    const bash = runtime.add("bash", { command: "npm test" });
    const write = runtime.add("write", { path: "b.ts", content: "hi" }, diff);
    const last = runtime.add("ls", { path: "." });
    assert.equal(runtime.target(edit), edit, "An edit is never folded into a ledger");
    assert.equal(runtime.target(write), write, "A write is never folded into a ledger");
    assert.notEqual(runtime.target(bash), edit);
    assert.notEqual(runtime.target(last), write);
    const ledgers = runtime.chat.children
        .map((child) => lines(child).join("\n"))
        .filter((text) => LEDGER_ROW.test(text));
    assert.equal(ledgers.length, 3, "Each side of an edit or write is its own round");
    assert.match(output(edit), /Update\(a\.ts\)/);
    assert.match(output(write), /Write\(b\.ts\)/);
});

test("clicking a condensed narrative round lists every call in order and a click closes it", (t) => {
    const { group } = condensedChat(t);
    const collapsed = lines(group);
    clickLabel(group, SHOW_MORE);
    const opened = lines(group);
    assert.equal(opened.length, 4, opened.join("\n"));
    assert.match(opened[0]!, /● Read 1 file {2,}a\.ts +\[-\] less$/);
    assert.match(opened[1]!, /● Ran 1 command {2,}cmd-1$/);
    assert.match(opened[2]!, /● Read 1 file {2,}b\.ts$/);
    assert.match(opened[3]!, /● Ran 1 command {2,}cmd-2$/);
    clickLabel(group, SHOW_LESS);
    assert.deepEqual(lines(group), collapsed);
});

test("Pi's host expansion frames full cards under a narrative round and collapse clears the listing", (t) => {
    const { runtime, group } = condensedChat(t);
    const collapsed = lines(group);
    hostExpand(runtime, true);
    const expanded = output(group);
    assert.match(expanded, INPUT_LABEL);
    assert.match(expanded, /OUTPUT ─/);
    assert.match(expanded, LESS);
    hostExpand(runtime, false);
    assert.deepEqual(lines(group), collapsed, "Collapsing returns to the ledger");
    // A listing opened by click must not survive the host collapsing the transcript.
    clickLabel(group, SHOW_MORE);
    assert.ok(lines(group).length > collapsed.length);
    hostExpand(runtime, false);
    assert.deepEqual(lines(group), collapsed, "Collapsing closes the mouse-listed state too");
});

test("a running narrative row leads with the moon, names its call and shows elapsed time", (t) => {
    const runtime = fixture(t, "narrative");
    const only = runtime.add(
        "bash",
        { command: "npm test" },
        { content: [], details: undefined },
        true,
        true,
    );
    const alone = lines(runtime.target(only));
    assert.equal(alone.length, 1);
    assert.match(alone[0]!, new RegExp(`${RUNNING_MARK} +Running 1 command +npm test`));
    assert.doesNotMatch(alone[0]!, MORE);
    assert.match(alone[0]!, /\d+(?:ms|\.\d+s|s)$/, "Elapsed time ends the running row");

    const mixed = fixture(t, "narrative");
    mixed.add("read", { path: "a.ts" });
    const running = mixed.add(
        "bash",
        { command: "npm test" },
        { content: [], details: undefined },
        false,
        true,
    );
    const rows = lines(mixed.target(running));
    assert.equal(rows.length, 2, "The running call keeps a row apart from the settled read");
    assert.match(rows[0]!, /● Read 1 file {2,}a\.ts$/);
    assert.match(rows[1]!, new RegExp(`${RUNNING_MARK} +Running 1 command +npm test`));
});

test("a narrative row settles into its past tense once its call settles", (t) => {
    const runtime = fixture(t, "narrative");
    const card = runtime.add(
        "bash",
        { command: "npm test" },
        { content: [], details: undefined },
        true,
        true,
    );
    const group = runtime.target(card);
    assert.match(lines(group)[0]!, /Running/);
    card.updateResult({
        content: [{ type: "text", text: "ok" }],
        isError: false,
        details: undefined,
    });
    assert.match(lines(group)[0]!, /● Ran 1 command {2,}npm test$/);
    assert.doesNotMatch(lines(group)[0]!, new RegExp(RUNNING_MARK));
});

test("a background bash call is told as a started shell", (t) => {
    const runtime = fixture(t, "narrative");
    const background = runtime.add("bash", { command: "sleep 9", mode: "background" });
    const foreground = runtime.add("bash", { command: "echo hi" }, undefined, false);
    const rows = lines(runtime.target(background));
    assert.match(rows[0]!, /● Started 1 shell {2,}sleep 9$/);
    assert.match(
        rows[1]!,
        /● Ran 1 command {2,}echo hi$/,
        "A foreground command keeps its own row",
    );
    assert.equal(runtime.target(foreground), runtime.target(background));
});

test("a narrative codemode call is told as ledger rows for its nested calls", (t) => {
    const runtime = fixture(t, "narrative");
    const command = `npm test && echo ${"x".repeat(300)}`;
    const calls = [
        { id: "n0", name: "read", args: { path: "a.ts" }, status: "done" },
        { id: "n1", name: "read", args: { path: "b.ts" }, status: "done" },
        // Codemode clips each nested call's arguments JSON, so this one ends mid-value.
        {
            id: "n2",
            name: "bash",
            args: `${JSON.stringify({ command }).slice(0, 200)}...`,
            status: "done",
        },
    ];
    const card = runtime.add(
        "codemode",
        { code: "text('script');" },
        { content: [{ type: "text", text: "done" }], details: { calls } },
    );
    const rows = lines(runtime.target(card));
    assert.equal(rows.length, 2);
    assert.match(rows[0]!, /^ ● Read 2 files {2,}a\.ts, b\.ts +\[\+\] more$/);
    assert.match(rows[1]!, /● Ran 1 command {2,}npm test$/);
    assert.doesNotMatch(rows.join("\n"), /codemode|INPUT ─|SCRIPT ─|\{"command"/);
});

test("a narrative parallel call is told as ledger rows for its planned calls", (t) => {
    const runtime = fixture(t, "narrative");
    const card = runtime.add("multi_tool_use.parallel", {
        tool_uses: [
            { recipient_name: "read", parameters: { path: "a.ts" } },
            { recipient_name: "grep", parameters: { pattern: "needle" } },
        ],
    });
    const rows = lines(runtime.target(card));
    assert.equal(rows.length, 2);
    assert.match(rows[0]!, /● Read 1 file {2,}a\.ts$/);
    assert.match(rows[1]!, /● Searched 1 pattern {2,}needle$/);
});

// The open length these tests give a narrative change, to bound the diff lines it shows.
const PREVIEW = 4;
const changeDiff = (added: number, removed: number) =>
    [
        ...Array.from({ length: added }, (_, index) => `+${index + 1} added ${index + 1}`),
        ...Array.from({ length: removed }, (_, index) => `-${added + index + 1} gone ${index + 1}`),
    ].join("\n");
const editResult = (added: number, removed: number) => ({
    content: [{ type: "text" as const, text: "ok" }],
    details: { diff: changeDiff(added, removed), firstChangedLine: 1 },
});

test("a narrative edit heads with Update(path) and hangs its change summary under it", (t) => {
    const runtime = fixture(t, "narrative");
    setConfig({ ...config, editDiffCollapsedLines: PREVIEW });
    const card = runtime.add("edit", { path: "src/a.ts" }, editResult(12, 1));
    const rows = lines(card).filter((row) => row.trim() !== "");
    assert.equal(rows.length, 2, "Heading and summary only while collapsed");
    assert.match(rows[0]!, new RegExp(`● Update\\(src/a\\.ts\\) +${escapeRegExp(SHOW_MORE)}$`));
    assert.ok(rows[1]!.startsWith(`${CHANGE_ROW}Added 12 lines, removed 1 line`), rows[1]);
    assert.equal(rows[1]!.indexOf("⎿"), rows[0]!.indexOf("Update"), "⎿ sits under the verb");
    assert.doesNotMatch(output(card), /\d+ │ added/, "No diff body until opened");
});

test("a narrative edit opens to a numbered diff preview and a click closes it", (t) => {
    const runtime = fixture(t, "narrative");
    // The closed-card limit is set lower to show that it no longer bounds an open change.
    setConfig({ ...config, expandedPreviewMaxLines: PREVIEW, editDiffCollapsedLines: 2 });
    const card = runtime.add("edit", { path: "src/a.ts" }, editResult(12, 1));
    clickLabel(card, SHOW_MORE);
    const rows = lines(card);
    const numbered = rows.filter((row) => /\b\d+ │ added \d+/.test(row));
    assert.equal(numbered.length, PREVIEW);
    assert.match(numbered[0]!, /\b1 │ added 1/);
    const heading = rows.findIndex((row) => row.includes("Update(src/a.ts)"));
    const summary = rows.findIndex((row) => row.includes(CHANGE_ROW));
    assert.ok(heading >= 0 && heading < summary, "The summary hangs under the heading");
    assert.ok(summary < rows.indexOf(numbered[0]!), "The preview follows the summary");
    assert.match(rows[heading]!, LESS);
    assert.match(output(card), /\[\+\] \d+ more diff lines/);
    clickLabel(card, SHOW_LESS);
    assert.doesNotMatch(output(card), /\b1 │ added 1/);
});

test("a narrative edit summary leaves out a count of zero", (t) => {
    const onlyAdded = fixture(t, "narrative");
    const added = onlyAdded.add("edit", { path: "a.ts" }, editResult(3, 0));
    assert.ok(output(added).includes(`${CHANGE_ROW}Added 3 lines`));
    assert.doesNotMatch(output(added), /[Rr]emoved/);
    const onlyRemoved = fixture(t, "narrative");
    const removed = onlyRemoved.add("edit", { path: "a.ts" }, editResult(0, 1));
    assert.ok(output(removed).includes(`${CHANGE_ROW}Removed 1 line`));
    assert.doesNotMatch(output(removed), /[Aa]dded/);
});

test("a narrative write heads with Write(path) and counts the lines it wrote", (t) => {
    const runtime = fixture(t, "narrative");
    const content = Array.from({ length: 13 }, (_, index) => `row ${index}`).join("\n");
    const card = runtime.add(
        "write",
        { path: "src/b.ts", content },
        { content: [{ type: "text", text: "ok" }], details: undefined },
    );
    const rows = lines(card).filter((row) => row.trim() !== "");
    assert.match(rows[0]!, new RegExp(`● Write\\(src/b\\.ts\\) +${escapeRegExp(SHOW_MORE)}$`));
    assert.ok(rows[1]!.includes(`${CHANGE_ROW}Wrote 13 lines to src/b.ts`), rows[1]);
    clickLabel(card, SHOW_MORE);
    assert.match(output(card), /Write\(src\/b\.ts\)/);
    assert.match(output(card), /Wrote 13 lines to src\/b\.ts/);
});

const narrativeWrite = (lineCount: number) => ({
    content: Array.from({ length: lineCount }, (_, index) => `wrote ${index + 1}`).join("\n"),
    result: {
        content: [{ type: "text" as const, text: "ok" }],
        details: { luneThemeWrite: { fileExistedBeforeWrite: false } },
    },
});

test("a narrative write opens to the lines it wrote", (t) => {
    const runtime = fixture(t, "narrative");
    assert.equal(config.writeDiffCollapsedLines, 0, "Counts only is the default");
    const { content, result } = narrativeWrite(5);
    const card = runtime.add("write", { path: "src/b.ts", content }, result);
    assert.doesNotMatch(output(card), /\d+ │ wrote/, "Closed shows no diff rows");
    clickLabel(card, SHOW_MORE);
    const rows = lines(card);
    const written = rows.filter((row) => /\b\d+ │ wrote \d+/.test(row));
    assert.equal(written.length, 5, rows.join("\n"));
    const summary = rows.findIndex((row) => row.includes("Wrote 5 lines to src/b.ts"));
    assert.ok(summary >= 0 && summary < rows.indexOf(written[0]!), "Rows follow the summary");
    // The summary row already says the file was written, so no created/overwritten row repeats it.
    const between = rows.slice(summary + 1, rows.indexOf(written[0]!)).join("\n");
    assert.doesNotMatch(between, /\bcreated\b|\boverwritten\b/);
    assert.doesNotMatch(output(card), /\bcreated\b|\boverwritten\b/);
});

test("an expanded ledger write card still opens with its created header", (t) => {
    const runtime = fixture(t, "on");
    const { content, result } = narrativeWrite(3);
    const card = runtime.add("write", { path: "src/b.ts", content }, result);
    card.setExpanded(true);
    const rows = lines(card);
    const header = rows.findIndex((row) => /\bcreated\b/.test(row));
    const first = rows.findIndex((row) => /\b1 │ wrote 1/.test(row));
    assert.ok(header >= 0 && first > header, rows.join("\n"));
});

test("a narrative edit opens to its diff rows though closed edit cards show only counts", (t) => {
    const runtime = fixture(t, "narrative");
    assert.equal(config.editDiffCollapsedLines, 0);
    const card = runtime.add("edit", { path: "src/a.ts" }, editResult(3, 1));
    assert.doesNotMatch(output(card), /\d+ │ added/);
    clickLabel(card, SHOW_MORE);
    const rows = lines(card);
    assert.equal(rows.filter((row) => /\b\d+ │ added \d+/.test(row)).length, 3, rows.join("\n"));
    assert.match(output(card), /gone 1/);
});

test("an open narrative write is bounded by the open length, not the closed-card limit", (t) => {
    const runtime = fixture(t, "narrative");
    setConfig({ ...config, expandedPreviewMaxLines: 3, writeDiffCollapsedLines: 2 });
    const { content, result } = narrativeWrite(10);
    const card = runtime.add("write", { path: "src/b.ts", content }, result);
    clickLabel(card, SHOW_MORE);
    const written = lines(card).filter((row) => /\b\d+ │ wrote \d+/.test(row));
    assert.equal(written.length, 3, output(card));
    assert.match(output(card), /\[\+\] \d+ more diff lines/);
});

const ADDED_ROW = /\b1 │ added 1\b/;
const WRITTEN_ROW = /\b1 │ wrote 1\b/;
function autoExpandFixture(t: TestContext) {
    const runtime = fixture(t, "narrative");
    setConfig({ ...config, autoExpandDiffs: true });
    return runtime;
}
const assertOpen = (card: Component, row = ADDED_ROW) => {
    assert.match(output(card), row);
    assert.match(output(card), LESS);
    assert.doesNotMatch(output(card), MORE);
};
const assertClosed = (card: Component, row = ADDED_ROW) => {
    assert.doesNotMatch(output(card), row);
    assert.match(output(card), MORE);
    assert.doesNotMatch(output(card), LESS);
};

test("auto-expand shows the diff of a settled edit and write without a click, to the open length", (t) => {
    const runtime = autoExpandFixture(t);
    setConfig({ ...config, expandedPreviewMaxLines: PREVIEW });
    const edit = runtime.add("edit", { path: "src/a.ts" }, editResult(12, 1), false);
    const { content, result } = narrativeWrite(12);
    const write = runtime.add("write", { path: "src/b.ts", content }, result);
    assertOpen(edit);
    assertOpen(write, WRITTEN_ROW);
    assert.equal(lines(edit).filter((row) => /│ added \d+/.test(row)).length, PREVIEW);
    assert.equal(lines(write).filter((row) => /│ wrote \d+/.test(row)).length, PREVIEW);
});

for (const { run, path } of [
    { run: "changes of one file under one heading", path: "src/a.ts" },
    { run: "a run over several files", path: "src/b.ts" },
]) {
    test(`auto-expand: in ${run}, each hint closes and reopens only its own change`, (t) => {
        const runtime = autoExpandFixture(t);
        const first = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
        const second = runtime.add("edit", { path }, editResult(5, 0), false);
        assertOpen(first);
        assertOpen(second);

        clickLabel(second, SHOW_LESS);
        assertClosed(second);
        assert.ok(output(second).includes(`${CHANGE_ROW}Added 5 lines`), output(second));
        assertOpen(first);

        clickLabel(second, SHOW_MORE);
        assertOpen(second);

        clickLabel(first, SHOW_LESS);
        assertClosed(first);
        assertOpen(second);
    });
}

test("auto-expand: clicks on other cards and changes leave each other as they were", (t) => {
    const runtime = autoExpandFixture(t);
    const edit = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1));
    // Codemode rounds are ledger rows that offer a hint of their own.
    const addRound = () => {
        const calls = ["a.ts", "b.ts"].map((path) => ({
            id: path,
            name: "read",
            args: { path },
            status: "done",
        }));
        const result = { content: [{ type: "text" as const, text: "ok" }], details: { calls } };
        return runtime.target(runtime.add("codemode", { code: "text(1);" }, result));
    };
    const first = addRound();
    const second = addRound();
    assert.notEqual(first, second, "The two calls are told apart");

    clickLabel(first, SHOW_MORE);
    assert.match(output(first), LESS);
    assertOpen(edit);
    clickLabel(edit, SHOW_LESS);
    assert.match(output(first), LESS, "Closing a change keeps the clicked card open");
    clickLabel(edit, SHOW_MORE);

    clickLabel(second, SHOW_MORE);
    assert.doesNotMatch(output(first), LESS);
    assertOpen(edit);
});

test("auto-expand: Pi's toggle opens every change, and collapsing keeps only the clicked-closed one closed", (t) => {
    const runtime = autoExpandFixture(t);
    const closed = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const open = runtime.add("edit", { path: "src/b.ts" }, editResult(5, 0), false);
    clickLabel(closed, SHOW_LESS);

    hostExpand(runtime, true);
    assertOpen(closed);
    assertOpen(open);

    hostExpand(runtime, false);
    assertClosed(closed);
    assertOpen(open);
});

test("auto-expand: a change closed by a click stays closed after Pi rebuilds the transcript", (t) => {
    const runtime = autoExpandFixture(t);
    const addBoth = () => ({
        closed: runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false),
        open: runtime.add("edit", { path: "src/b.ts" }, editResult(5, 0), false),
    });
    clickLabel(addBoth().closed, SHOW_LESS);

    runtime.rebuildChat();
    const rebuilt = addBoth();

    assertClosed(rebuilt.closed);
    assertOpen(rebuilt.open);
});

const failed = { content: [{ type: "text" as const, text: "failed" }], isError: true };
for (const { change, add } of [
    {
        change: "an edit that is still running",
        add: (runtime: TurnFixture) =>
            runtime.add("edit", { path: "a.ts" }, editResult(2, 1), false, true),
    },
    {
        change: "a failed edit",
        add: (runtime: TurnFixture) => {
            const card = runtime.add("edit", { path: "a.ts" }, editResult(2, 1), false);
            card.updateResult({ ...failed, details: editResult(2, 1).details });
            return card;
        },
    },
    {
        change: "a write without a recorded previous state",
        add: (runtime: TurnFixture) => addWrite(runtime, "a.ts"),
    },
    {
        change: "an edit without a diff",
        add: (runtime: TurnFixture) => runtime.add("edit", { path: "a.ts" }, OK, false),
    },
    {
        change: "an edit with no added or removed line",
        add: (runtime: TurnFixture) =>
            runtime.add(
                "edit",
                { path: "a.ts" },
                { ...OK, details: { diff: " 1 same\n 2 same too", firstChangedLine: 1 } },
                false,
            ),
    },
]) {
    test(`auto-expand does not open ${change}`, (t) => {
        const runtime = autoExpandFixture(t);
        const card = add(runtime);
        assert.doesNotMatch(output(card), LESS);
        assert.doesNotMatch(output(card), /\d+ │ /);
        // A running call offers no hint until it settles.
        if (change !== "an edit that is still running") assert.match(output(card), MORE);
    });
}

test("auto-expand has no effect on the legacy cards", (t) => {
    const runtime = fixture(t, "on");
    setConfig({ ...config, autoExpandDiffs: true });
    const card = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1));
    assert.doesNotMatch(output(card), ADDED_ROW);
    assert.match(output(card), MORE);
});

function thinkingFixture(t: TestContext, mode: "on" | "narrative", elapsed: number) {
    const runtime = fixture(t, mode);
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    const message = {
        role: "assistant",
        content: [{ type: "thinking", thinking: "" }],
        timestamp: 4321,
    } as AssistantMessage;
    const assistant = new AssistantMessageComponent(
        message,
        true,
        getMarkdownTheme(),
        undefined,
        undefined,
        [() => ""],
    );
    runtime.chat.addChild(assistant);
    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    message.content[0] = { type: "thinking", thinking: "first line\nsecond line\nthird line" };
    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
    });
    now += elapsed;
    runtime.emit("message_end", { message });
    return { runtime, assistant };
}

test("narrative settled thinking folds to a Thought heading naming its first line", (t) => {
    const { assistant } = thinkingFixture(t, "narrative", 4200);
    const rendered = lines(assistant);
    const heading = rendered.find((line) => line.includes("Thought for"));
    assert.ok(heading, rendered.join("\n"));
    // The heading names what the thought was about by its first line, which gives way to the hint.
    // This thought opens its turn, so the moon is its node and no ✻ or parentheses remain.
    assert.match(heading, /^ ◐ Thought for 4\.2s {2,}first line +\[\+\] more$/);
    assert.doesNotMatch(heading, /second line/);
    assert.equal(rendered.filter((row) => row.trim() !== "").length, 1, "No preview rows");
    assert.doesNotMatch(output(assistant), /Thinking\b/);
    clickLabel(assistant, SHOW_MORE);
    assert.ok(lines(assistant).filter((row) => row.trim() !== "").length > 1, "Opens to its text");
    assert.match(output(assistant), /third line/);
    // Opened, the thought keeps its framed heading with its own mark and parentheses.
    assert.match(output(assistant), /✻ Thought for 4\.2s \(first line\) +\[-\] less/);
});

test("settled thinking keeps the Thinking heading and preview rows", (t) => {
    const { assistant } = thinkingFixture(t, "on", 4200);
    const text = output(assistant);
    assert.match(text, /Thinking · 4\.2s/);
    assert.match(text, /third line/);
    assert.doesNotMatch(text, /Thought for/);
});

// ---------------------------------------------------------------------------------------------
// Narrative turns: one Thought heading and one digest across a turn's wordless messages
// ---------------------------------------------------------------------------------------------
type TurnFixture = ReturnType<typeof fixture>;
type TurnBlock = AssistantMessage["content"][number];
const THOUGHT_ROWS = /Thought\b/;
/** The working status line `✶ Pondering… for 6.6s`: a mark, an animated verb and the turn's time. */
const parseStatus = (line: string) => {
    const match = line.match(/^[·✢✳✶✻✽] (.+?)…(?: for (\d+(?:\.\d)?s|\d+m \d+s|\d+h \d+m))?$/);
    assert.ok(match, line);
    const verb = match![1]!;
    assert.ok(
        TURN_VERBS.some((candidate) => candidate === verb),
        line,
    );
    return { verb, time: match![2] };
};
const STATUS_TENTH_MS = 100;
/** Reads a status time such as `6.6s` or `6m 44s` back into milliseconds. */
const statusTimeMs = (time: string | undefined) => {
    assert.ok(time !== undefined, "the status carries no time");
    const minutes = /(\d+)m/.exec(time);
    const seconds = /(\d+(?:\.\d)?)s/.exec(time);
    return (minutes ? Number(minutes[1]) * 60_000 : 0) + (seconds ? Number(seconds[1]) * 1000 : 0);
};
const turnClock = (t: TestContext) => {
    let now = 1_000_000;
    t.mock.method(Date, "now", () => now);
    return { advance: (ms: number) => void (now += ms) };
};
let turnStamp = 9_000;
const toolCallBlock = (id: string, command: string): TurnBlock => ({
    type: "toolCall",
    id,
    name: "bash",
    arguments: { command },
});
const turnMessage = (content: TurnBlock[], stopReason = "toolUse") =>
    ({
        role: "assistant",
        content,
        stopReason,
        timestamp: turnStamp++,
    }) as unknown as AssistantMessage;
const addAssistant = (runtime: TurnFixture, message: AssistantMessage) => {
    const assistant = new AssistantMessageComponent(message, true, getMarkdownTheme());
    runtime.chat.addChild(assistant);
    return assistant;
};
/** Streams each thinking block of a message and settles it, as Pi does, taking `elapsed` ms per block. */
const settleThinking = (
    runtime: TurnFixture,
    clock: ReturnType<typeof turnClock>,
    message: AssistantMessage,
    elapsed: number,
) => {
    message.content.forEach((block, contentIndex) => {
        if (block.type !== "thinking") return;
        runtime.emit("message_update", {
            message,
            assistantMessageEvent: { type: "thinking_start", contentIndex },
        });
        clock.advance(elapsed);
        runtime.emit("message_update", {
            message,
            assistantMessageEvent: { type: "thinking_end", contentIndex },
        });
    });
    runtime.emit("message_end", { message });
};
interface Step {
    thought: string;
    command: string;
    /** Milliseconds the thinking took; undefined adds the message without thinking events. */
    elapsed?: number;
    prose?: string;
}
/** Adds a message that thinks, optionally speaks, calls bash once, and then its tool execution. */
const addStep = (runtime: TurnFixture, clock: ReturnType<typeof turnClock>, step: Step) => {
    const id = `call-${turnStamp}`;
    const content: TurnBlock[] = [{ type: "thinking", thinking: step.thought }];
    if (step.prose) content.push({ type: "text", text: step.prose });
    content.push(toolCallBlock(id, step.command));
    const message = turnMessage(content);
    const assistant = addAssistant(runtime, message);
    if (step.elapsed !== undefined) settleThinking(runtime, clock, message, step.elapsed);
    const card = runtime.add("bash", { command: step.command }, undefined, false);
    return { assistant, card, message };
};
/** The agent begins a turn now; messages added after it are stamped no earlier than its start. */
const startTurn = (runtime: TurnFixture) => {
    runtime.emit("agent_start", {});
    turnStamp = Math.max(turnStamp, Date.now());
};
const chatRows = (runtime: TurnFixture) => lines(runtime.chat);
const thoughtRows = (runtime: TurnFixture) =>
    chatRows(runtime).filter((row) => THOUGHT_ROWS.test(row));
const digestRows = (runtime: TurnFixture) =>
    chatRows(runtime).filter((row) => /\b(?:Ran|Running) \d+ commands?/.test(row));

test("narrative shows one Thought heading and one digest for a turn of wordless thinking messages", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    for (const name of ["one", "two", "three"])
        addStep(runtime, clock, {
            thought: `plan ${name}`,
            command: `echo ${name}`,
            elapsed: 1000,
        });
    const actualThoughts = thoughtRows(runtime);
    const actualDigests = digestRows(runtime);
    assert.equal(actualThoughts.length, 1, chatRows(runtime).join("\n"));
    assert.equal(actualDigests.length, 1, chatRows(runtime).join("\n"));
    assert.match(actualDigests[0]!, /Ran 3 commands/);
});

test("narrative starts a new digest after a message with prose but adds no Thought heading", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "plan one", command: "echo one", elapsed: 1000 });
    addStep(runtime, clock, { thought: "plan two", command: "echo two", elapsed: 1000 });
    addStep(runtime, clock, {
        thought: "plan three",
        command: "echo three",
        elapsed: 1000,
        prose: "Halfway there.",
    });
    addStep(runtime, clock, { thought: "plan four", command: "echo four", elapsed: 1000 });
    const rows = chatRows(runtime);
    const actualDigests = digestRows(runtime);
    assert.equal(thoughtRows(runtime).length, 1, rows.join("\n"));
    assert.equal(actualDigests.length, 2, rows.join("\n"));
    assert.match(actualDigests[0]!, /Ran 2 commands/);
    assert.match(actualDigests[1]!, /Ran 2 commands/);
    const prose = rows.findIndex((row) => row.includes("Halfway there."));
    const digestAt = rows.lastIndexOf(actualDigests[1]!);
    assert.ok(prose >= 0 && prose < digestAt, "the second digest comes after the prose");
});

test("narrative opens the single heading to every settled thought of the turn", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    const first = addStep(runtime, clock, { thought: "alpha idea", command: "a", elapsed: 1000 });
    addStep(runtime, clock, { thought: "beta idea", command: "b", elapsed: 1000 });
    addStep(runtime, clock, { thought: "gamma idea", command: "c", elapsed: 1000 });
    const collapsed = output(first.assistant);
    // The collapsed heading names only the first thought; no later thought's text shows.
    assert.match(collapsed, /Thought for 3\.0s {2,}alpha idea/);
    assert.doesNotMatch(collapsed, /beta idea|gamma idea/);
    clickLabel(first.assistant, SHOW_MORE);
    // The heading above names the first thought, so the order is read from the rows below it.
    const openedRows = lines(first.assistant);
    const opened = openedRows
        .slice(openedRows.findIndex((row) => THOUGHT_ROWS.test(row)) + 1)
        .join("\n");
    const order = ["alpha idea", "beta idea", "gamma idea"].map((text) => opened.indexOf(text));
    assert.ok(
        order.every((index) => index >= 0),
        opened,
    );
    assert.deepEqual(
        order,
        [...order].sort((a, b) => a - b),
        "runs appear in turn order",
    );
});

test("narrative sums the thinking time of every run in the turn", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    const first = addStep(runtime, clock, { thought: "one", command: "a", elapsed: 1000 });
    addStep(runtime, clock, { thought: "two", command: "b", elapsed: 2500 });
    const actual = output(first.assistant);
    assert.match(actual, /Thought for 3\.5s/);
});

test("narrative leaves the duration out when any run of the turn has no timing", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    const first = addStep(runtime, clock, { thought: "one", command: "a", elapsed: 1000 });
    // A restored session adds messages without thinking events, so this run has no timing.
    addStep(runtime, clock, { thought: "two", command: "b" });
    const actual = output(first.assistant);
    assert.match(actual, /◐ Thought {2,}one +\[\+\] more/);
    assert.doesNotMatch(actual, /Thought for/);
    assert.equal(thoughtRows(runtime).length, 1);
});

test("narrative heading keeps naming the first thought as later ones fold in", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "idea one", command: "a", elapsed: 1000 });
    assert.match(thoughtRows(runtime)[0]!, /Thought for [\d.]+s {2,}idea one/);
    addStep(runtime, clock, { thought: "idea two", command: "b", elapsed: 1000 });
    assert.equal(thoughtRows(runtime).length, 1, chatRows(runtime).join("\n"));
    assert.match(thoughtRows(runtime)[0]!, /Thought for [\d.]+s {2,}idea one/);
    assert.doesNotMatch(thoughtRows(runtime)[0]!, /idea two/);
    addStep(runtime, clock, { thought: "idea three", command: "c", elapsed: 1000 });
    assert.match(thoughtRows(runtime)[0]!, /Thought for [\d.]+s {2,}idea one/);
    assert.doesNotMatch(thoughtRows(runtime)[0]!, /idea two|idea three/);
});

test("narrative heading keeps the first subject while a later thought streams and once it settles", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "settled idea", command: "a", elapsed: 1000 });
    const later = turnMessage([
        { type: "thinking", thinking: "streaming idea" },
        toolCallBlock("call-live", "b"),
    ]);
    addAssistant(runtime, later);
    runtime.emit("message_update", {
        message: later,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    clock.advance(200);
    assert.match(thoughtRows(runtime)[0]!, /Thought for [\d.]+s {2,}settled idea/);
    assert.doesNotMatch(thoughtRows(runtime)[0]!, /streaming idea/);
    clock.advance(1000);
    runtime.emit("message_update", {
        message: later,
        assistantMessageEvent: { type: "thinking_end", contentIndex: 0 },
    });
    runtime.emit("message_end", { message: later });
    runtime.add("bash", { command: "b" }, undefined, false);
    assert.match(thoughtRows(runtime)[0]!, /Thought for [\d.]+s {2,}settled idea/);
    assert.doesNotMatch(thoughtRows(runtime)[0]!, /streaming idea/);
});

test("narrative heading names only the first line of the first thought", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, {
        thought: "first idea line\nsecond idea line",
        command: "a",
        elapsed: 1000,
    });
    addStep(runtime, clock, { thought: "later idea", command: "b", elapsed: 1000 });
    const rows = thoughtRows(runtime);
    assert.equal(rows.length, 1, chatRows(runtime).join("\n"));
    assert.match(rows[0]!, /Thought for [\d.]+s {2,}first idea line/);
    assert.doesNotMatch(rows[0]!, /second idea line|later idea/);
});

test("narrative heading prefers the provider's title over the first thought's text", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    const titled = turnMessage([
        {
            type: "thinking",
            thinking: "body text before any title",
            thinkingSignature: JSON.stringify({
                type: "reasoning",
                summary: [{ type: "summary_text", text: "**Provider title**\n\nsummary body" }],
            }),
        },
        toolCallBlock("call-titled", "a"),
    ]);
    (titled as { api: string }).api = "openai-responses";
    addAssistant(runtime, titled);
    settleThinking(runtime, clock, titled, 1000);
    runtime.add("bash", { command: "a" }, undefined, false);
    addStep(runtime, clock, { thought: "later idea", command: "b", elapsed: 1000 });
    const rows = thoughtRows(runtime);
    assert.equal(rows.length, 1, chatRows(runtime).join("\n"));
    assert.match(rows[0]!, /Thought for [\d.]+s {2,}Provider title/);
    assert.doesNotMatch(rows[0]!, /body text before|later idea/);
});

test("narrative live Thinking row names the titled thought streaming now, not the heading's first thought", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "first plan", command: "a", elapsed: 1000 });
    const later = turnMessage([
        {
            type: "thinking",
            thinking: "body text",
            thinkingSignature: JSON.stringify({
                type: "reasoning",
                summary: [{ type: "summary_text", text: "**Streaming title**\n\nsummary body" }],
            }),
        },
        toolCallBlock("call-live", "b"),
    ]);
    (later as { api: string }).api = "openai-responses";
    addAssistant(runtime, later);
    runtime.emit("message_update", {
        message: later,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    clock.advance(200);
    const live = chatRows(runtime).filter((row) => /Thinking\b/.test(row));
    assert.equal(live.length, 1, chatRows(runtime).join("\n"));
    assert.match(live[0]!, /^ [·✢✳✶✻✽] Thinking {2,}Streaming title +0\.2s$/);
    assert.match(thoughtRows(runtime)[0]!, /Thought for [\d.]+s {2,}first plan/);
});

test("narrative tells a later streaming thought as its round's last row and folds it once it settles", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "first plan", command: "a", elapsed: 1000 });
    const later = turnMessage([
        { type: "thinking", thinking: "second plan" },
        toolCallBlock("call-live", "b"),
    ]);
    const assistant = addAssistant(runtime, later);
    runtime.emit("message_update", {
        message: later,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    clock.advance(200);
    const streaming = chatRows(runtime);
    assert.equal(thoughtRows(runtime).length, 1, "the owner keeps the only Thought heading");
    assert.doesNotMatch(lines(assistant).join("\n"), /Thought\b|Thinking\b/);
    const live = streaming.filter((row) => /Thinking\b/.test(row));
    assert.equal(live.length, 1, streaming.join("\n"));
    assert.match(live[0]!, /0\.2s/);
    assert.ok(
        streaming.findLastIndex((row) => /● (?:Ran|Running)\b/.test(row)) <
            streaming.indexOf(live[0]!),
        "the live row ends the round",
    );
    clock.advance(1500);
    runtime.emit("message_update", {
        message: later,
        assistantMessageEvent: { type: "thinking_end", contentIndex: 0 },
    });
    runtime.emit("message_end", { message: later });
    runtime.add("bash", { command: "b" }, undefined, false);
    const settled = chatRows(runtime);
    assert.equal(lines(assistant).filter((row) => /Thought\b|Thinking\b/.test(row)).length, 0);
    assert.equal(thoughtRows(runtime).length, 1, "only the owner's heading remains");
    assert.equal(settled.filter((row) => /Thinking\b/.test(row)).length, 0, "the live row is gone");
});

test("narrative keeps a Thinking row at the end of a running turn's round until the turn ends", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    // The round's own row, as against the turn heading above it, is the one after the digest.
    const afterDigest = (rows: string[]) =>
        rows.slice(rows.findIndex((row) => /● (?:Ran|Running)\b/.test(row)) + 1);
    const waiting = afterDigest(chatRows(runtime));
    assert.equal(waiting.length, 1, chatRows(runtime).join("\n"));
    assert.match(waiting[0]!, /Thinking\b/);
    runtime.emit("agent_end", {});
    assert.deepEqual(afterDigest(chatRows(runtime)), [], chatRows(runtime).join("\n"));
});

test("narrative leaves one rail row between prose and the round its calls start", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, {
        thought: "plan",
        command: "a",
        elapsed: 1000,
        prose: "Starting now.",
    });
    const rows = chatRows(runtime);
    const prose = rows.findIndex((row) => row.includes("Starting now."));
    const digest = rows.findIndex((row) => /● (?:Ran|Running)\b/.test(row));
    assert.ok(prose >= 0 && digest > prose, rows.join("\n"));
    assert.equal(digest - prose, 2, rows.join("\n"));
    assert.equal(rows[prose + 1]!.trim().length <= 2, true, rows.join("\n"));
});

test("on mode keeps its single native row between prose and its tool calls", (t) => {
    const runtime = fixture(t, "on");
    const clock = turnClock(t);
    addStep(runtime, clock, {
        thought: "plan",
        command: "a",
        elapsed: 1000,
        prose: "Starting now.",
    });
    const rows = chatRows(runtime);
    const prose = rows.findIndex((row) => row.includes("Starting now."));
    const call = rows.findIndex((row) => /● bash\b/.test(row));
    assert.ok(prose >= 0 && call > prose, rows.join("\n"));
    assert.equal(call - prose, 2, "the narrative gap adds nothing here");
});

// The animation timer is mocked so a test steps the live line by advancing the clock and ticking.
const mockFrames = (t: TestContext) => t.mock.timers.enable({ apis: ["setInterval"] });
const advanceFrames = (t: TestContext, clock: ReturnType<typeof turnClock>, ms: number) => {
    clock.advance(ms);
    t.mock.timers.tick(THINKING_FRAME_MS * 2);
};
const statusLines = (runtime: TurnFixture) =>
    runtime.statusCalls.flatMap((call) =>
        call.method === "setWorkingMessage" && call.args[0] !== undefined
            ? [stripVTControlCharacters(call.args[0])]
            : [],
    );
const latestStatus = (runtime: TurnFixture) => {
    const line = statusLines(runtime).at(-1);
    assert.ok(line !== undefined, "no working status was set");
    return parseStatus(line);
};
/** Streams a message's first thinking block and leaves it unsettled, as Pi does mid-thought. */
const streamThought = (runtime: TurnFixture, thought: string) => {
    const message = turnMessage([
        { type: "thinking", thinking: thought },
        toolCallBlock(`call-${turnStamp}`, "a"),
    ]);
    addAssistant(runtime, message);
    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    return message;
};
const verbMarks = (row: string) => TURN_VERBS.filter((verb) => row.includes(`${verb}…`));

test("narrative turn heading reads Thinking with its subject, and no time, while the first thought streams", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    streamThought(runtime, "map the cache layout");
    advanceFrames(t, clock, 2500);
    const rows = chatRows(runtime).filter((row) => /\bThinking\b/.test(row));
    assert.equal(rows.length, 1, chatRows(runtime).join("\n"));
    assert.match(rows[0]!, new RegExp(`^ ${RUNNING_MARK} Thinking {2,}map the cache layout`));
    assert.doesNotMatch(rows[0]!, /\bfor \d/);
    assert.deepEqual(verbMarks(rows[0]!), []);
    assert.equal(thoughtRows(runtime).length, 0);
});

test("narrative turn heading reads Thought for its time once the first thought settles while the turn runs", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    // Drawn at a later frame, where a turning moon would no longer read ◐.
    clock.advance(ACTIVITY_FRAME_MS);
    const rows = thoughtRows(runtime);
    assert.equal(rows.length, 1, chatRows(runtime).join("\n"));
    assert.match(rows[0]!, /^ ◐ Thought for 1\.0s {2,}plan\b/);
    assert.deepEqual(verbMarks(rows[0]!), []);
});

// The round's own Thinking row below the digest has a star for its mark, never a moon.
const turnHeadingRows = (runtime: TurnFixture) =>
    chatRows(runtime).filter((row) =>
        new RegExp(`${RUNNING_MARK} Thinking\\b|Thought\\b`).test(row),
    );
/** The one heading row `select` finds, at each of `count` animation frames from this one on. */
const headingFrames = (
    t: TestContext,
    runtime: TurnFixture,
    clock: ReturnType<typeof turnClock>,
    count: number,
    select = turnHeadingRows,
) =>
    Array.from({ length: count }, (_, frame) => {
        if (frame) advanceFrames(t, clock, ACTIVITY_FRAME_MS);
        const rows = select(runtime);
        assert.equal(rows.length, 1, chatRows(runtime).join("\n"));
        return rows[0]!;
    });

test("narrative turn heading turns its moon and keeps its words while its first thought streams", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    streamThought(runtime, "first idea");
    // One frame more than a cycle, to see the moon come back round.
    const rows = headingFrames(t, runtime, clock, 5);
    const cycle = ["◐", "◓", "◑", "◒"];
    const start = cycle.indexOf(rows[0]!.charAt(1));
    assert.deepEqual(
        rows.map((row) => row.charAt(1)),
        rows.map((_, frame) => cycle[(start + frame) % cycle.length]),
    );
    assert.deepEqual(
        rows.map((row) => row.slice(2)),
        rows.map(() => rows[0]!.slice(2)),
    );
});

test("narrative turn heading keeps its moon still while its streaming first thought is open", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    streamThought(runtime, "first idea");
    clickLabel(runtime.chat.children.at(-1)!, SHOW_MORE);
    // Opened, the moon stands in the gutter of a card whose top edge names the thought.
    const openedHeading = () => chatRows(runtime).filter((row) => row.includes(SHOW_LESS));
    const actual = headingFrames(t, runtime, clock, 4, openedHeading);
    for (const row of actual) assert.match(row, /^ ◐ │ ✻ Thinking \(first idea\)/);
});

test("narrative turn heading holds still as the clock advances and stays Thought at the turn's end", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    const expected = turnHeadingRows(runtime);
    assert.equal(expected.length, 1, chatRows(runtime).join("\n"));
    advanceFrames(t, clock, 10_000);
    const actual = turnHeadingRows(runtime);
    assert.deepEqual(actual, expected);
    runtime.emit("agent_end", {});
    const ended = thoughtRows(runtime);
    assert.equal(ended.length, 1);
    assert.match(ended[0]!, /^ ◐ Thought for 1\.0s {2,}plan\b/);
});

test("narrative working status hides Pi's spinner once and shows the verb and the turn's time", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    advanceFrames(t, clock, 100);
    advanceFrames(t, clock, 100);
    const indicators = runtime.statusCalls.filter((call) => call.method === "setWorkingIndicator");
    assert.deepEqual(
        indicators.map((call) => call.args),
        [[{ frames: [] }]],
    );
    const lines = statusLines(runtime);
    assert.ok(lines.length > 0);
    // parseStatus accepts only a mark, a verb, an ellipsis and an optional time, so no subject can follow.
    for (const line of lines) parseStatus(line);
});

test("narrative working status shows the turn's total running time, not a single thought's", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    const startedAt = Date.now();
    const thoughtMs = 1000;
    const idleMs = 5000;
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: thoughtMs });
    advanceFrames(t, clock, idleMs);
    const expected = Date.now() - startedAt;
    const actual = statusTimeMs(latestStatus(runtime).time);
    assert.ok(expected > thoughtMs);
    assert.ok(Math.abs(actual - expected) <= STATUS_TENTH_MS, `${actual} vs ${expected}`);
});

test("narrative working status time keeps growing as the turn runs on", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    advanceFrames(t, clock, 1000);
    const before = statusTimeMs(latestStatus(runtime).time);
    const laterMs = 4000;
    advanceFrames(t, clock, laterMs);
    const after = statusTimeMs(latestStatus(runtime).time);
    assert.ok(Math.abs(after - before - laterMs) <= STATUS_TENTH_MS, `${before} -> ${after}`);
});

test("narrative working status carries no thought subject, even while a thought streams or a tool runs", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "first plan", command: "a", elapsed: 1000 });
    runtime.emit("tool_execution_start", {
        toolCallId: "tool-0",
        toolName: "bash",
        args: { command: "a" },
    });
    advanceFrames(t, clock, 1500);
    streamThought(runtime, "streaming idea");
    advanceFrames(t, clock, 500);
    const lines = statusLines(runtime);
    assert.ok(lines.length > 0);
    for (const line of lines) {
        parseStatus(line);
        assert.doesNotMatch(line, /first plan|streaming idea|[()]/);
    }
    assert.ok(statusTimeMs(latestStatus(runtime).time) > 0);
});

test("narrative working status moves on to another verb as the turn runs on", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    advanceFrames(t, clock, 0);
    const before = latestStatus(runtime);
    // Past one verb period plus its resolve time.
    advanceFrames(t, clock, 3400);
    const after = latestStatus(runtime);
    assert.notEqual(after.verb, before.verb);
});

for (const columns of [120, 50]) {
    test(`narrative working status fits the room Pi leaves it on a ${columns}-column terminal`, (t) => {
        const runtime = fixture(t, "narrative", false, { columns });
        const clock = turnClock(t);
        mockFrames(t);
        startTurn(runtime);
        addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
        // Walk across several verbs, since their lengths differ.
        for (let step = 0; step < 6; step++) advanceFrames(t, clock, 3400);
        const lines = statusLines(runtime);
        assert.ok(lines.length > 0);
        const room = workingStatusWidth(columns);
        for (const line of lines) assert.ok(visibleWidth(line) <= room, `${room}: ${line}`);
    });
}

test("narrative hands the working status back once when the turn ends", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    runtime.emit("agent_end", {});
    const tail = runtime.statusCalls.slice(-2);
    assert.deepEqual(tail, [
        { method: "setWorkingMessage", args: [] },
        { method: "setWorkingIndicator", args: [] },
    ]);
    const before = runtime.statusCalls.length;
    advanceFrames(t, clock, 5000);
    runtime.mounted.dispose();
    assert.equal(runtime.statusCalls.length, before, "nothing more once handed back");
});

test("narrative hands the working status back when the renderer is disposed mid-turn", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    runtime.mounted.dispose();
    assert.deepEqual(runtime.statusCalls.slice(-2), [
        { method: "setWorkingMessage", args: [] },
        { method: "setWorkingIndicator", args: [] },
    ]);
    const before = runtime.statusCalls.length;
    advanceFrames(t, clock, 5000);
    assert.equal(runtime.statusCalls.length, before, "the timer is gone");
});

test("on mode leaves Pi's working status alone", (t) => {
    const runtime = fixture(t);
    const clock = turnClock(t);
    mockFrames(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    advanceFrames(t, clock, 5000);
    runtime.emit("agent_end", {});
    runtime.mounted.dispose();
    assert.deepEqual(runtime.statusCalls, []);
});

test("narrative headings stay Thought when the session never started an agent turn", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    assert.equal(thoughtRows(runtime).length, 1);
    assert.match(thoughtRows(runtime)[0]!, /Thought for 1\.0s/);
});

/** Pi puts a one-row gap above every user message after the first entry. */
const sendMessage = (runtime: TurnFixture, text: string) => {
    runtime.chat.addChild(new Spacer(1));
    runtime.chat.addChild(new UserMessageComponent(text, getMarkdownTheme()));
};
const rowOf = (rows: readonly string[], text: string) => {
    const at = rows.findIndex((row) => row.includes(text));
    assert.ok(at >= 0, rows.join("\n"));
    return at;
};

test("narrative joins a message sent mid-turn to the turn, under one heading and one trace", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan one", command: "a", elapsed: 1000 });
    sendMessage(runtime, "steer it");
    addStep(runtime, clock, { thought: "plan two", command: "b", elapsed: 1000 });
    addAssistant(runtime, turnMessage([{ type: "text", text: "All done." }], "stop"));
    runtime.emit("agent_end", {});

    const rows = chatRows(runtime);
    const at = rowOf(rows, "steer it");
    assert.match(rows[at]!, /^ ├─ YOU ❯ steer it/);
    assert.match(rows[at - 1]!, /^ │ *$/, "the rail runs through Pi's gap");
    assert.equal(thoughtRows(runtime).length, 1, rows.join("\n"));
    assert.ok(
        rows.some((row) => /╰─.* 2 calls/.test(row)),
        rows.join("\n"),
    );
});

for (const stopReason of ["stop", "aborted", "error"]) {
    test(`narrative opens a new turn for a message after a message ending in ${stopReason}`, (t) => {
        const runtime = fixture(t, "narrative");
        const clock = turnClock(t);
        addStep(runtime, clock, { thought: "first turn", command: "a", elapsed: 1000 });
        addAssistant(
            runtime,
            turnMessage(
                stopReason === "stop"
                    ? [{ type: "text", text: "All done." }]
                    : [toolCallBlock("cut-call", "never")],
                stopReason,
            ),
        );
        sendMessage(runtime, "next question");
        addStep(runtime, clock, { thought: "second turn", command: "b", elapsed: 1000 });

        const rows = chatRows(runtime);
        const at = rowOf(rows, "next question");
        assert.match(rows[at]!, /^ ╭─ YOU ❯ next question/);
        assert.equal(rows[at - 1], "", "Pi's gap stays blank");
        assert.match(rows[at + 1]!, /^ │ *$/, "the rail replaces the blank row under the message");
        assert.equal(thoughtRows(runtime).length, 2, rows.join("\n"));
    });
}

test("a joined message starts anew outside narrative display and joins again on return", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "plan one", command: "a", elapsed: 1000 });
    sendMessage(runtime, "steer it");
    addStep(runtime, clock, { thought: "plan two", command: "b", elapsed: 1000 });
    const show = (mode: "on" | "narrative") => {
        setConfig({ ...config, mode });
        runtime.mounted.update();
        const rows = chatRows(runtime);
        const at = rowOf(rows, "steer it");
        return [rows[at - 1]!.trimEnd(), rows[at]!.slice(0, " ├─ YOU ❯".length)];
    };

    assert.deepEqual(show("narrative"), [" │", " ├─ YOU ❯"]);
    assert.deepEqual(show("on"), ["", " ╭─ YOU ❯"]);
    assert.deepEqual(show("narrative"), [" │", " ├─ YOU ❯"]);
});

test("narrative closes a turn on an assistant message that calls no tool and heads the next turn anew", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "first turn", command: "a", elapsed: 1000 });
    const closing = turnMessage(
        [
            { type: "thinking", thinking: "wrapping up" },
            { type: "text", text: "All done." },
        ],
        "stop",
    );
    addAssistant(runtime, closing);
    settleThinking(runtime, clock, closing, 500);
    addStep(runtime, clock, { thought: "second turn", command: "b", elapsed: 1000 });
    // The closing message still belongs to the first turn, so only the next turn adds a heading.
    const rows = chatRows(runtime);
    assert.equal(thoughtRows(runtime).length, 2, rows.join("\n"));
    assert.match(thoughtRows(runtime)[0]!, /Thought for 1\.5s/, "the first turn sums its runs");
});

test("narrative leaves no extra row where a later thought folded", (t) => {
    const clock = turnClock(t);
    // The same turn, whose later message thinks nothing, is the row-for-row reference.
    const reference = fixture(t, "narrative");
    addStep(reference, clock, { thought: "plan one", command: "a", elapsed: 1000 });
    addStep(reference, clock, { thought: "", command: "b", elapsed: 1000 });
    const expected = chatRows(reference);
    reference.mounted.dispose();

    const folded = fixture(t, "narrative");
    addStep(folded, clock, { thought: "plan one", command: "a", elapsed: 1000 });
    addStep(folded, clock, { thought: "plan two", command: "b", elapsed: 1000 });
    const actual = chatRows(folded);
    assert.equal(actual.length, expected.length, actual.join("\n"));
    // Only the heading's duration differs, as the later thought adds to the turn's time.
    const plain = (row: string) => row.replace(/Thought for [\d.]+s/, "Thought");
    assert.deepEqual(actual.map(plain), expected.map(plain));
});

test("narrative joins calls added after a wordless message to the previous digest on both paths", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "plan one", command: "a", elapsed: 1000 });
    addStep(runtime, clock, { thought: "plan two", command: "b", elapsed: 1000 });
    addStep(runtime, clock, { thought: "plan three", command: "c", elapsed: 1000 });
    const live = chatRows(runtime);
    assert.equal(digestRows(runtime).length, 1, "incremental addChild path");
    assert.match(digestRows(runtime)[0]!, /Ran 3 commands/);
    runtime.emit("session_tree", {});
    const regrouped = chatRows(runtime);
    assert.deepEqual(regrouped, live, "regrouping yields the same rows");
    assert.equal(digestRows(runtime).length, 1);
});

test("keeps one Thinking heading per message across a multi-message turn", (t) => {
    const runtime = fixture(t);
    const clock = turnClock(t);
    for (const name of ["one", "two", "three"])
        addStep(runtime, clock, { thought: `plan ${name}`, command: name, elapsed: 1000 });
    const actual = chatRows(runtime).filter((row) => /\bThinking\b/.test(row));
    assert.equal(actual.length, 3, chatRows(runtime).join("\n"));
    assert.equal(thoughtRows(runtime).length, 0);
});

// ---------------------------------------------------------------------------------------------
// Notices on the narrative spine
// ---------------------------------------------------------------------------------------------
const noticeMessage = (customType = "notice") =>
    ({
        role: "custom",
        customType,
        content: "notice text",
        display: true,
        timestamp: 1,
    }) as ConstructorParameters<typeof CustomMessageComponent>[0];
const assistantOf = (content: TurnBlock[], stopReason = "toolUse") =>
    new AssistantMessageComponent(turnMessage(content, stopReason), true, getMarkdownTheme());
const callingContent = (): TurnBlock[] => [
    { type: "thinking", thinking: "plan" },
    toolCallBlock("call-x", "echo x"),
];

test("a notice that arrives while the turn is open continues the turn, and one after it closed does not", (t) => {
    fixture(t, "narrative");
    const tracker = new SpineTracker();
    const container = new Container();
    const open = new CustomMessageComponent(noticeMessage());
    const closed = new CustomMessageComponent(noticeMessage());
    const afterUser = new CustomMessageComponent(noticeMessage());
    container.children = [
        assistantOf(callingContent()),
        open,
        assistantOf([{ type: "text", text: "done" }], "stop"),
        closed,
        new UserMessageComponent("next", getMarkdownTheme()),
        afterUser,
    ];
    tracker.sync(container, () => false);
    assert.equal(tracker.role(open).continued, true);
    assert.equal(tracker.role(closed).continued, false);
    assert.equal(tracker.role(afterUser).continued, false);
});

test("a notice after a tool card that is still in the turn continues it", (t) => {
    const runtime = fixture(t, "narrative");
    const tracker = new SpineTracker();
    const container = new Container();
    const card = runtime.add("read", { path: "a.ts" }, undefined, false);
    runtime.chat.removeChild(card);
    const notice = new CustomMessageComponent(noticeMessage());
    container.children = [card, notice];
    tracker.sync(container, () => false);
    assert.equal(tracker.role(notice).continued, true);
});

test("a notice between two messages of a turn leaves the turn's lead in place", (t) => {
    fixture(t, "narrative");
    const calling = () => assistantOf(callingContent());
    const withNotice = new SpineTracker();
    const firstA = calling();
    const secondA = calling();
    const containerA = new Container();
    containerA.children = [firstA, new CustomMessageComponent(noticeMessage()), secondA];
    withNotice.follow(containerA, () => false);
    // Anything else between the messages ends the turn's lead.
    const withText = new SpineTracker();
    const firstB = calling();
    const secondB = calling();
    const containerB = new Container();
    containerB.children = [firstB, new Text("other", 0, 0), secondB];
    withText.follow(containerB, () => false);
    // A message's lead is the one its turn carried in, so the second message names the first.
    assert.equal(withNotice.lead(secondA)?.assistant, firstA);
    assert.equal(withText.lead(secondB), undefined);
});

test("following a container records where every child sits, not only assistant messages", (t) => {
    fixture(t, "narrative");
    const tracker = new SpineTracker();
    const container = new Container();
    const notice = new CustomMessageComponent(noticeMessage());
    const other = new Text("other", 0, 0);
    container.children = [assistantOf(callingContent()), notice, other];
    tracker.follow(container, () => false);
    assert.deepEqual(tracker.place(notice), { parent: container, index: 1 });
    assert.deepEqual(tracker.place(other), { parent: container, index: 2 });
});

const editCallBlock = (id: string, path: string): TurnBlock => ({
    type: "toolCall",
    id,
    name: "edit",
    arguments: { path },
});
const published = () => luneThemeRenderer()!;
const TOLD = { verb: "Finished", one: "shell" } as const;
/** A custom message whose renderer draws the activity as Core Theme's own card, as a Lune notice does. */
const addNotice = (
    runtime: TurnFixture,
    entries: string[] = ["npm test"],
    id?: string,
    status: "done" | "failed" = "done",
) => {
    const activity = {
        title: "notice",
        told: TOLD,
        entries: entries.map((summary) => ({
            id,
            name: "bash",
            status,
            summary,
        })),
    };
    const message = noticeMessage();
    const component = new CustomMessageComponent(message, (_message, options) =>
        published().renderActivity(
            activity,
            { expanded: options.expanded, key: message },
            runtime.theme,
        ),
    );
    runtime.chat.addChild(component);
    return component;
};
/** An assistant message calling an edit, then the card Pi mounts for that call. */
const addEditTurn = (runtime: TurnFixture, clock: ReturnType<typeof turnClock>, path: string) => {
    const message = turnMessage([
        { type: "thinking", thinking: "plan" },
        editCallBlock(`edit-${turnStamp}`, path),
    ]);
    addAssistant(runtime, message);
    settleThinking(runtime, clock, message, 500);
};

test("a thought that does not open its turn keeps its own mark as the node", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    const opening = turnMessage([
        { type: "text", text: "Looking." },
        toolCallBlock("call-opening", "a"),
    ]);
    addAssistant(runtime, opening);
    runtime.add("bash", { command: "a" }, undefined, false);
    addStep(runtime, clock, { thought: "next plan", command: "b", elapsed: 1000 });
    const rows = thoughtRows(runtime);
    assert.equal(rows.length, 1, chatRows(runtime).join("\n"));
    assert.match(rows[0]!, /^ ✻ Thought for 1\.0s {2,}next plan\b/);
});

test("a notice told on the spine continues its turn as one ledger row with no gap above it", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    const before = chatRows(runtime).length;
    addNotice(runtime);
    const rows = chatRows(runtime);
    const added = rows.slice(before);
    assert.equal(added.length, 1, rows.join("\n"));
    assert.ok(added[0]!.includes(TOLD.verb), added[0]);
    assert.ok(added[0]!.startsWith(` ● ${TOLD.verb} 1 ${TOLD.one}`), added[0]);
});

test("a notice after the turn closed keeps a blank gap above it and no rail", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    addAssistant(runtime, turnMessage([{ type: "text", text: "All done." }], "stop"));
    const before = chatRows(runtime).length;
    addNotice(runtime);
    const added = chatRows(runtime).slice(before);
    assert.equal(added.length, 2, added.join("\n"));
    assert.equal(added[0]!.trim(), "");
    assert.ok(added[1]!.includes(TOLD.verb), added[1]);
    assert.ok(added[1]!.startsWith(` ● ${TOLD.verb}`), added[1]);
    assert.doesNotMatch(added.join("\n"), /[│╭╰]/);
});

/** The whole transcript, without disclosure hints or the width of gaps and rules. */
const spineRows = (runtime: TurnFixture) =>
    trimmed(runtime).map((row) =>
        row
            .replace(` ${SHOW_MORE}`, "")
            .trimEnd()
            .replace(/ {2,}/g, "  ")
            .replace(/─{4,}/g, "────"),
    );
/** A turn that worked and replied, so a notice added next arrives after it closed. */
const closedTurn = (t: TestContext) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    addAssistant(runtime, turnMessage([{ type: "text", text: "All done." }], "stop"));
    return { runtime, clock };
};
const addReply = (runtime: TurnFixture) =>
    addAssistant(runtime, turnMessage([{ type: "text", text: "Fine." }], "stop"));
const TOLD_ROW = " ● Finished 1 shell  npm test";
const WORKED_ROWS = ["", " ◐ Thought for 1.0s  plan", " ● Ran 1 command  a"];
const CLOSED_ROWS = [...WORKED_ROWS, " ╰─━──── 1 call", "  All done."];
/** The same turn once it goes on: its reply stands on the rail and no closing row is left above. */
const REOPENED_ROWS = [...WORKED_ROWS, " │", " │ All done.", " │"];

test("a notice the agent answers reopens the closed turn, which only the last reply closes", async (t) => {
    const cases: {
        name: string;
        notices?: string[];
        follow: (turn: ReturnType<typeof closedTurn>) => void;
        expected: string[];
    }[] = [
        {
            name: "with a thought and a call",
            follow: ({ runtime, clock }) => {
                addStep(runtime, clock, { thought: "look", command: "b", elapsed: 900 });
                addReply(runtime);
            },
            expected: [
                TOLD_ROW,
                " │",
                " ✻ Thought for 0.9s  look",
                " ● Ran 1 command  b",
                " ╰─━━──── 2 calls",
                "  Fine.",
            ],
        },
        {
            name: "with text only",
            follow: ({ runtime }) => void addReply(runtime),
            expected: [TOLD_ROW, " ╰─━──── 1 call", "  Fine."],
        },
        {
            name: "with a message that only calls a tool",
            follow: ({ runtime }) => {
                addCalling(runtime, ["bash"]);
                runtime.add("bash", { command: "b" }, undefined, false);
                addReply(runtime);
            },
            expected: [TOLD_ROW, " ● Ran 1 command  b", " ╰─━━──── 2 calls", "  Fine."],
        },
        {
            name: "for several notices at once",
            notices: ["npm test", "npm run lint"],
            follow: ({ runtime }) => void addReply(runtime),
            expected: [TOLD_ROW, " ● Finished 1 shell  npm run lint", " ╰─━──── 1 call", "  Fine."],
        },
    ];
    for (const { name, notices = ["npm test"], follow, expected } of cases)
        await t.test(name, (t) => {
            const turn = closedTurn(t);
            for (const entry of notices) addNotice(turn.runtime, [entry]);
            // Rendered before the answer, as on screen, so the closed turn has to be redrawn.
            spineRows(turn.runtime);
            follow(turn);
            const actual = spineRows(turn.runtime);
            assert.deepEqual(actual, [...REOPENED_ROWS, ...expected]);
        });
});

for (const entries of [["npm test"], ["npm test", "npm run lint"]]) {
    test(`${entries.length} unanswered notice(s) leave the closed turn as it was`, (t) => {
        const { runtime } = closedTurn(t);
        for (const entry of entries) addNotice(runtime, [entry]);
        const actual = spineRows(runtime);
        assert.deepEqual(actual.slice(0, CLOSED_ROWS.length), CLOSED_ROWS);
        const below = actual.slice(CLOSED_ROWS.length).filter((row) => row !== "");
        const expected = entries.map((entry) => ` ● Finished 1 shell  ${entry}`);
        assert.deepEqual(below, expected);
    });
}

for (const stopReason of ["aborted", "error"]) {
    test(`a turn cut off by "${stopReason}" goes on when a notice wakes the agent`, (t) => {
        const runtime = fixture(t, "narrative");
        const clock = turnClock(t);
        addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
        addAssistant(runtime, turnMessage([{ type: "text", text: "Partial" }], stopReason));
        addNotice(runtime);
        addStep(runtime, clock, { thought: "look", command: "b", elapsed: 900 });
        addReply(runtime);
        const actual = spineRows(runtime);
        assert.doesNotMatch(actual.join("\n"), /╭─●/);
        const notice = actual.indexOf(TOLD_ROW);
        assert.equal(actual[notice - 1], " │", actual.join("\n"));
        const expected = [
            TOLD_ROW,
            " │",
            " ✻ Thought for 0.9s  look",
            " ● Ran 1 command  b",
            " ╰─━━──── 2 calls",
            "  Fine.",
        ];
        assert.deepEqual(actual.slice(notice), expected);
        assert.equal(footRows(actual).length, 1, actual.join("\n"));
    });
}

test("a second notice the agent answers reopens the turn again", (t) => {
    const { runtime } = closedTurn(t);
    addNotice(runtime);
    addReply(runtime);
    addNotice(runtime, ["npm run lint"]);
    addReply(runtime);
    const actual = spineRows(runtime);
    const expected = [
        ...REOPENED_ROWS,
        TOLD_ROW,
        " │",
        " │ Fine.",
        " │",
        " ● Finished 1 shell  npm run lint",
        " ╰─━──── 1 call",
        "  Fine.",
    ];
    assert.deepEqual(actual, expected);
});

test("a reopened turn counts its working time without the wait for the notice", (t) => {
    const runtime = fixture(t, "narrative");
    addUser(runtime);
    const opening = addCalling(runtime, ["bash"]);
    runtime.add("bash", { command: "a" }, undefined, false);
    /** A reply `at` ms after the turn opened, which took a second to write. */
    const replyAt = (at: number) => {
        const reply = replyTo(opening);
        reply.timestamp = opening.timestamp + at;
        reply.durationMs = 1000;
        return addAssistant(runtime, reply);
    };
    replyAt(3000);
    addNotice(runtime);
    replyAt(60_000);
    const actual = footRows(spineRows(runtime));
    // Four seconds up to the first reply and one for the second.
    const expected = [" ╰─━──── 1 call · 5.0s"];
    assert.deepEqual(actual, expected);
});

for (const status of ["failed", "done"] as const) {
    for (const source of ["a background shell", "an agent with its own id"] as const) {
        test(`a notice reporting ${source} ${status} after the reply ${status === "failed" ? "marks" : "leaves"} the call that started it`, (t) => {
            const runtime = fixture(t, "narrative");
            t.after(
                registerToolPresenters({
                    lune_spawn: {
                        version: 1,
                        presentHeading: () => ({
                            summary: "review",
                            subjects: [{ id: "agent-1", label: "review" }],
                        }),
                    },
                }),
            );
            addUser(runtime);
            const shell = source === "a background shell";
            const name = shell ? "bash" : "lune_spawn";
            const opening = addCalling(runtime, [name]);
            const args = shell ? { command: "sleep 9", mode: "background" } : {};
            const card = runtime.add(name, args, undefined, false);
            const { toolCallId } = card as unknown as { toolCallId: string };
            addAssistant(runtime, replyTo(opening));
            addNotice(runtime, [""], shell ? toolCallId : "agent-1", status);
            addReply(runtime);
            const actual = footRows(spineRows(runtime));
            const told = status === "failed" ? "1 call · 1 failed" : "1 call";
            assert.deepEqual(actual, [` ╰─━──── ${told}`]);
        });
    }
}

test("an answer record settles the waiting call that asked the same question", (t) => {
    const runtime = fixture(t, "narrative");
    t.after(
        registerToolPresenters({
            ask_user_questions: {
                version: 1,
                presentHeading: () => ({
                    stage: "agent",
                    summary: "Storage · Auth",
                    status: "waiting",
                    detail: "2 waiting · /question",
                    detailTone: "warning",
                    subjects: [
                        {
                            id: "abcd",
                            label: "Storage · Auth",
                            status: "waiting",
                            detail: "2 waiting · /question",
                        },
                    ],
                }),
            },
        }),
    );
    addUser(runtime);
    addCalling(runtime, ["ask_user_questions"]);
    runtime.add("ask_user_questions", { questions: [] }, undefined, false);
    const waiting = spineRows(runtime).join("\n");
    assert.match(waiting, /Asking 1 question/);
    assert.match(waiting, /waiting · \/question/);

    const message = noticeMessage();
    const record: LuneRecord = {
        title: "Questions answered",
        stage: "agent",
        status: "done",
        summary: "Storage · Auth",
        detail: "2/2 answered",
        detailTone: "success",
        subjects: [
            {
                id: "abcd",
                label: "Storage · Auth",
                status: "done",
                detail: "2/2 answered",
            },
        ],
        blocks: [{ kind: "qa", items: [] }],
    };
    const card = new CustomMessageComponent(
        message,
        (_message, options) =>
            new ThemedCard("renderRecord", () => record, {
                expanded: options.expanded,
                key: message,
                theme: runtime.theme,
                plain: new Text("Questions answered", 0, 0),
            }),
    );
    runtime.chat.addChild(card);

    const rows = spineRows(runtime);
    const transcript = rows.join("\n");
    assert.doesNotMatch(transcript, /Asking/);
    assert.doesNotMatch(transcript, /waiting · \/question/);
    const settled = rows.find((row) => /Asked 1 question/.test(row));
    assert.ok(settled, transcript);
    assert.match(settled, /2\/2 answered/);
});

test("a notice with no turn to go on with starts its own spine", async (t) => {
    const cases: { name: string; before: (runtime: TurnFixture) => void }[] = [
        { name: "first in the session", before: () => {} },
        {
            name: "after a voice closed the work",
            before: (runtime) => {
                addCalling(runtime, ["bash"]);
                runtime.add("bash", { command: "a" }, undefined, false);
                addVoice(runtime, WAITING);
            },
        },
    ];
    for (const { name, before } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            before(runtime);
            const above = spineRows(runtime);
            addNotice(runtime);
            addStep(runtime, clock, { thought: "look", command: "b", elapsed: 900 });
            addReply(runtime);
            const actual = spineRows(runtime);
            const expected = [
                ...above,
                "",
                " ╭─● Finished 1 shell  npm test",
                " │",
                " ◐ Thought for 0.9s  look",
                " ● Ran 1 command  b",
                " ╰─━──── 1 call",
                "  Fine.",
            ];
            assert.deepEqual(actual, expected);
        });
});

test("a notice right under a user message carries its rail into the reply", (t) => {
    const { runtime } = closedTurn(t);
    addUser(runtime);
    addNotice(runtime);
    addReply(runtime);
    const actual = spineRows(runtime);
    const asked = actual.findIndex((row) => row.startsWith(" ╭─ YOU"));
    assert.ok(asked >= 0, actual.join("\n"));
    const expected = [TOLD_ROW, " │", " ◐ Fine."];
    assert.deepEqual(actual.slice(asked + 1), expected);
});

test("an open notice in a reopened turn hangs its box from the rail", (t) => {
    const { runtime } = closedTurn(t);
    const notice = addNotice(runtime);
    clickLabel(notice, SHOW_MORE);
    const alone = spineRows(runtime).slice(CLOSED_ROWS.length + 1);
    assert.ok(alone.length > 1, "the box is open");
    for (const row of alone) assert.match(row, /^│ /);

    addReply(runtime);
    const actual = spineRows(runtime);
    const box = actual.slice(REOPENED_ROWS.length, -2);
    assert.equal(box.length, alone.length, actual.join("\n"));
    for (const row of box) assert.match(row, /^ │ │ /);
    assert.deepEqual(actual.slice(-2), [" ╰─━──── 1 call", "  Fine."]);
});

test("an open notice that starts its own spine turns its box into the rail", (t) => {
    const runtime = fixture(t, "narrative");
    const notice = addNotice(runtime);
    clickLabel(notice, SHOW_MORE);
    addReply(runtime);
    const actual = spineRows(runtime);
    const box = actual.slice(
        actual.findIndex((row) => row !== ""),
        actual.indexOf(" ◐ Fine."),
    );
    assert.match(box[0]!, /^ ╭ │ /);
    for (const row of box.slice(1, -1)) assert.match(row, /^ │ │ /);
    assert.equal(box.at(-1), " │", actual.join("\n"));
});

test("a notice followed by a new user message leaves the closed turn as it was", (t) => {
    const { runtime } = closedTurn(t);
    addNotice(runtime);
    addUser(runtime);
    const actual = spineRows(runtime);
    const asked = actual.findIndex((row) => row.startsWith(" ╭─ YOU"));
    assert.ok(asked >= 0, actual.join("\n"));
    const above = actual.slice(0, asked);
    while (above.at(-1) === "") above.pop();
    assert.deepEqual(above, [...CLOSED_ROWS, "", TOLD_ROW]);
});

/** Two commands with a notice between them, all inside one open turn. */
const noticeRound = (t: TestContext) => {
    const runtime = fixture(t, "narrative");
    const first = runtime.add("bash", { command: "echo one" });
    const notice = addNotice(runtime);
    const second = runtime.add("bash", { command: "echo two" }, undefined, false);
    return { runtime, first, notice, second, group: runtime.target(second) };
};

test("a notice between calls is told among the round's rows and draws nothing itself", (t) => {
    const { runtime, first, notice, group } = noticeRound(t);
    assert.equal(runtime.target(first), group, "The notice does not split the round");
    const rows = lines(group);
    assert.equal(rows.length, 2, rows.join("\n"));
    assert.match(rows[0]!, /● Ran 2 commands {2,}echo one, echo two +\[\+\] more$/);
    assert.match(rows[1]!, /● Finished 1 shell {2,}npm test$/);
    assert.deepEqual(lines(notice), []);
});

test("a listed round opens a notice in its place and closes it on its own", (t) => {
    const { group, notice } = noticeRound(t);
    clickLabel(group, SHOW_MORE);
    const listed = lines(group);
    assert.equal(listed.length, 3, listed.join("\n"));
    assert.match(listed[0]!, /● Ran 1 command {2,}echo one +\[-\] less$/);
    assert.match(listed[1]!, /● Finished 1 shell {2,}npm test +\[\+\] more$/);
    assert.match(listed[2]!, /● Ran 1 command {2,}echo two$/);

    click(group, 1, listed[1]!.indexOf(SHOW_MORE));
    const opened = lines(group);
    assert.ok(opened.length > listed.length, opened.join("\n"));
    assert.equal(opened[0], listed[0], "The list stays open");
    assert.equal(opened.at(-1), listed[2], "The box sits between its neighbours");
    assert.deepEqual(lines(notice), [], "The box is not drawn a second time");

    // The open list's own hint is the first [-] less; the box's follows it.
    const close = opened.findIndex((row, index) => index > 0 && row.includes(SHOW_LESS));
    click(group, close, opened[close]!.indexOf(SHOW_LESS));
    assert.deepEqual(lines(group), listed);
});

test("a notice left open keeps its box below the collapsed round", (t) => {
    const { group, notice } = noticeRound(t);
    clickLabel(group, SHOW_MORE);
    click(group, 1, lines(group)[1]!.indexOf(SHOW_MORE));
    clickLabel(group, SHOW_LESS);
    const rows = lines(group);
    assert.match(rows[0]!, MORE);
    assert.match(rows[1]!, /● Finished 1 shell {2,}npm test$/);
    assert.match(output(notice), LESS, "The open box is drawn by the notice itself");
});

test("Pi's host expansion draws a notice between the cards at its place in time", (t) => {
    const { runtime, group, notice } = noticeRound(t);
    const collapsed = lines(group);
    hostExpand(runtime, true);
    const rows = lines(group);
    const one = rows.findIndex((row) => row.includes("echo one"));
    const two = rows.findLastIndex((row) => row.includes("echo two"));
    const told = rows.findIndex((row) => /Finished|notice/.test(row));
    assert.ok(one >= 0 && told > one && told < two, rows.join("\n"));
    assert.deepEqual(lines(notice), []);
    hostExpand(runtime, false);
    assert.deepEqual(lines(group), collapsed);
});

test("disposing the renderer puts a round's calls and notices back in their order", (t) => {
    const { runtime, first, notice, second } = noticeRound(t);
    runtime.mounted.dispose();
    const actual = runtime.chat.children.filter(
        (child) => child === first || child === notice || child === second,
    );
    assert.deepEqual(actual, [first, notice, second]);
});

test("a notice about a background call joins it as one shell under the call's name", (t) => {
    const runtime = fixture(t, "narrative");
    const card = runtime.add("bash", { command: "sleep 9", mode: "background" });
    const { toolCallId } = card as unknown as { toolCallId: string };
    addNotice(runtime, [""], toolCallId);
    const rows = lines(runtime.target(card));
    assert.equal(rows.length, 1, rows.join("\n"));
    assert.match(rows[0]!, /● Ran 1 shell {2,}sleep 9/);
});

test("a notice outside narrative mode keeps Pi's leading gap and its heading card", (t) => {
    const runtime = fixture(t, "on");
    const notice = addNotice(runtime);
    const rows = lines(notice);
    assert.equal(rows[0]!.trim(), "");
    assert.match(rows[1]!, /notice/);
});

test("disposing the host restores the notice render and the tool mouse handler it patched", (t) => {
    const toolMouse = ToolExecutionComponent.prototype.handleMouse;
    const toolRender = ToolExecutionComponent.prototype.render;
    const noticeRender = CustomMessageComponent.prototype.render;
    const ownedBefore = Object.hasOwn(CustomMessageComponent.prototype, "render");
    const runtime = fixture(t, "narrative");
    assert.notEqual(CustomMessageComponent.prototype.render, noticeRender, "mount patches it");
    assert.notEqual(ToolExecutionComponent.prototype.handleMouse, toolMouse);

    runtime.mounted.dispose();

    assert.equal(CustomMessageComponent.prototype.render, noticeRender);
    assert.equal(Object.hasOwn(CustomMessageComponent.prototype, "render"), ownedBefore);
    assert.equal(ToolExecutionComponent.prototype.handleMouse, toolMouse);
    assert.equal(ToolExecutionComponent.prototype.render, toolRender);
});

test("a narrative edit card continuing a turn drops its leading blank row and still takes clicks", (t) => {
    const runtime = fixture(t, "narrative");
    setConfig({ ...config, expandedPreviewMaxLines: PREVIEW });
    const clock = turnClock(t);
    addEditTurn(runtime, clock, "src/a.ts");
    const card = runtime.add("edit", { path: "src/a.ts" }, editResult(12, 1), false);

    const rows = lines(card);
    assert.match(rows[0]!, /Update\(src\/a\.ts\)/, "the heading is the first row");
    clickLabel(card, SHOW_MORE);
    assert.match(lines(card)[0]!, LESS, "the click reached the heading's row");
});

test("a narrative edit card outside a turn keeps Pi's leading blank row", (t) => {
    const runtime = fixture(t, "narrative");
    const alone = runtime.add("edit", { path: "src/a.ts" }, editResult(12, 1), false);
    assert.equal(lines(alone)[0]!.trim(), "");
});

test("a narrative edit card leads a round, so one rail row separates it from the prose before it", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    const message = turnMessage([
        { type: "thinking", thinking: "plan" },
        { type: "text", text: "Starting now." },
        editCallBlock("edit-1", "src/a.ts"),
    ]);
    addAssistant(runtime, message);
    settleThinking(runtime, clock, message, 1000);
    runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const rows = chatRows(runtime);
    const prose = rows.findIndex((row) => row.includes("Starting now."));
    const heading = rows.findIndex((row) => row.includes("Update(src/a.ts)"));
    assert.ok(prose >= 0 && heading > prose, rows.join("\n"));
    assert.equal(heading - prose, 2, rows.join("\n"));
    assert.ok(rows[prose + 1]!.trim().length <= 2, rows.join("\n"));
});

const nonBlank = (component: Component) => lines(component).filter((row) => row.trim() !== "");

test("a narrative edit of the file the card before it changed hangs one follow row instead of a new heading", (t) => {
    const runtime = fixture(t, "narrative");
    const first = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const second = runtime.add("edit", { path: "src/a.ts" }, editResult(5, 0), false);
    assert.match(nonBlank(first)[0]!, /Update\(src\/a\.ts\)/);
    const rows = nonBlank(second);
    assert.equal(rows.length, 1, rows.join("\n"));
    assert.doesNotMatch(rows[0]!, /Update\(/);
    assert.ok(rows[0]!.includes(`${CHANGE_ROW}Added 5 lines`), rows[0]);
    assert.match(rows[0]!, MORE);
});

const OK = { content: [{ type: "text" as const, text: "ok" }], details: undefined };
const addWrite = (runtime: TurnFixture, path: string, lines = 3, running = false) =>
    runtime.add(
        "write",
        { path, content: Array.from({ length: lines }, (_, i) => `row ${i}`).join("\n") },
        running ? { content: [], details: undefined } : OK,
        false,
        running,
    );

test("an edit following a card with another tool keeps its own heading", (t) => {
    const runtime = fixture(t, "narrative");
    const edit = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const write = addWrite(runtime, "src/b.ts");
    assert.match(nonBlank(edit)[0]!, /Update\(src\/a\.ts\)/);
    assert.match(nonBlank(write)[0]!, /Write\(src\/b\.ts\)/);
});

test("narrative edits of different files share one heading that counts the files, with no hint on it", (t) => {
    const runtime = fixture(t, "narrative");
    const first = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const second = runtime.add("edit", { path: "src/b.ts" }, editResult(5, 0), false);
    const heading = nonBlank(first)[0]!;
    assert.ok(heading.includes(`Update(${changeFiles(2)})`), heading);
    assert.doesNotMatch(heading, MORE);
    assert.doesNotMatch(heading, /src\/a\.ts/);
    assert.doesNotMatch(output(second), /Update\(/);
});

test("each row of a multi-file run, the first card's too, names its file and carries its own hint", (t) => {
    const runtime = fixture(t, "narrative");
    const first = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const second = runtime.add("edit", { path: "src/b.ts" }, editResult(5, 0), false);
    const firstRow = nonBlank(first)[1]!;
    const secondRow = nonBlank(second)[0]!;
    assert.ok(
        firstRow.includes(`${CHANGE_ROW}Added 2 lines, removed 1 line in src/a.ts`),
        firstRow,
    );
    assert.ok(secondRow.includes(`${CHANGE_ROW}Added 5 lines in src/b.ts`), secondRow);
    assert.match(firstRow, MORE);
    assert.match(secondRow, MORE);
});

test("opening a row of a multi-file run opens only that card's diff", (t) => {
    const runtime = fixture(t, "narrative");
    setConfig({ ...config, expandedPreviewMaxLines: PREVIEW });
    const first = runtime.add("edit", { path: "src/a.ts" }, editResult(12, 1), false);
    const second = runtime.add("edit", { path: "src/b.ts" }, editResult(12, 1), false);
    clickLabel(first, SHOW_MORE);
    assert.match(output(first), /\b1 │ added 1/);
    assert.match(output(first), LESS);
    assert.doesNotMatch(output(second), /\b1 │ added 1/);
    assert.match(output(second), MORE);
});

test("writes of different files tell what each wrote under a heading that counts them", (t) => {
    const runtime = fixture(t, "narrative");
    const first = addWrite(runtime, "src/a.ts", 4);
    const second = addWrite(runtime, "src/b.ts", 2);
    assert.ok(nonBlank(first)[0]!.includes(`Write(${changeFiles(2)})`), nonBlank(first)[0]);
    assert.ok(nonBlank(first)[1]!.includes(`${CHANGE_ROW}Wrote 4 lines to src/a.ts`));
    assert.match(nonBlank(first)[1]!, MORE);
    assert.ok(nonBlank(second)[0]!.includes(`${CHANGE_ROW}Wrote 2 lines to src/b.ts`));
    assert.match(nonBlank(second)[0]!, MORE);
});

test("a multi-file edit run without stats names the file after the tool's done phrase", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const second = runtime.add("edit", { path: "src/b.ts" }, OK, false);
    const row = nonBlank(second)[0]!;
    assert.ok(row.includes(`${phrase("edit").done} src/b.ts`), row);
    assert.match(row, MORE);
});

test("a later write of another file shows what it is writing while it runs", (t) => {
    const runtime = fixture(t, "narrative");
    addWrite(runtime, "src/a.ts");
    const second = addWrite(runtime, "src/b.ts", 3, true);
    const rows = nonBlank(second);
    assert.equal(rows.length, 1, rows.join("\n"));
    assert.ok(rows[0]!.includes(`${phrase("write").live} src/b.ts`), rows[0]);
});

test("a running first card of a multi-file run shows its live row under the file count heading", (t) => {
    const runtime = fixture(t, "narrative");
    const first = addWrite(runtime, "src/a.ts", 3, true);
    addWrite(runtime, "src/b.ts");
    const rows = nonBlank(first);
    assert.ok(rows[0]!.includes(`Write(${changeFiles(2)})`), rows[0]);
    assert.ok(rows[1]!.includes(`${phrase("write").live} src/a.ts`), rows[1]);
});

test("a failed edit in a multi-file run is told with the path it failed on", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.add("edit", { path: "src/a.ts" }, editResult(1, 1), false);
    const second = runtime.add("edit", { path: "src/b.ts" }, editResult(1, 1), false);
    second.updateResult({
        content: [{ type: "text", text: "Could not find edits[0]." }],
        isError: true,
        details: undefined,
    });
    const row = nonBlank(second)[0]!;
    assert.ok(row.includes("src/b.ts: Could not find edits[0]."), row);
    assert.match(row, MORE);
});

test("a run of changes breaks on assistant prose, so each side keeps its own heading", (t) => {
    const runtime = fixture(t, "narrative");
    const first = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    addAssistant(runtime, turnMessage([{ type: "text", text: "Now the rest." }], "stop"));
    const second = runtime.add("edit", { path: "src/b.ts" }, editResult(5, 0), false);
    assert.match(nonBlank(first)[0]!, /Update\(src\/a\.ts\)/);
    assert.match(nonBlank(second)[0]!, /Update\(src\/b\.ts\)/);
});

test("a run of changes breaks on another tool between them", (t) => {
    const runtime = fixture(t, "narrative");
    const first = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    runtime.add("bash", { command: "ls" }, undefined, false);
    const second = runtime.add("edit", { path: "src/b.ts" }, editResult(5, 0), false);
    assert.match(nonBlank(first)[0]!, /Update\(src\/a\.ts\)/);
    assert.match(nonBlank(second)[0]!, /Update\(src\/b\.ts\)/);
});

test("an edit of the same file past a message that speaks keeps its own heading", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    addAssistant(runtime, turnMessage([{ type: "text", text: "Now the rest." }], "stop"));
    const second = runtime.add("edit", { path: "src/a.ts" }, editResult(5, 0), false);
    assert.match(nonBlank(second)[0]!, /Update\(src\/a\.ts\)/);
});

test("a narrative edit that continues an earlier one shows only a live row while it runs", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const second = runtime.add(
        "edit",
        { path: "src/a.ts" },
        { content: [], details: undefined },
        false,
        true,
    );
    const rows = nonBlank(second);
    assert.equal(rows.length, 1, rows.join("\n"));
    assert.ok(rows[0]!.includes(phrase("edit").live), rows[0]);
    assert.doesNotMatch(rows[0]!, /Update\(/);
});

test("a failed narrative edit tells its error without the path its heading names", (t) => {
    const runtime = fixture(t, "narrative");
    const card = runtime.add("edit", { path: "src/a.ts" }, editResult(1, 1), false);
    card.updateResult({
        content: [{ type: "text", text: "Could not find edits[2] in src/a.ts." }],
        isError: true,
        details: undefined,
    });
    const rows = nonBlank(card);
    assert.match(rows[0]!, /Update\(src\/a\.ts\)/);
    assert.ok(rows[1]!.includes("Could not find edits[2]"), rows[1]);
    assert.ok(!rows[1]!.includes("src/a.ts"), rows[1]);
});

type SwitchMode = "on" | "narrative" | "off";
const flushRefresh = () => new Promise((resolve) => setTimeout(resolve, 5));
const kinds = (runtime: TurnFixture) =>
    runtime.chat.children.map((child) => child.constructor.name);
// Durations differ between runs of the same transcript only by the clock.
const normalizedRows = (runtime: TurnFixture) =>
    chatRows(runtime).map((row) => row.replace(/\b\d+(?:\.\d+)?(?:ms|s)\b/g, "<time>"));
const SPLICED_ENTRY = "SPLICED CUSTOM ENTRY";

/** A turn of six thinking messages that each call bash, then a closing message with text. */
const playLiveTurn = (t: TestContext, mode: SwitchMode, splice = false) => {
    const runtime = fixture(t, mode as "on");
    const clock = turnClock(t);
    startTurn(runtime);
    runtime.chat.addChild(new UserMessageComponent("do the thing", getMarkdownTheme()));
    for (let index = 0; index < 6; index++) {
        const { assistant } = addStep(runtime, clock, {
            thought: `thought number ${index}\nmore detail`,
            command: `echo ${index}`,
            elapsed: 2000,
        });
        // Pi's addCustomEntryToChat splices at the streaming message without addChild.
        if (splice && index === 3)
            runtime.chat.children.splice(
                runtime.chat.children.indexOf(assistant),
                0,
                new Text(SPLICED_ENTRY, 0, 0),
            );
    }
    addAssistant(runtime, turnMessage([{ type: "text", text: "All done." }], "stop"));
    return runtime;
};

/** A resumed session: its children exist before the extension mounts. */
const playResumedTurn = async (t: TestContext, mode: SwitchMode) => {
    const runtime = fixture(t, "on");
    runtime.mounted.dispose();
    const clock = turnClock(t);
    setConfig({ ...config, mode });
    runtime.chat.addChild(new UserMessageComponent("do the thing", getMarkdownTheme()));
    for (let index = 0; index < 6; index++)
        addStep(runtime, clock, {
            thought: `thought number ${index}\nmore detail`,
            command: `echo ${index}`,
        });
    addAssistant(runtime, turnMessage([{ type: "text", text: "All done." }], "stop"));
    return { runtime, mounted: await remount(t, runtime) };
};

/** Mounts a new renderer over children that already exist, as reopening a session does. */
const remount = async (t: TestContext, runtime: TurnFixture) => {
    const listeners = new Map<string, Set<(event: never) => void>>();
    const host = createThemeRendererHost(
        {
            registerToolRenderer() {},
            on(name: string, listener: (event: never) => void) {
                const values = listeners.get(name) ?? new Set();
                values.add(listener);
                listeners.set(name, values);
                return () => values.delete(listener);
            },
        } as unknown as ExtensionAPI,
        new WriteExecutionMetadataStore(),
    );
    const mounted = host.mount(runtime.context);
    t.after(() => mounted.dispose());
    await flushRefresh();
    return mounted;
};

const switchMode = async (runtime: TurnFixture, mounted: { update(): void }, mode: SwitchMode) => {
    setConfig({ ...config, mode });
    mounted.update();
    await flushRefresh();
};

const interleaved = [
    "UserMessageComponent",
    ...Array.from({ length: 6 }, () => [
        "AssistantMessageComponent",
        "ToolExecutionComponent",
    ]).flat(),
    "AssistantMessageComponent",
];

for (const target of ["on", "off"] as const) {
    test(`a live narrative turn switched to ${target} renders like a turn that began in ${target}`, async (t) => {
        const fresh = playLiveTurn(t, target);
        await flushRefresh();
        const expectedKinds = kinds(fresh);
        const expectedRows = normalizedRows(fresh);
        // Hosts patch Pi's Container globally, so only one may be mounted at a time.
        fresh.mounted.dispose();

        const runtime = playLiveTurn(t, "narrative");
        await flushRefresh();
        assert.ok(kinds(runtime).includes("ToolGroup"), kinds(runtime).join());
        await switchMode(runtime, runtime.mounted, target);

        const actualKinds = kinds(runtime);
        const actualRows = normalizedRows(runtime);
        assert.deepEqual(actualKinds, expectedKinds);
        assert.deepEqual(actualRows, expectedRows);
        if (target === "on") assert.deepEqual(actualKinds, interleaved);
    });
}

test("a resumed narrative session switched to on restores each call after the message it followed", async (t) => {
    const fresh = await playResumedTurn(t, "on");
    const expectedKinds = kinds(fresh.runtime);
    const expectedRows = normalizedRows(fresh.runtime);
    fresh.mounted.dispose();

    const { runtime, mounted } = await playResumedTurn(t, "narrative");
    assert.ok(kinds(runtime).includes("ToolGroup"), kinds(runtime).join());
    await switchMode(runtime, mounted, "on");

    const actualKinds = kinds(runtime);
    assert.deepEqual(actualKinds, interleaved);
    assert.deepEqual(actualKinds, expectedKinds);
    assert.deepEqual(normalizedRows(runtime), expectedRows);
});

test("an entry Pi splices into a narrative turn without addChild keeps its place when switching to on", async (t) => {
    const fresh = playLiveTurn(t, "on", true);
    await flushRefresh();
    const expectedRows = normalizedRows(fresh);
    fresh.mounted.dispose();

    const runtime = playLiveTurn(t, "narrative", true);
    await flushRefresh();
    await switchMode(runtime, runtime.mounted, "on");

    const children = runtime.chat.children;
    const entry = children.findIndex(
        (child) => child instanceof Text && lines(child).join("").includes(SPLICED_ENTRY),
    );
    assert.notEqual(entry, -1);
    const actualKinds = kinds(runtime);
    const expectedKinds = [...interleaved];
    // The entry sits right before the assistant message of the fourth step.
    expectedKinds.splice(1 + 3 * 2, 0, "Text");
    assert.deepEqual(actualKinds, expectedKinds);
    assert.ok(children[entry + 1] instanceof AssistantMessageComponent);
    assert.deepEqual(normalizedRows(runtime), expectedRows);
});

test("a narrative turn re-applied as narrative, and a round trip through on, render like a fresh narrative turn", async (t) => {
    const fresh = playLiveTurn(t, "narrative");
    await flushRefresh();
    const expectedKinds = kinds(fresh);
    const expectedRows = normalizedRows(fresh);
    fresh.mounted.dispose();

    const runtime = playLiveTurn(t, "narrative");
    await flushRefresh();
    await switchMode(runtime, runtime.mounted, "narrative");
    assert.deepEqual(kinds(runtime), expectedKinds);
    assert.deepEqual(normalizedRows(runtime), expectedRows);

    await switchMode(runtime, runtime.mounted, "on");
    await switchMode(runtime, runtime.mounted, "narrative");
    assert.deepEqual(kinds(runtime), expectedKinds);
    assert.deepEqual(normalizedRows(runtime), expectedRows);
});

// ---------------------------------------------------------------------------------------------
// Narrative turns: the trace on the row that closes the spine, and the rail of an open turn
// ---------------------------------------------------------------------------------------------
const closingRows = (component: Component) =>
    lines(component).filter((row) => row.startsWith(" ╰─"));
const callBlock = (name: string): TurnBlock => ({
    type: "toolCall",
    id: `trace-${turnStamp++}`,
    name,
    arguments: {},
});
const addUser = (runtime: TurnFixture) =>
    runtime.chat.addChild(new UserMessageComponent("do the thing", getMarkdownTheme()));
/** A message that opens a turn by calling tools; its cards are added by the caller. */
const addCalling = (runtime: TurnFixture, names: string[]) => {
    const message = turnMessage(names.map((name) => callBlock(name)));
    addAssistant(runtime, message);
    return message;
};
/** The reply that closes a turn, `elapsed` ms after the message that opened it. */
const replyTo = (opening: AssistantMessage, elapsed?: number) => {
    const reply = turnMessage([{ type: "text", text: "All done." }], "stop");
    if (elapsed !== undefined) {
        reply.timestamp = opening.timestamp + elapsed - 1000;
        reply.durationMs = 1000;
    }
    return reply;
};
/** Two reads, a command that works, one that fails and two edits: 72 seconds of work. */
const traceCalls = (runtime: TurnFixture) => {
    addUser(runtime);
    const opening = addCalling(runtime, ["read", "read", "bash", "bash", "edit", "edit"]);
    runtime.add("read", { path: "a.ts" }, undefined, false);
    runtime.add("read", { path: "b.ts" }, undefined, false);
    runtime.add("bash", { command: "npm test" }, undefined, false);
    fail(runtime.add("bash", { command: "npm run lint" }, undefined, false));
    runtime.add("edit", { path: "src/a.ts" }, editResult(3, 1), false);
    runtime.add("edit", { path: "src/b.ts" }, editResult(2, 0), false);
    return replyTo(opening, 72_000);
};
const TRACE_ROW = /^ ╰─━{6}─+ 6 calls · 2 files changed \+5 -1 · 1 failed · 1m 12s$/;

test("a narrative turn's closing row traces its calls by stage and totals its work", (t) => {
    const runtime = fixture(t, "narrative");
    const reply = addAssistant(runtime, traceCalls(runtime));
    const rows = closingRows(reply);
    assert.equal(rows.length, 1, chatRows(runtime).join("\n"));
    assert.match(rows[0]!, TRACE_ROW);
    assert.equal(visibleWidth(rows[0]!), 119, "flush with the column left of the scrollbar");
    const paint = runtime.theme;
    const traced =
        stageText(paint, "read", "━━") +
        stageText(paint, "run", "━") +
        stageText(paint, "edit", "━━") +
        paint.fg("error", "━");
    assert.ok(reply.render(120).some((row) => row.includes(traced)));
});

test("a reply traces its turn once it settles live, and a reopened session tells the same line", async (t) => {
    const live = fixture(t, "narrative");
    const message = traceCalls(live);
    const reply = addAssistant(live, message);
    reply.updateContent(message, true);
    assert.deepEqual(closingRows(reply), [], "a streaming reply has not closed the turn");
    reply.updateContent(message, false);
    const expected = closingRows(reply);
    assert.match(expected[0]!, TRACE_ROW);
    live.mounted.dispose();

    const reopened = fixture(t, "on");
    reopened.mounted.dispose();
    setConfig({ ...config, mode: "narrative" });
    const restored = addAssistant(reopened, traceCalls(reopened));
    await remount(t, reopened);
    assert.deepEqual(closingRows(restored), expected);
});

test("calls a codemode script made count one by one, and its saved edits leave line counts out", (t) => {
    const runtime = fixture(t, "narrative");
    addUser(runtime);
    const opening = addCalling(runtime, ["edit", "codemode"]);
    runtime.add("edit", { path: "src/a.ts" }, editResult(3, 1), false);
    const nested = (name: string, path: string, status = "done") => ({
        id: `nested-${turnStamp++}`,
        name,
        args: { path },
        status,
    });
    const calls = [
        nested("read", "a.ts"),
        nested("read", "b.ts", "error"),
        nested("edit", "src/b.ts"),
    ];
    runtime.add(
        "codemode",
        { code: "text('script');" },
        { content: [{ type: "text", text: "done" }], details: { calls } },
        false,
    );
    const reply = addAssistant(runtime, replyTo(opening));
    assert.match(closingRows(reply)[0]!, /^ ╰─━{4}─+ 4 calls · 2 files changed · 1 failed$/);
});

for (const status of ["failed", "done"] as const) {
    test(`a later notice reporting a shell ${status} ${status === "failed" ? "marks" : "leaves"} the call that started it`, (t) => {
        const runtime = fixture(t, "narrative");
        addUser(runtime);
        const opening = addCalling(runtime, ["bash"]);
        const card = runtime.add(
            "bash",
            { command: "sleep 9", mode: "background" },
            undefined,
            false,
        );
        const { toolCallId } = card as unknown as { toolCallId: string };
        addNotice(runtime, [""], toolCallId, status);
        const reply = addAssistant(runtime, replyTo(opening));
        const actual = closingRows(reply)[0]!;
        const told = status === "failed" ? "1 call · 1 failed" : "1 call";
        assert.ok(actual.endsWith(`─ ${told}`), actual);
    });
}

test("a turn without calls closes on a plain end, apart from the work of the turn before", (t) => {
    const runtime = fixture(t, "narrative");
    addAssistant(runtime, traceCalls(runtime));
    addUser(runtime);
    const answer = turnMessage(
        [
            { type: "thinking", thinking: "easy" },
            { type: "text", text: "Yes." },
        ],
        "stop",
    );
    const reply = addAssistant(runtime, answer);
    assert.deepEqual(closingRows(reply), [" ╰─"]);
});

test("on closes a turn on a plain end, and switching to narrative traces it", async (t) => {
    const runtime = fixture(t);
    const reply = addAssistant(runtime, traceCalls(runtime));
    await flushRefresh();
    assert.deepEqual(closingRows(reply), [" ╰─"]);
    await switchMode(runtime, runtime.mounted, "narrative");
    assert.match(closingRows(reply)[0]!, TRACE_ROW, chatRows(runtime).join("\n"));
    await switchMode(runtime, runtime.mounted, "on");
    assert.deepEqual(closingRows(reply), [" ╰─"]);
});

/** A reply that follows a round of calls and is still streaming. */
const streamReply = (t: TestContext, mode: "on" | "narrative", thought: string) => {
    const runtime = fixture(t, mode);
    addUser(runtime);
    addCalling(runtime, ["bash"]);
    runtime.add("bash", { command: "a" }, undefined, false);
    const prose: TurnBlock = { type: "text", text: "Streaming words." };
    const message = turnMessage(
        thought ? [{ type: "thinking", thinking: thought }, prose] : [prose],
        "stop",
    );
    const reply = addAssistant(runtime, message);
    reply.updateContent(message, true);
    return { reply, settle: () => reply.updateContent(message, false) };
};
const proseRow = (component: Component) =>
    lines(component).find((row) => row.includes("Streaming words."))!;

for (const thought of ["", "wrap up"]) {
    const kind = thought ? "thought and prose" : "prose alone";
    test(`a streaming narrative reply of ${kind} keeps the rail until it settles without calls`, (t) => {
        const { reply, settle } = streamReply(t, "narrative", thought);
        const streaming = lines(reply);
        assert.ok(!streaming.some((row) => row.includes("╰─")), streaming.join("\n"));
        assert.equal(streaming[0]!.trimEnd(), " │", "the row above what it says");
        assert.ok(proseRow(reply).startsWith(" │ "), proseRow(reply));
        settle();
        assert.equal(closingRows(reply).length, 1, lines(reply).join("\n"));
        assert.ok(proseRow(reply).startsWith("   "), proseRow(reply));
    });
}

test("ends the rail above a reply while it is still streaming", (t) => {
    const { reply } = streamReply(t, "on", "");
    assert.deepEqual(closingRows(reply), [" ╰─"]);
    assert.ok(proseRow(reply).startsWith("   "), proseRow(reply));
});

/** A rail cell that has faded from the accent toward the border by `fade`. */
const fadedRail = (theme: Theme, fade: number, glyph = "│") =>
    ` ${theme.style(glyph, { fg: mixColors(theme.colors.accent, theme.colors.border, fade, "srgb") })} `;
/** The chat as drawn, without Pi's prompt zone marks. */
const paintedRows = (runtime: TurnFixture, width = 60) =>
    runtime.chat.render(width).map((row) => row.replace(/\x1b\]133;[ABC]\x07/g, ""));

function assertRail(rows: readonly string[], expected: readonly string[]) {
    expected.forEach((rail, index) => {
        assert.ok(rows[index]!.startsWith(rail), `row ${index}: ${JSON.stringify(rows[index])}`);
    });
}

for (const mode of ["on", "narrative"] as const) {
    test(`${mode} fades the rail beside a message and its gap, and leaves later rails plain`, (t) => {
        const runtime = fixture(t, mode);
        const clock = turnClock(t);
        const { theme } = runtime;
        sendMessage(runtime, "one\ntwo\nthree");
        addStep(runtime, clock, {
            thought: "thinky",
            prose: "looking",
            command: "a",
            elapsed: 1000,
        });

        const rows = paintedRows(runtime);
        const at = rows.findIndex((row) => stripVTControlCharacters(row).includes("YOU ❯"));
        const thought = rows.findIndex((row) => /Though|Thinking/.test(row));
        assertRail(rows.slice(at + 1), [
            fadedRail(theme, 1 / 4),
            fadedRail(theme, 2 / 4),
            fadedRail(theme, 3 / 4),
        ]);
        assert.equal(thought, at + 4, "the gap is the only row between message and reply");
        const later = rows.slice(thought + 1).filter((row) => row.includes("│"));
        assert.ok(later.length > 0);
        for (const row of later) assert.ok(row.startsWith(spineRail(theme)), JSON.stringify(row));
    });
}

test("the gap above a reply that only calls a tool continues the fade of the message", (t) => {
    const runtime = fixture(t);
    sendMessage(runtime, "one\ntwo\nthree");
    addAssistant(runtime, turnMessage([toolCallBlock("bare-call", "echo bare")]));
    runtime.add("bash", { command: "echo bare" }, undefined, false);

    const rows = paintedRows(runtime);
    const card = rows.findIndex((row) => stripVTControlCharacters(row).includes("●"));
    assertRail([rows[card - 1]!], [fadedRail(runtime.theme, 3 / 4)]);
});

test("a folded message dots the rail of its count row, and an opened one does not", (t) => {
    const runtime = fixture(t);
    const { theme } = runtime;
    const message = numberedMessage(13);
    runtime.chat.addChild(message);

    // Eight message rows and the count row.
    let rows = paintedRows(runtime);
    const folded = rows.findIndex((row) => row.includes("+5 lines"));
    assertRail(
        [rows[folded - 1]!, rows[folded]!],
        [fadedRail(theme, 7 / 10), fadedRail(theme, 8 / 10, "┊")],
    );

    hostExpand(runtime, true);
    rows = paintedRows(runtime);
    const opened = rows.findIndex((row) => row.includes("[-] less"));
    assertRail([rows[opened]!], [fadedRail(theme, 13 / 15)]);
});

test("a message joining a turn right before its closing reply leaves the ╰─ plain", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    sendMessage(runtime, "steer it");
    addAssistant(runtime, turnMessage([{ type: "text", text: "All done." }], "stop"));
    runtime.emit("agent_end", {});

    const rows = paintedRows(runtime);
    const at = rows.findIndex((row) => stripVTControlCharacters(row).includes("steer it"));
    assert.ok(rows[at]!.includes(runtime.theme.fg("accent", "├─")), JSON.stringify(rows[at]));
    assert.ok(rows[at + 1]!.startsWith(spineEnd(runtime.theme)), JSON.stringify(rows[at + 1]));
});

/** Numbers start over for the test, with real images and the given hyperlink support. */
async function imageFixture(t: TestContext, hyperlinks = false) {
    const folder = await mkdtemp(join(tmpdir(), "sent-images-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    const image = join(folder, "shot.png");
    await writeFile(image, "x");
    const previous = getCapabilities();
    setCapabilities({ ...previous, hyperlinks });
    t.after(() => setCapabilities(previous));
    sessionImages.clear();
    t.after(() => sessionImages.clear());
    return { image, runtime: fixture(t) };
}

test("a sent message names its images in the read color and links those that exist", async (t) => {
    const { image, runtime } = await imageFixture(t, true);
    const message = new UserMessageComponent(
        `${image}: explain\nand /gone/b.png, not [Image #9]`,
        getMarkdownTheme(),
    );
    runtime.chat.addChild(message);

    const raw = message.render(80).join("\n");
    const plain = lines(message, 80).join("\n");

    assert.match(plain, /\[Image #1\]: explain/);
    assert.match(plain, /and \[Image #2\], not \[Image #9\]/);
    assert.doesNotMatch(plain, /[⟦⟧\u00a0]|shot\.png/);
    const linked = hyperlink(
        stageText(runtime.theme, "read", "[Image #1]"),
        pathToFileURL(image).href,
    );
    assert.ok(raw.includes(linked), JSON.stringify(raw));
    assert.ok(raw.includes(stageText(runtime.theme, "read", "[Image #2]")));
    assert.equal(raw.split("\x1b]8;;file:").length - 1, 1, "a missing file is not linked");
});

test("a sent image is not linked on a terminal without hyperlinks", async (t) => {
    const { image, runtime } = await imageFixture(t);
    const message = new UserMessageComponent(image, getMarkdownTheme());
    runtime.chat.addChild(message);

    const raw = message.render(80).join("\n");

    assert.ok(raw.includes(stageText(runtime.theme, "read", "[Image #1]")));
    assert.ok(!raw.includes("\x1b]8;"));
});

test("an image name stays on one line at every width that has room for it", async (t) => {
    const { runtime } = await imageFixture(t);
    const message = new UserMessageComponent(
        "please look closely at /gone/a.png and tell me",
        getMarkdownTheme(),
    );
    runtime.chat.addChild(message);

    for (let width = 24; width <= 48; width++) {
        const rows = lines(message, width);
        assert.ok(
            rows.some((row) => row.includes("[Image #1]")),
            `width ${width}: ${rows.join("\n")}`,
        );
    }
});

test("tool calls name a numbered image and keep the path of one nobody sent", async (t) => {
    const { image, runtime } = await imageFixture(t);
    runtime.chat.addChild(new UserMessageComponent(image, getMarkdownTheme()));
    lines(runtime.chat);

    const actual = [
        toolBrief("read", { path: image }),
        toolSummary("read", { path: image }, process.cwd()),
        toolBrief("read", { path: "/gone/unsent.png" }),
        toolSummary("read", { path: "/gone/unsent.png" }),
    ];

    assert.deepEqual(actual, ["[Image #1]", "[Image #1]", "unsent.png", "/gone/unsent.png"]);
});

test("switching image placeholders redraws messages and tool rows already on screen", async (t) => {
    const { image, runtime } = await imageFixture(t);
    runtime.chat.addChild(new UserMessageComponent(`see ${image}`, getMarkdownTheme()));
    runtime.add("read", { path: image });
    const show = async (imagePlaceholders: boolean) => {
        setConfig({ ...config, imagePlaceholders });
        runtime.mounted.update();
        await flushRefresh();
        const rows = lines(runtime.chat, 200);
        return [
            rows.find((row) => row.includes("YOU ❯"))!,
            rows.find((row) => row.includes("● read"))!,
        ];
    };

    for (const enabled of [true, false, true]) {
        for (const row of await show(enabled)) {
            assert.equal(row.includes("[Image #1]"), enabled, row);
            assert.equal(row.includes("shot.png"), !enabled, row);
        }
    }
});

// ---------------------------------------------------------------------------------------------
// Narrative skills: rows for the reads that load them, and `/skill:name` messages
// ---------------------------------------------------------------------------------------------
const loadedSkill = (name: string, path: string, description: string) =>
    ({
        name: `skill:${name}`,
        description,
        source: "skill",
        sourceInfo: { path },
    }) as SlashCommandInfo;

test("narrative tells the reads that load skills on a row apart from the files read", (t) => {
    const runtime = fixture(t, "narrative", false, {
        commands: [loadedSkill("ship", "/skills/release/guide.md", "Ship a release")],
    });
    runtime.add("read", { path: "/skills/commit/SKILL.md" });
    runtime.add("read", { path: "a.ts" }, undefined, false);
    const last = runtime.add("read", { path: "/skills/release/guide.md" }, undefined, false);
    const group = runtime.target(last);

    const raw = group.render(120);
    const rows = raw.map(stripVTControlCharacters);
    assert.equal(rows.length, 4, rows.join("\n"));
    assert.equal(rows[0], "", "the opening skill leaves the row above it blank");
    assert.match(rows[1]!, /^ ╭─ SKILL ✦ commit, ship +\[\+\] more$/);
    assert.equal(rows[2], " │ ");
    assert.ok(raw[2]!.startsWith(fadedRail(runtime.theme, 1 / 2)), JSON.stringify(raw[2]));
    assert.match(rows[3]!, /^ ● Read 1 file {2,}a\.ts$/);

    clickLabel(group, SHOW_MORE);
    const openedRaw = group.render(120);
    const opened = openedRaw.map(stripVTControlCharacters);
    assert.equal(opened.length, 7, opened.join("\n"));
    assert.equal(opened[0], "", "the opening listed skill leaves the row above it blank");
    assert.match(opened[1]!, /^ ╭─ SKILL ✦ commit +\[-\] less$/);
    assert.equal(opened[2], " │ ");
    assert.ok(
        openedRaw[2]!.startsWith(fadedRail(runtime.theme, 1 / 2)),
        JSON.stringify(openedRaw[2]),
    );
    assert.match(opened[3]!, /^ ● Read 1 file {2,}a\.ts$/);
    assert.equal(opened[4], " │ ");
    assert.ok(
        openedRaw[4]!.startsWith(fadedRail(runtime.theme, 1 / 2)),
        JSON.stringify(openedRaw[4]),
    );
    assert.match(opened[5]!, /^ ├─ SKILL ✦ ship {2}Ship a release$/);
    assert.equal(opened[6], " │ ");
    assert.ok(
        openedRaw[6]!.startsWith(fadedRail(runtime.theme, 1 / 2)),
        JSON.stringify(openedRaw[6]),
    );

    clickLabel(group, SHOW_LESS);
    assert.deepEqual(lines(group), rows, "clicking the skill row closes the list again");
});

test("a skill row under a message branches off its spine, and codemode's skill reads count", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.chat.addChild(new UserMessageComponent("go", getMarkdownTheme()));
    const calls = [
        { id: "n0", name: "read", args: { path: "/skills/commit/SKILL.md" }, status: "done" },
        { id: "n1", name: "read", args: { path: "a.ts" }, status: "done" },
    ];
    const card = runtime.add(
        "codemode",
        { code: "text('script');" },
        { content: [{ type: "text", text: "done" }], details: { calls } },
        false,
    );
    const raw = runtime.target(card).render(120);
    const rows = raw.map(stripVTControlCharacters);
    assert.equal(rows.length, 4, rows.join("\n"));
    assert.ok(raw[0]!.startsWith(fadedRail(runtime.theme, 1 / 2)), JSON.stringify(raw[0]));
    assert.match(rows[1]!, /^ ├─ SKILL ✦ commit/);
    assert.ok(raw[2]!.startsWith(fadedRail(runtime.theme, 1 / 2)), JSON.stringify(raw[2]));
    assert.match(rows[3]!, /● Read 1 file {2,}a\.ts$/);
});

for (const phase of ["loaded", "failed", "loading"] as const) {
    test(`a ${phase} skill row pads its rail with ${phase === "loading" ? "the plain border" : "the branch fade"}`, (t) => {
        const runtime = fixture(t, "narrative");
        runtime.chat.addChild(new UserMessageComponent("go", getMarkdownTheme()));
        const card = runtime.add(
            "read",
            { path: "/skills/commit/SKILL.md" },
            undefined,
            false,
            phase === "loading",
        );
        if (phase === "failed") fail(card);

        const raw = runtime.target(card).render(120);
        const rows = raw.map(stripVTControlCharacters);
        assert.equal(rows.length, 3, rows.join("\n"));
        const pad =
            phase === "loading" ? spineRail(runtime.theme) : fadedRail(runtime.theme, 1 / 2);
        assert.ok(raw[0]!.startsWith(pad), `above: ${JSON.stringify(raw[0])}`);
        if (phase === "failed") {
            assert.match(rows[1]!, /^ ├─ SKILL ✕ commit +failed$/);
            assert.ok(raw[1]!.includes(runtime.theme.fg("accent", "├─")), raw[1]);
            assert.ok(raw[1]!.includes(runtime.theme.bold(runtime.theme.fg("error", "SKILL ✕"))));
        } else if (phase === "loading") {
            assert.match(rows[1]!, /^ ├─ SKILL ✦ commit/);
            assert.ok(raw[1]!.includes(runtime.theme.fg("border", "├─")), raw[1]);
            assert.ok(raw[1]!.includes(runtime.theme.bold(runtime.theme.fg("muted", "SKILL ✦"))));
        } else {
            assert.match(rows[1]!, /^ ├─ SKILL ✦ commit/);
        }
        assert.ok(raw[2]!.startsWith(pad), `below: ${JSON.stringify(raw[2])}`);
    });
}

test("contiguous skill rows share one padded block", (t) => {
    const runtime = fixture(t, "narrative");
    runtime.chat.addChild(new UserMessageComponent("go", getMarkdownTheme()));
    const loaded = runtime.add("read", { path: "/skills/commit/SKILL.md" }, undefined, false);
    runtime.add("read", { path: "/skills/release/SKILL.md" }, undefined, false, true);

    const raw = runtime.target(loaded).render(120);
    const rows = raw.map(stripVTControlCharacters);
    assert.equal(rows.length, 4, rows.join("\n"));
    assert.equal(rows[0], " │ ");
    assert.ok(raw[0]!.startsWith(fadedRail(runtime.theme, 1 / 2)), JSON.stringify(raw[0]));
    assert.match(rows[1]!, /^ ├─ SKILL ✦ commit/);
    assert.match(rows[2]!, /^ ├─ SKILL ✦ release/);
    assert.equal(rows[3], " │ ");
    assert.ok(raw[3]!.startsWith(spineRail(runtime.theme)), JSON.stringify(raw[3]));
});

test("skills Pi loads after the session started are recognized from the next turn", (t) => {
    const commands: SlashCommandInfo[] = [];
    const runtime = fixture(t, "narrative", false, { commands });
    const read = () =>
        lines(
            runtime.target(runtime.add("read", { path: "/skills/late.md" }, undefined, false)),
        ).join("\n");
    assert.doesNotMatch(read(), /SKILL/);

    commands.push(loadedSkill("late", "/skills/late.md", "Added by an extension"));
    startTurn(runtime);
    runtime.chat.addChild(new UserMessageComponent("again", getMarkdownTheme()));
    assert.match(read(), /SKILL ✦ late/);
});

test("a turn's trace lights a skill's call in moonlight and counts it", (t) => {
    const runtime = fixture(t, "narrative");
    addUser(runtime);
    const opening = addCalling(runtime, ["read", "read"]);
    runtime.add("read", { path: "/skills/commit/SKILL.md" }, undefined, false);
    runtime.add("read", { path: "a.ts" }, undefined, false);
    const reply = addAssistant(runtime, replyTo(opening));

    assert.match(closingRows(reply)[0]!, /^ ╰─━{2}─+ 2 calls$/);
    const paint = runtime.theme;
    const traced = paint.style("━", { fg: moonlightColor(paint) }) + stageText(paint, "read", "━");
    assert.ok(reply.render(120).some((row) => row.includes(traced)));
});

/** A `/skill:name` message as Pi mounts it: its box, then the words sent with it, if any. */
const invokeSkill = (runtime: TurnFixture, name: string, words?: string) => {
    if (runtime.chat.children.length > 0) runtime.chat.addChild(new Spacer(1));
    const skill = new SkillInvocationMessageComponent(
        {
            name,
            location: `/skills/${name}/SKILL.md`,
            content: "Follow the steps.",
            userMessage: words,
        },
        getMarkdownTheme(),
        1,
        [],
    );
    runtime.chat.addChild(skill);
    if (words) sendMessage(runtime, words);
    return skill;
};
/** The chat's rows with what is right of the text trimmed. */
const trimmedRows = (runtime: TurnFixture) => chatRows(runtime).map((row) => row.trimEnd());

test("narrative heads a turn with its /skill call and runs the words on below it", (t) => {
    sendClock(t);
    const runtime = fixture(t, "narrative");
    invokeSkill(runtime, "commit", "only the docs");

    const rows = trimmedRows(runtime).filter((row) => row !== "");
    assert.match(rows[0]!, /^ ╭─ YOU ❯ ✦ commit +14:32$/);
    assert.match(rows[1]!, /^ │ {8}only the docs$/);
    assert.equal(rows.length, 2, rows.join("\n"));
    assert.equal(chatRows(runtime).length, 2, "no blank row between, and no box");
});

test("a /skill without words is a turn of its own, apart from the next message", (t) => {
    const runtime = fixture(t, "narrative");
    invokeSkill(runtime, "commit");
    sendMessage(runtime, "unrelated");

    const rows = trimmedRows(runtime);
    assert.match(rows[0]!, /^ ╭─ YOU ❯ ✦ commit/);
    assert.match(rows[rowOf(rows, "unrelated")]!, /^ ╭─ YOU ❯ unrelated/);
});

test("a /skill sent mid-turn joins the turn, which keeps one closing trace", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    addStep(runtime, clock, { thought: "plan one", command: "a", elapsed: 1000 });
    invokeSkill(runtime, "commit", "steer it");
    addStep(runtime, clock, { thought: "plan two", command: "b", elapsed: 1000 });
    addAssistant(runtime, turnMessage([{ type: "text", text: "All done." }], "stop"));
    runtime.emit("agent_end", {});

    const rows = trimmedRows(runtime);
    const at = rowOf(rows, "✦ commit");
    assert.match(rows[at]!, /^ ├─ YOU ❯ ✦ commit/);
    assert.equal(rows[at - 1], " │", "the rail runs through Pi's gap");
    assert.match(rows[at + 1]!, /^ │ +steer it$/);
    assert.equal(thoughtRows(runtime).length, 1, rows.join("\n"));
    assert.equal(rows.filter((row) => row.startsWith(" ╰─")).length, 1, rows.join("\n"));
    assert.ok(
        rows.some((row) => /╰─.* 2 calls/.test(row)),
        rows.join("\n"),
    );
});

test("a click on a /skill name or hint, or Pi's expand toggle, opens and closes its text", (t) => {
    const runtime = fixture(t, "narrative");
    const skill = invokeSkill(runtime, "commit");
    const collapsed = lines(skill);
    assert.equal(collapsed.length, 1);
    const clickName = () => click(skill, 0, collapsed[0]!.indexOf("commit"));

    assert.equal(click(skill, 0, 100)?.handled ?? false, false);
    assert.equal(clickName()?.handled, true);
    const opened = lines(skill).map((row) => row.trimEnd());
    assert.match(opened[1]!, /^ │ +Follow the steps\.$/);
    assert.match(opened.at(-1)!, /^ │ +\[-\] less$/);
    clickName();
    assert.deepEqual(lines(skill), collapsed);

    skill.setExpanded(true);
    assert.match(output(skill), /Follow the steps\./);
    clickLabel(skill, SHOW_LESS);
    assert.deepEqual(lines(skill), collapsed);
});

test("outside narrative a /skill keeps Pi's box and blank row, and dispose unhooks it", (t) => {
    const prototype = SkillInvocationMessageComponent.prototype;
    // Private in Pi's types; the theme hooks it to note when a message was built.
    const internals = prototype as unknown as { updateDisplay: unknown };
    const hooks = () => [
        prototype.render,
        prototype.handleMouse,
        prototype.invalidate,
        internals.updateDisplay,
    ];
    const native = hooks();
    const runtime = fixture(t, "narrative");
    invokeSkill(runtime, "commit", "only the docs");
    assert.match(chatRows(runtime)[0]!, /YOU ❯ ✦ commit/);

    setConfig({ ...config, mode: "on" });
    runtime.mounted.update();
    const rows = trimmedRows(runtime);
    const box = rowOf(rows, "[skill] commit");
    const words = rowOf(rows, "only the docs");
    assert.match(rows[words]!, /^ ╭─ YOU ❯ only the docs/);
    assert.equal(rows[words - 1], "", rows.join("\n"));
    assert.ok(words - box > 2, "Pi's box padding and gap stand between");

    runtime.mounted.dispose();
    assert.deepEqual(hooks(), native);
});

// ---------------------------------------------------------------------------------------------
// Voices on the narrative spine
// ---------------------------------------------------------------------------------------------
const WATCH = { name: "WATCH", mark: "◇" } as const;
const WAITING: LuneVoice = { ...WATCH, place: "closes", status: "waiting", about: "the build" };
/** A custom message another extension tells as a voice. */
const addVoice = (runtime: TurnFixture, voice: LuneVoice) => {
    const message = noticeMessage("watch");
    const component = new CustomMessageComponent(message, (_message, options) =>
        published().renderVoice?.(
            voice,
            { expanded: options.expanded, key: message },
            runtime.theme,
        ),
    );
    runtime.chat.addChild(component);
    return component;
};
const WATCH_STEP = { verb: "Set", live: "Setting", one: "watch", many: "watches" };
/** A tool whose finished call speaks with the voice its result carries. */
const watchTool = (t: TestContext) =>
    t.after(
        registerToolPresenters({
            lune_watch: {
                version: 1,
                presentHeading: ({ args, result }) => ({
                    told: WATCH_STEP,
                    summary: String(args.label),
                    voice: (result?.details as { voice?: LuneVoice } | undefined)?.voice,
                }),
            },
        }),
    );
const watchResult = (voice?: LuneVoice) => ({
    content: [{ type: "text" as const, text: "ok" }],
    details: { voice },
});
const watch = (runtime: TurnFixture, label: string, voice?: LuneVoice) =>
    runtime.add("lune_watch", { label }, watchResult(voice), false);
/** A user message, a bash call, then a call that speaks, all inside one open turn. */
const addWatchedTurn = (t: TestContext, voice: LuneVoice) => {
    const runtime = fixture(t, "narrative");
    watchTool(t);
    addUser(runtime);
    const opening = addCalling(runtime, ["bash", "lune_watch"]);
    runtime.add("bash", { command: "npm test" }, undefined, false);
    const card = watch(runtime, "ci", voice);
    return { runtime, opening, card };
};
const trimmed = (runtime: TurnFixture) => chatRows(runtime).map((row) => row.trimEnd());
const footRows = (rows: readonly string[]) => rows.filter((row) => row.startsWith(" ╰─"));
/** Whether nothing is drawn under the one foot of the transcript. */
const assertEndsAtFoot = (rows: readonly string[]) => {
    assert.equal(footRows(rows).length, 1, rows.join("\n"));
    const foot = rows.findIndex((row) => row.startsWith(" ╰─"));
    assert.deepEqual(
        rows.slice(foot + 1).filter((row) => row !== ""),
        [],
        rows.join("\n"),
    );
    return foot;
};

test("the published renderer offers voices only while the display is narrative", async (t) => {
    const runtime = fixture(t, "narrative");
    assert.equal(typeof published().renderVoice, "function");
    for (const mode of ["on", "off"] as const) {
        await switchMode(runtime, runtime.mounted, mode);
        assert.equal(published().renderVoice, undefined, mode);
    }
    await switchMode(runtime, runtime.mounted, "narrative");
    assert.equal(typeof published().renderVoice, "function");
});

test("a voice that opens heads the work below it and one in a turn's middle joins it", (t) => {
    const runtime = fixture(t, "narrative");
    addVoice(runtime, { ...WATCH, place: "opens", text: "run the checks" });
    addCalling(runtime, ["bash"]);
    runtime.add("bash", { command: "npm test" }, undefined, false);
    addVoice(runtime, { ...WATCH, status: "noted", about: "still going" });
    runtime.add("bash", { command: "npm run lint" }, undefined, false);

    const rows = trimmed(runtime);
    const opened = rowOf(rows, "run the checks");
    assert.match(rows[opened]!, /^ ╭─ WATCH ◇ run the checks/);
    const joined = rowOf(rows, "still going");
    assert.match(rows[joined]!, /^ ├─ WATCH ◇ noted {2}still going/);
    assert.ok(opened < rowOf(rows, "npm test") && joined > rowOf(rows, "npm test"));
    assert.ok(joined < rowOf(rows, "npm run lint"), rows.join("\n"));
    assert.deepEqual(footRows(rows), []);
});

test("a finished call with a voice is told by it, between the rows of the calls around it", (t) => {
    const runtime = fixture(t, "narrative");
    watchTool(t);
    runtime.add("bash", { command: "before" });
    watch(runtime, "ci", { ...WATCH, status: "noted", items: ["first line of proof"] });
    const last = runtime.add("bash", { command: "after" }, undefined, false);

    const rows = lines(runtime.target(last)).map((row) => row.trimEnd());
    const before = rowOf(rows, "before");
    const voice = rowOf(rows, "WATCH");
    const after = rowOf(rows, "after");
    assert.ok(before < voice && voice < after, rows.join("\n"));
    assert.match(rows[voice]!, /^ ├─ WATCH ◇ noted/);
    assert.match(rows[voice + 1]!, /⎿ {2}first line of proof/);
    assert.doesNotMatch(rows.join("\n"), /watch(es)?\b.*ci|Ran 2 commands/);
});

test("refused and running calls with a voice stay steps in their owner's words", (t) => {
    const runtime = fixture(t, "narrative");
    watchTool(t);
    const voice: LuneVoice = { ...WATCH, place: "closes", status: "noted" };
    const refused = watch(runtime, "ci", voice);
    refused.updateResult({ ...watchResult(voice), isError: true });
    const running = runtime.add("lune_watch", { label: "cd" }, watchResult(voice), false, true);

    const rows = lines(runtime.target(running)).join("\n");
    assert.match(rows, /Set 1 watch\b/);
    assert.match(rows, /Setting 1 watch\b/);
    assert.doesNotMatch(rows, /WATCH ◇|╰─/);

    running.updateResult({ ...watchResult(voice), isError: false });
    const finished = lines(runtime.target(running)).join("\n");
    assert.match(finished, /✕ Set 1 watch {2,}ci/);
    assert.match(finished, /WATCH ◇ noted/);
    assert.doesNotMatch(finished, /Set(ting)? 1 watch {2,}cd/);
});

test("a closing call ends the turn with a foot counting the calls above it", (t) => {
    const { runtime } = addWatchedTurn(t, WAITING);
    const rows = trimmed(runtime);
    const voice = rowOf(rows, "WATCH");
    assert.match(rows[voice]!, /^ ├─ WATCH ◇ waiting {2}the build/);
    const foot = assertEndsAtFoot(rows);
    assert.ok(foot > voice, rows.join("\n"));
    assert.match(rows[foot]!, /^ ╰─━+─+ 2 calls$/);
});

test("the foot under a closing call tells the time the work above took", (t) => {
    const runtime = fixture(t, "narrative");
    watchTool(t);
    addUser(runtime);
    const message = turnMessage([callBlock("lune_watch")]);
    message.durationMs = 4_000;
    addAssistant(runtime, message);
    watch(runtime, "ci", WAITING);

    assert.match(footRows(trimmed(runtime))[0]!, /─ 1 call · 4\.0s$/);
});

test("the message that made the closing call, thinking included, draws nothing below the foot", (t) => {
    const runtime = fixture(t, "narrative");
    watchTool(t);
    const clock = turnClock(t);
    startTurn(runtime);
    addUser(runtime);
    addStep(runtime, clock, { thought: "first plan", command: "a", elapsed: 1000 });
    const message = turnMessage([
        { type: "thinking", thinking: "closing thought" },
        { type: "toolCall", id: "watch-call", name: "lune_watch", arguments: { label: "ci" } },
    ]);
    const assistant = addAssistant(runtime, message);
    settleThinking(runtime, clock, message, 1000);
    watch(runtime, "ci", WAITING);
    runtime.emit("agent_end", {});

    const rows = trimmed(runtime);
    assertEndsAtFoot(rows);
    assert.deepEqual(
        lines(assistant).filter((row) => row.trim() !== ""),
        [],
    );
});

test("a closing call draws no foot while the run goes on after it", (t) => {
    const runtime = fixture(t, "narrative");
    watchTool(t);
    startTurn(runtime);
    addUser(runtime);
    addCalling(runtime, ["lune_watch"]);
    watch(runtime, "ci", WAITING);
    assert.deepEqual(footRows(trimmed(runtime)), [], "the turn is still running");

    addCalling(runtime, ["bash"]);
    runtime.add("bash", { command: "carry on" }, undefined, false);
    runtime.emit("agent_end", {});
    const rows = trimmed(runtime);
    assert.ok(rowOf(rows, "WATCH") < rowOf(rows, "carry on"), rows.join("\n"));
    assert.deepEqual(footRows(rows), [], rows.join("\n"));
});

test("a closing notice ends the turn with its foot below it", (t) => {
    const runtime = fixture(t, "narrative");
    addUser(runtime);
    addCalling(runtime, ["bash"]);
    runtime.add("bash", { command: "npm test" }, undefined, false);
    addVoice(runtime, WAITING);
    const worked = trimmed(runtime);
    assert.match(worked[rowOf(worked, "WATCH")]!, /^ ├─ WATCH ◇ waiting/);
    assert.ok(assertEndsAtFoot(worked) > rowOf(worked, "WATCH"));
    assert.match(footRows(worked)[0]!, /─ 1 call$/);
});

test("a closing notice with no work above it ends the rail itself", (t) => {
    const runtime = fixture(t, "narrative");
    addUser(runtime);
    addAssistant(runtime, turnMessage([{ type: "text", text: "Partial answer" }], "aborted"));
    addVoice(runtime, { ...WATCH, place: "closes", status: "stopped" });

    const rows = trimmed(runtime);
    assert.match(rows[rowOf(rows, "WATCH")]!, /^ ╰─ WATCH ◇ stopped/);
    assertEndsAtFoot(rows);
});

test("what arrives after a closed turn starts a stretch of its own", (t) => {
    const { runtime } = addWatchedTurn(t, WAITING);
    addVoice(runtime, { ...WATCH, name: "LATER", place: "opens", text: "the build is done" });
    addCalling(runtime, ["bash"]);
    runtime.add("bash", { command: "npm publish" }, undefined, false);

    const rows = trimmed(runtime);
    const foot = rows.findIndex((row) => row.startsWith(" ╰─"));
    const later = rowOf(rows, "LATER");
    assert.match(rows[later]!, /^ ╭─ LATER/);
    assert.ok(foot >= 0 && foot < later, rows.join("\n"));
    assert.ok(later < rowOf(rows, "npm publish"), rows.join("\n"));
    assert.equal(rows.filter((row) => /● Ran 1 command/.test(row)).length, 2, rows.join("\n"));
});

test("a call after a closing notice does not join the closed round", (t) => {
    const runtime = fixture(t, "narrative");
    addUser(runtime);
    addCalling(runtime, ["bash"]);
    runtime.add("bash", { command: "npm test" }, undefined, false);
    addVoice(runtime, WAITING);
    runtime.add("bash", { command: "npm publish" }, undefined, false);

    const rows = trimmed(runtime);
    const foot = rows.findIndex((row) => row.startsWith(" ╰─"));
    assert.ok(foot >= 0 && foot < rowOf(rows, "npm publish"), rows.join("\n"));
    assert.doesNotMatch(rows.join("\n"), /Ran 2 commands/);
});

for (const stopReason of ["aborted", "error"] as const) {
    const PI_ROW = stopReason === "aborted" ? /Operation aborted/ : /Error:/;
    const cutOff = (runtime: TurnFixture) => {
        addUser(runtime);
        const message = turnMessage([{ type: "text", text: "Partial answer" }], stopReason);
        message.errorMessage = stopReason === "error" ? "provider fell over" : undefined;
        return addAssistant(runtime, message);
    };

    test(`a closing notice right below a message ending in ${stopReason} replaces Pi's row`, async (t) => {
        const runtime = fixture(t, "narrative");
        const assistant = cutOff(runtime);
        assert.match(output(assistant), PI_ROW);
        addVoice(runtime, { ...WATCH, place: "closes", status: "paused" });

        const rows = trimmed(runtime);
        assert.doesNotMatch(rows.join("\n"), PI_ROW);
        assert.ok(rowOf(rows, "Partial answer") < rowOf(rows, "WATCH"), rows.join("\n"));
        await switchMode(runtime, runtime.mounted, "on");
        assert.match(output(assistant), PI_ROW, "other displays keep Pi's row");
    });

    test(`a voice that does not close leaves Pi's row for a message ending in ${stopReason}`, (t) => {
        const runtime = fixture(t, "narrative");
        const assistant = cutOff(runtime);
        addVoice(runtime, { ...WATCH, status: "noted" });
        trimmed(runtime);
        assert.match(output(assistant), PI_ROW);
    });
}

const numberedLines = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${prefix}-${index + 1};`).join("\n");
const voiceComponent = (runtime: TurnFixture, voice: LuneVoice, expanded = false) => {
    const component = published().renderVoice!(voice, { expanded, key: {} }, runtime.theme);
    assert.ok(component);
    return component;
};

test("a voice's change shows both texts in full however long they are", (t) => {
    const runtime = fixture(t, "narrative");
    const component = voiceComponent(runtime, {
        ...WATCH,
        status: "changed",
        change: { from: numberedLines("old", 30), to: numberedLines("new", 30) },
    });
    const text = output(component);
    for (const side of ["old", "new"])
        for (let line = 1; line <= 30; line++) assert.ok(text.includes(`${side}-${line};`), text);
    assert.doesNotMatch(text, MORE);
});

test("a long voice folds and unfolds by its hint and by Pi's toggle", (t) => {
    const runtime = fixture(t, "narrative");
    const voice: LuneVoice = { ...WATCH, place: "opens", text: numberedLines("line", 30) };
    const component = voiceComponent(runtime, voice);
    const folded = output(component);
    assert.match(folded, /line-8;/);
    assert.doesNotMatch(folded, /line-9;/);
    assert.match(folded, /\+22 lines/);

    clickLabel(component, SHOW_MORE);
    assert.match(output(component), /line-30;/);
    clickLabel(component, SHOW_LESS);
    assert.equal(output(component), folded);
    assert.match(output(voiceComponent(runtime, voice, true)), /line-30;/);
});

test("a voice drops its right-hand text under 64 columns and moves what does not fit below", (t) => {
    const runtime = fixture(t, "narrative");
    const about = "compare the two builds once they finish";
    const component = voiceComponent(runtime, {
        ...WATCH,
        status: "waiting for a while",
        about,
        right: "run 2 of 50",
    });
    assert.match(lines(component, 100)[0]!, new RegExp(`waiting for a while {2}${about}.*run 2`));
    assert.equal(lines(component, 100).length, 1);
    assert.doesNotMatch(lines(component, 63).join("\n"), /run 2/);

    const narrow = lines(component, 50);
    assert.match(narrow[0]!, /waiting for a while/);
    assert.match(narrow[1]!, /^ {4,}compare the two builds/);
    for (const width of [1, 8, 23, 50, 63, 64, 100])
        for (const row of component.render(width))
            assert.ok(visibleWidth(row) <= width, `${visibleWidth(row)} > ${width}: ${row}`);
});

test("a voice another extension got wrong neither throws nor breaks its rows", (t) => {
    const runtime = fixture(t, "narrative");
    const render = (voice: unknown) =>
        published().renderVoice!(voice as LuneVoice, { expanded: false }, runtime.theme);
    for (const voice of [
        undefined,
        {},
        { name: "WATCH" },
        { mark: "◇" },
        { name: 7, mark: "◇", status: "x" },
        { name: "\n", mark: "\u0007", status: "x" },
    ])
        assert.equal(render(voice), undefined, JSON.stringify(voice));

    const wrong = [
        {
            text: {},
            about: [],
            right: false,
            items: "no",
            change: "no",
            sentAt: "now",
        },
        { place: "middle", tone: "loud", markTone: 3, items: [null, 2], change: { from: 1 } },
        {
            name: "WA\nTCH",
            status: "two\nlines\u0007",
            about: "a\r\nb\x1b[9m",
            right: "c\nd",
            items: ["item\x07\x1b]8;;https://example.invalid\x07"],
        },
    ];
    for (const fields of wrong) {
        const component = render({ ...WATCH, status: "noted", ...fields });
        assert.ok(component, JSON.stringify(fields));
        for (const width of [30, 100])
            for (const row of component.render(width)) {
                assert.ok(visibleWidth(row) <= width, row);
                assert.doesNotMatch(stripVTControlCharacters(row), /[\x00-\x1f]/);
                assert.ok(!row.includes("\x1b[9m") && !row.includes("example.invalid"), row);
            }
    }
});

// ---------------------------------------------------------------------------------------------
// The line of a turn past whatever stands between two of its rows
// ---------------------------------------------------------------------------------------------
/** A rail or a mark in column 1, with column 0 left blank. */
const ON_LINE = /^ [│╭├╰◐◓◑◒✻●✕○◇]/;
/** One turn's box, from the user's row to its closing row, holds one unbroken line. */
const assertOneBox = (rows: readonly string[], holds: readonly string[]) => {
    const shown = rows.join("\n");
    const opener = rows.findIndex((row) => row.startsWith(" ╭─ YOU"));
    const foot = rows.findIndex((row) => row.startsWith(" ╰─"));
    assert.ok(opener >= 0 && foot > opener, shown);
    assert.equal(footRows(rows).length, 1, shown);
    const box = rows.slice(opener, foot + 1);
    for (const row of box) assert.match(row, ON_LINE, shown);
    for (const text of holds) assert.ok(box.join("\n").includes(text), `${text}\n${shown}`);
    const after = rows.slice(foot + 1).filter((row) => row.trim() !== "");
    assert.deepEqual(
        after.map((row) => row.trim()),
        ["Fine."],
        shown,
    );
};
/** Pi's status line: a spacer and one line of text, outside every message. */
const addStatus = (runtime: TurnFixture, text = "Status line") => {
    runtime.chat.addChild(new Spacer(1));
    const status = new Text(text, 1, 0);
    runtime.chat.addChild(status);
    return status;
};
/** A custom message of another extension, which Core Theme is told nothing about. */
const addForeignCard = (runtime: TurnFixture) => {
    const card = new CustomMessageComponent(noticeMessage("other"));
    runtime.chat.addChild(card);
    return card;
};
/** What an extension draws for a custom message of its own, which is no Lune card. */
const drawnCard = (text = "drawn by its extension") =>
    new CustomMessageComponent(noticeMessage("other"), () => new Text(text, 0, 0));
const addDrawnCard = (runtime: TurnFixture, text?: string) => {
    const card = drawnCard(text);
    runtime.chat.addChild(card);
    return card;
};
/** A message that only failed: no content, just Pi's error row. */
const addFailure = (runtime: TurnFixture) => {
    const message = turnMessage([], "error");
    message.errorMessage = "overloaded";
    addAssistant(runtime, message);
};

test("the line of a turn runs past everything between two of its rows", async (t) => {
    type Turn = { runtime: TurnFixture; work: (command: string) => void };
    const cases: { name: string; build: (turn: Turn) => void; holds: string[] }[] = [
        {
            name: "a status line in the middle of the work",
            build: ({ runtime, work }) => {
                work("a");
                addStatus(runtime);
                work("b");
                addReply(runtime);
            },
            holds: ["Status line"],
        },
        {
            name: "a status line after a closed reply",
            build: ({ runtime, work }) => {
                work("a");
                addAssistant(runtime, turnMessage([{ type: "text", text: "Done." }], "stop"));
                addStatus(runtime);
                work("b");
                addReply(runtime);
            },
            holds: ["Done.", "Status line"],
        },
        {
            name: "Pi's bash execution",
            build: ({ runtime, work }) => {
                work("a");
                const bash = new BashExecutionComponent("make all", runtime.tui as never);
                bash.setComplete(0, false);
                runtime.chat.addChild(bash);
                work("b");
                addReply(runtime);
            },
            holds: ["make all"],
        },
        {
            name: "a custom message of another extension",
            build: ({ runtime, work }) => {
                work("a");
                addForeignCard(runtime);
                work("b");
                addReply(runtime);
            },
            holds: ["notice text"],
        },
        {
            name: "a failed message right after the user's",
            build: ({ runtime, work }) => {
                addFailure(runtime);
                work("a");
                addReply(runtime);
            },
            holds: ["overloaded"],
        },
        {
            name: "a failed message in the middle of the work",
            build: ({ runtime, work }) => {
                work("a");
                addFailure(runtime);
                work("b");
                addReply(runtime);
            },
            holds: ["overloaded"],
        },
        {
            name: "half an answer that failed, then a retry",
            build: ({ runtime, work }) => {
                work("a");
                addAssistant(runtime, turnMessage([{ type: "text", text: "Half" }], "error"));
                addReply(runtime);
            },
            holds: ["Half"],
        },
        {
            name: "an aborted reply, then a notice",
            build: ({ runtime, work }) => {
                work("a");
                addAssistant(runtime, turnMessage([{ type: "text", text: "Half" }], "aborted"));
                addNotice(runtime);
                addReply(runtime);
            },
            holds: ["Half", "npm test"],
        },
        {
            name: "a reply, then more work nothing told of",
            build: ({ runtime, work }) => {
                work("a");
                addAssistant(runtime, turnMessage([{ type: "text", text: "Done." }], "stop"));
                work("b");
                addReply(runtime);
            },
            holds: ["Done."],
        },
        {
            name: "a notice before the agent's first message",
            build: ({ runtime, work }) => {
                addNotice(runtime);
                work("a");
                addReply(runtime);
            },
            holds: ["npm test"],
        },
        {
            name: "two notices before the agent's first message",
            build: ({ runtime, work }) => {
                addNotice(runtime);
                addNotice(runtime, ["npm run lint"]);
                work("a");
                addReply(runtime);
            },
            holds: ["npm test", "npm run lint"],
        },
        {
            name: "an entry Pi splices in before a message under way",
            build: ({ runtime, work }) => {
                work("a");
                const message = turnMessage([{ type: "text", text: "Fine." }], "stop");
                const reply = addAssistant(runtime, message);
                const { children } = runtime.chat;
                children.splice(children.indexOf(reply), 0, new Text("Extension entry", 1, 0));
                reply.updateContent(message);
            },
            holds: ["Extension entry"],
        },
    ];
    for (const { name, build, holds } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            addUser(runtime);
            const work = (command: string) =>
                void addStep(runtime, clock, { thought: "next", command, elapsed: 1000 });
            build({ runtime, work });
            for (const width of [120, 40]) {
                const actual = lines(runtime.chat, width);
                for (const row of actual) assert.ok(visibleWidth(row) <= width, `${width}: ${row}`);
                // A narrow row may wrap what a case looks for, so only the wide one is searched.
                assertOneBox(actual, width === 120 ? holds : []);
            }
        });
});

for (const boundary of ["a branch summary", "a closing voice"] as const) {
    test(`${boundary} ends the box, so work after it does not join the turn above`, (t) => {
        const runtime = fixture(t, "narrative");
        const clock = turnClock(t);
        addUser(runtime);
        addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
        addReply(runtime);
        if (boundary === "a closing voice") addVoice(runtime, WAITING);
        else
            runtime.chat.addChild(
                new BranchSummaryMessageComponent(
                    { role: "branchSummary", summary: "left", fromId: "a", timestamp: 1 },
                    getMarkdownTheme(),
                ),
            );
        const above = lines(runtime.chat);
        addStep(runtime, clock, { thought: "look", command: "b", elapsed: 900 });
        addReply(runtime);
        const actual = lines(runtime.chat);
        assert.deepEqual(actual.slice(0, above.length), above, "the turn above stays closed");
        const feet = footRows(actual.map((row) => row.trimEnd()));
        assert.ok(feet.at(-1)!.endsWith(" 1 call"), actual.join("\n"));
        assert.match(actual[above.length]!, /^ *$| ╭/, actual.join("\n"));
    });
}

/** A component of another extension that fills the width it gets and notes what reaches it. */
class Foreign implements Component {
    readonly widths: number[] = [];
    readonly events: { x: number; width: number }[] = [];
    private readonly rows: readonly string[] | undefined;
    constructor(rows?: readonly string[]) {
        this.rows = rows;
    }
    invalidate() {}
    render(width: number): string[] {
        this.widths.push(width);
        return this.rows ? [...this.rows] : ["=".repeat(width)];
    }
    handleMouse({ x, width }: TuiMouseEvent) {
        this.events.push({ x, width });
        return undefined;
    }
}
/** A user message and one call, so what is added next stands inside an open turn. */
const openTurn = (t: TestContext) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addUser(runtime);
    const work = (command: string) =>
        void addStep(runtime, clock, { thought: "next", command, elapsed: 1000 });
    work("a");
    return { runtime, work };
};
const add = <Value extends Component>(runtime: TurnFixture, component: Value) => {
    runtime.chat.addChild(component);
    return component;
};

test("what follows the last reply stays outside the box at full width", (t) => {
    const { runtime } = openTurn(t);
    addReply(runtime);
    const before = lines(runtime.chat);
    const status = new Text("Status line", 1, 0);
    const card = new CustomMessageComponent(noticeMessage("other"));
    const probe = new Foreign();
    const expected = [status, card, probe].flatMap((component) => lines(component));
    for (const component of [status, card, probe]) add(runtime, component);
    const actual = lines(runtime.chat);
    assert.deepEqual(actual, [...before, ...expected]);
    assert.equal(probe.widths.at(-1), 120);
});

for (const inside of [true, false]) {
    test(`a clickable component ${inside ? "moved aside by the line" : "outside a turn"} gets the mouse relative to itself`, (t) => {
        const { runtime, work } = openTurn(t);
        if (!inside) addReply(runtime);
        const probe = add(runtime, new Foreign());
        if (inside) work("b");
        lines(runtime.chat);
        click(probe, 0, 10);
        const actual = { rendered: probe.widths.at(-1), event: probe.events.at(-1) };
        const expected = inside
            ? { rendered: 117, event: { x: 7, width: 117 } }
            : { rendered: 120, event: { x: 10, width: 120 } };
        assert.deepEqual(actual, expected);
    });
}

const KITTY_ROW = "\x1b_Gf=100,a=T;iVBORw0KGgo=\x1b\\";
const ITERM_ROW = "\x1b]1337;File=inline=1:iVBORw0KGgo=\x07";

test("a picture row keeps its whole sequence, behind the rail or in its own place", (t) => {
    const { runtime, work } = openTurn(t);
    const aside = add(runtime, new Foreign([KITTY_ROW, ITERM_ROW]));
    // An assistant message sits on the line itself; this one draws pictures from the gutter on.
    const seated = assistantOf([{ type: "text", text: "picture" }]);
    seated.render = () => [KITTY_ROW, ITERM_ROW];
    add(runtime, seated);
    work("b");
    const rail = spineRail(runtime.theme);
    const actual = { aside: aside.render(120), seated: seated.render(120) };
    const expected = {
        aside: [rail + KITTY_ROW, rail + ITERM_ROW],
        seated: [KITTY_ROW, ITERM_ROW],
    };
    assert.deepEqual(actual, expected);
});

test("a frozen component between two pieces of work draws by itself", (t) => {
    const { runtime, work } = openTurn(t);
    const frozen = Object.freeze(new Foreign(["frozen row"]));
    add(runtime, frozen);
    work("b");
    const rows = lines(runtime.chat);
    assert.ok(rows.includes("frozen row"), rows.join("\n"));
    assert.equal(frozen.widths.at(-1), 120);
});

test("disposing gives every passed component its own drawing back, and a new mount draws the line again", async (t) => {
    const { runtime, work } = openTurn(t);
    const status = addStatus(runtime);
    const probe = add(runtime, new Foreign(["probe row"]));
    const patched = new Foreign();
    const ownRender = () => ["own row"];
    patched.render = ownRender;
    add(runtime, patched);
    work("b");
    addReply(runtime);
    const drawn = lines(runtime.chat);
    for (const text of ["Status line", "probe row", "own row"])
        assert.ok(drawn.find((row) => row.includes(text))!.startsWith(" │ "), drawn.join("\n"));

    runtime.mounted.dispose();

    for (const component of [status, probe]) {
        assert.equal(Object.hasOwn(component, "render"), false);
        assert.equal(Object.hasOwn(component, "handleMouse"), false);
    }
    assert.equal(patched.render, ownRender);
    assert.equal(Object.hasOwn(patched, "handleMouse"), false);
    assert.doesNotMatch(lines(runtime.chat).join("\n"), /[╭│╰]/);

    await remount(t, runtime);
    const again = lines(runtime.chat);
    for (const text of ["Status line", "probe row", "own row"])
        assert.ok(again.find((row) => row.includes(text))!.startsWith(" │ "), again.join("\n"));
});

test('switching to "on" takes the rails off foreign components and switching back returns them', async (t) => {
    const { runtime, work } = openTurn(t);
    const status = addStatus(runtime);
    const probe = add(runtime, new Foreign(["probe row"]));
    work("b");
    addReply(runtime);
    const foreign = () => [status, probe].map((component) => lines(component)[0]!.trimEnd());
    const narrative = [" │  Status line", " │ probe row"];
    assert.deepEqual(foreign(), narrative);
    await switchMode(runtime, runtime.mounted, "on");
    assert.deepEqual(foreign(), [" Status line", "probe row"]);
    await switchMode(runtime, runtime.mounted, "narrative");
    assert.deepEqual(foreign(), narrative);
});

test("a passed component returns the same rows until it draws new ones", (t) => {
    const { runtime, work } = openTurn(t);
    const status = addStatus(runtime);
    work("b");
    const first = status.render(120);
    assert.ok(stripVTControlCharacters(first[0]!).startsWith(" │ "), first[0]);
    assert.equal(status.render(120), first);
});

const trimmedLines = (component: Component, width = 120) =>
    lines(component, width).map((row) => row.trimEnd());

test("what has nothing below it yet stands beside the line only while the agent works", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    addUser(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    const added = [new Spacer(1), addStatus(runtime), addDrawnCard(runtime)];
    /** The rows the status and the card draw by themselves. */
    const status = (width: number) =>
        [added[0]!, new Text("Status line", 1, 0)].flatMap((component) =>
            trimmedLines(component, width),
        );
    const card = (width: number) => trimmedLines(drawnCard(), width);
    const alone = (width: number) => [...status(width), ...card(width)];
    const rail = (row: string) => ` │ ${row}`.trimEnd();
    const marked = card(117).findIndex((row) => row !== "");
    // The card is a step of the turn, so a mark takes the rail's column on its first words.
    const beside = [
        ...status(117).map(rail),
        ...card(117).map((row, index) => (index === marked ? ` ● ${row}` : rail(row))),
    ];
    const running = trimmedLines(runtime.chat).slice(-beside.length);
    assert.deepEqual(running, beside);

    runtime.emit("agent_end", {});

    const expected = alone(120);
    const stopped = trimmedLines(runtime.chat).slice(-expected.length);
    assert.deepEqual(stopped, expected);
});

/** A bash call the user excluded from the theme, so Pi draws its own card. */
const addExcluded = (runtime: TurnFixture) => {
    setConfig({ ...config, excludeRenderers: ["bash"] });
    addCalling(runtime, ["bash"]);
    return runtime.add("bash", { command: "npm test" }, undefined, false);
};
/** The rows Pi's card draws by itself, whatever wraps the component. */
const ownRows = (card: ToolExecutionComponent, width: number) =>
    (Object.getPrototypeOf(card) as ToolExecutionComponent).render.call(card, width);

for (const place of ["after other work", "right under the user message"] as const) {
    test(`an excluded tool's card ${place} stands beside the line and stays there`, (t) => {
        const runtime = fixture(t, "narrative");
        const clock = turnClock(t);
        addUser(runtime);
        if (place === "after other work")
            addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
        const card = addExcluded(runtime);
        const rail = spineRail(runtime.theme);
        const expected = ownRows(card, 117).map((row) => rail + row);
        const last = card.render(120);
        assert.deepEqual(last, expected);

        addReply(runtime);

        const followed = card.render(120);
        assert.deepEqual(followed, expected);
    });
}

test('an excluded tool\'s card is unchanged in the "on" display', (t) => {
    const runtime = fixture(t, "on");
    addUser(runtime);
    const card = addExcluded(runtime);
    const expected = ownRows(card, 120);
    const actual = card.render(120);
    assert.deepEqual(actual, expected);
    addReply(runtime);
    assert.deepEqual(card.render(120), expected);
});

// ---------------------------------------------------------------------------------------------
// Compactions and extension records as rows of the narrative rail
// ---------------------------------------------------------------------------------------------
const COMPACTED_ROW = /^ ◇ Compacted 241k tokens\b/;
const RECORD_ROW = /^ ● Tool review\b/;
const RAIL_ONLY = /^ │ *$/;
/** A compaction as Pi mounts it, below its own blank row. */
const addCompaction = (runtime: TurnFixture, timestamp = 1) => {
    runtime.chat.addChild(new Spacer(1));
    return add(
        runtime,
        new CompactionSummaryMessageComponent(
            {
                role: "compactionSummary",
                summary: "## Goal\n\nKeep one timeline.",
                tokensBefore: 241_405,
                timestamp,
            },
            getMarkdownTheme(),
        ),
    );
};
const toolReview = (overrides: Partial<LuneRecord> = {}): LuneRecord => ({
    title: "Tool review",
    stage: "thinking",
    status: "done",
    summary: "−14 calls",
    detail: "jev-latest",
    blocks: [{ kind: "text", text: "Reviewed the old calls" }],
    ...overrides,
});
/** An extension's entry whose renderer draws `record` through Core's public record renderer. */
const addRecordEntry = (runtime: TurnFixture, record = toolReview()) =>
    add(
        runtime,
        new CustomEntryComponent(
            { type: "custom", customType: "review", data: record } as never,
            (_entry, options) =>
                published().renderRecord!(
                    record,
                    { expanded: options.expanded, key: record },
                    runtime.theme,
                ),
        ),
    );
/** Where the only row that matches stands. */
const onlyRow = (rows: readonly string[], pattern: RegExp) => {
    const found = rows.flatMap((row, index) => (pattern.test(row) ? [index] : []));
    assert.equal(found.length, 1, `${pattern}\n${rows.join("\n")}`);
    return found[0]!;
};

test("narrative keeps a turn whole through a compaction, which is a row on its rail", (t) => {
    const { runtime, work } = openTurn(t);
    addCompaction(runtime);
    work("b");
    addReply(runtime);

    const rows = trimmedLines(runtime.chat);
    assertOneBox(rows, ["Compacted 241k tokens"]);
    const at = onlyRow(rows, COMPACTED_ROW);
    assert.match(rows[at - 1]!, RAIL_ONLY, rows.join("\n"));
    assert.match(rows[at + 1]!, RAIL_ONLY, rows.join("\n"));
    assert.equal(rows.filter((row) => row.includes("Ran 1 command")).length, 2, rows.join("\n"));
    assert.ok(footRows(rows)[0]!.endsWith(" 2 calls"), rows.join("\n"));
});

for (const [between, addBetween] of [
    ["a compaction", addCompaction],
    ["an extension's entry", addRecordEntry],
] as const) {
    test(`narrative keeps one Thought heading for a turn that runs on through ${between}`, (t) => {
        const runtime = fixture(t, "narrative");
        const clock = turnClock(t);
        addUser(runtime);
        const step = (thought: string, elapsed: number) =>
            addStep(runtime, clock, { thought, command: "a", elapsed });
        const { assistant } = step("alpha idea", 1000);
        lines(runtime.chat);
        addBetween(runtime);
        lines(runtime.chat);
        step("beta idea", 2000);
        addReply(runtime);

        const headings = thoughtRows(runtime);
        assert.equal(headings.length, 1, chatRows(runtime).join("\n"));
        assert.match(headings[0]!, /Thought for 3\.0s {2,}alpha idea/);
        assert.doesNotMatch(output(runtime.chat), /beta idea/);

        clickDisclosure(assistant);
        const opened = output(assistant);
        assert.match(opened, /alpha idea/);
        assert.match(opened, /beta idea/);

        sendMessage(runtime, "go on");
        step("gamma idea", 1000);
        addReply(runtime);

        const actual = thoughtRows(runtime);
        assert.equal(actual.length, 2, chatRows(runtime).join("\n"));
        assert.match(actual[1]!, /Thought for 1\.0s {2,}gamma idea/);
    });
}

test("a compaction between turns stands alone with its record and starts no turn", (t) => {
    const { runtime, work } = openTurn(t);
    addReply(runtime);
    addRecordEntry(runtime);
    addCompaction(runtime);
    sendMessage(runtime, "go on");
    work("b");
    addReply(runtime);

    const rows = trimmedLines(runtime.chat);
    const at = onlyRow(rows, COMPACTED_ROW);
    assert.match(rows[at - 1]!, RECORD_ROW, rows.join("\n"));
    assert.equal(rows[at - 2], "", rows.join("\n"));
    assert.equal(rows[at + 1], "", rows.join("\n"));
    const feet = footRows(rows);
    assert.equal(feet.length, 2, rows.join("\n"));
    for (const foot of feet) assert.ok(foot.endsWith(" 1 call"), foot);
});

test("a compaction that opens a reopened session starts the rail of the work after it", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addCompaction(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    addReply(runtime);

    const rows = trimmedLines(runtime.chat);
    const at = onlyRow(rows, COMPACTED_ROW);
    assert.match(rows[at + 1]!, RAIL_ONLY, rows.join("\n"));
    assert.equal(footRows(rows).length, 1, rows.join("\n"));
});

for (const order of ["above", "below"] as const) {
    test(`an entry's record ${order} a compaction is a row of the rail that closes up with it`, (t) => {
        const { runtime, work } = openTurn(t);
        if (order === "above") addRecordEntry(runtime);
        addCompaction(runtime);
        if (order === "below") addRecordEntry(runtime);
        work("b");
        addReply(runtime);

        const rows = trimmedLines(runtime.chat);
        assertOneBox(rows, ["Tool review", "Compacted"]);
        const record = onlyRow(rows, RECORD_ROW);
        const compaction = onlyRow(rows, COMPACTED_ROW);
        assert.equal(record - compaction, order === "above" ? -1 : 1, rows.join("\n"));
    });
}

test("an entry record shows its detail only where the whole summary leaves room for it", (t) => {
    const { runtime, work } = openTurn(t);
    addRecordEntry(runtime);
    work("b");
    addReply(runtime);

    const wide = lines(runtime.chat, 120);
    const narrow = lines(runtime.chat, 42);
    assert.match(wide[onlyRow(wide, RECORD_ROW)]!, /−14 calls.*jev-latest/);
    const row = narrow[onlyRow(narrow, RECORD_ROW)]!;
    assert.ok(row.includes("−14 calls") && !row.includes("jev-latest"), row);
});

test("an entry that draws no Lune record keeps Pi's own look beside the rail", (t) => {
    const { runtime, work } = openTurn(t);
    add(
        runtime,
        new CustomEntryComponent(
            { type: "custom", customType: "other" } as never,
            () => new Text("Foreign entry\nsecond line", 1, 0),
        ),
    );
    addCompaction(runtime);
    work("b");
    addReply(runtime);

    const rows = trimmedLines(runtime.chat);
    assertOneBox(rows, ["Foreign entry"]);
    const at = onlyRow(rows, /Foreign entry/);
    assert.match(rows[at]!, /^ ● +Foreign entry$/);
    assert.match(rows[at + 1]!, /^ │ +second line$/);
    // Only a record belongs to the compaction, so the gap between these two stays.
    assert.match(rows[onlyRow(rows, COMPACTED_ROW) - 1]!, RAIL_ONLY, rows.join("\n"));
});

/** The color of the row's mark, as the sum of its channels. */
const markLightness = (line: string) => {
    const colors = [...line.slice(0, line.indexOf("◇")).matchAll(/38;2;(\d+);(\d+);(\d+)/g)];
    const [, ...channels] = colors.at(-1)!;
    return channels.reduce((sum, channel) => sum + Number(channel), 0);
};

test("a compaction row that just landed is lighter, settles to violet and then rests", (t) => {
    t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 10_000 });
    const runtime = fixture(t, "narrative");
    t.mock.timers.tick(1); // The mount replays the session once.
    const compaction = addCompaction(runtime, Date.now());
    lines(runtime.chat);
    const violet = markLightness(runtime.theme.fg("customMessageLabel", "◇"));
    const landed = markLightness(compaction.render(120)[0]!);
    const requestsBefore = runtime.requests();

    t.mock.timers.tick(THINKING_FRAME_MS);
    const requestedWhileSettling = runtime.requests() - requestsBefore;
    t.mock.timers.tick(1200);
    const settled = markLightness(compaction.render(120)[0]!);
    const requestsAtRest = runtime.requests();
    t.mock.timers.tick(1000);

    assert.ok(landed > violet, `${landed} > ${violet}`);
    assert.equal(requestedWhileSettling, 1);
    assert.equal(settled, violet);
    assert.equal(runtime.requests(), requestsAtRest);
});

test("the compaction row of a session loaded later does not glow or ask for repaints", (t) => {
    t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 10_000 });
    const runtime = fixture(t, "narrative");
    t.mock.timers.tick(1); // The mount replays the session once.
    const compaction = addCompaction(runtime, Date.now() - 60_000);
    lines(runtime.chat);

    const actual = markLightness(compaction.render(120)[0]!);
    const requestsBefore = runtime.requests();
    t.mock.timers.tick(1000);

    assert.equal(actual, markLightness(runtime.theme.fg("customMessageLabel", "◇")));
    assert.equal(runtime.requests(), requestsBefore);
});

test("a compaction row opens at its hint, closes anywhere and follows Pi's toggle", (t) => {
    const { runtime, work } = openTurn(t);
    const compaction = addCompaction(runtime);
    work("b");
    lines(runtime.chat);
    const closed = lines(compaction);
    assert.equal(closed.length, 1, closed.join("\n"));

    assert.equal(click(compaction, 0, 5), undefined);
    assert.deepEqual(lines(compaction), closed);

    click(compaction, 0, closed[0]!.indexOf(SHOW_MORE));
    const opened = lines(compaction);
    assert.ok(opened[0]!.includes(SHOW_LESS), opened.join("\n"));
    const body = onlyRow(opened, /Keep one timeline/);
    // The turn goes on, so its rail runs on beside the summary.
    for (const row of opened.slice(1)) assert.match(row, /^ │ /);

    click(compaction, body, 10);
    assert.deepEqual(lines(compaction), closed);

    compaction.setExpanded(true);
    assert.deepEqual(lines(compaction), opened);
    compaction.setExpanded(false);
    assert.deepEqual(lines(compaction), closed);

    setConfig({ ...config, fullscreenMouse: false });
    const column = closed[0]!.indexOf(SHOW_MORE);
    assert.equal(click(compaction, 0, column), undefined);
    assert.doesNotMatch(output(compaction), /Keep one timeline/);
});

for (const place of ["below its gap", "closed up under a compaction"] as const) {
    test(`an entry record ${place} opens, offers its full output and closes by click`, async (t) => {
        const { runtime, work } = openTurn(t);
        setConfig({ ...config, previewLines: 3 });
        if (place === "closed up under a compaction") addCompaction(runtime);
        const text = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n");
        const entry = addRecordEntry(
            runtime,
            toolReview({
                blocks: [{ kind: "text", text, maxLines: 3 }],
                fullOutput: { title: "Review output", text },
            }),
        );
        work("b");
        lines(runtime.chat);
        const closed = lines(entry);
        const at = onlyRow(closed, RECORD_ROW);

        click(entry, at, closed[at]!.indexOf(SHOW_MORE));
        const opened = lines(entry);
        assert.ok(opened[at]!.includes(SHOW_LESS), opened.join("\n"));

        const panel = runtime.nextOutput();
        click(entry, onlyRow(opened, /open full output/), 6);
        assert.match(output(await panel), /Review output/);

        click(entry, onlyRow(opened, /line 1\b/), 6);
        assert.deepEqual(lines(entry), closed);
    });
}

test('"on" leaves a compaction as Pi\'s box, which ends the turn', (t) => {
    const runtime = fixture(t, "on");
    const clock = turnClock(t);
    addUser(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    const compaction = addCompaction(runtime);
    addStep(runtime, clock, { thought: "next", command: "b", elapsed: 1000 });

    const rows = trimmedLines(runtime.chat);
    assert.ok(!rows.join("\n").includes("◇"), rows.join("\n"));
    const box = trimmedLines(compaction);
    assert.match(box.join("\n"), /\[compaction\]/);
    for (const row of box) assert.doesNotMatch(row, ON_LINE);
    const after = rows.slice(onlyRow(rows, /\[compaction\]/));
    assert.match(after.find((row) => /Think|Thought/.test(row))!, /^ ◐ /, rows.join("\n"));
});

const PATCHED = ["render", "handleMouse", "invalidate"] as const;
const patchedPrototypes: object[] = [
    CompactionSummaryMessageComponent.prototype,
    CustomEntryComponent.prototype,
];
/** What each prototype defines itself, as loaded and before any host mounted. */
const unpatched = patchedPrototypes.map((prototype) =>
    PATCHED.map((name) => Object.getOwnPropertyDescriptor(prototype, name)),
);

test("disposing gives compactions and entries their own drawing back", (t) => {
    // Tests that mount two hosts dispose them in mount order, which can strand a patch.
    patchedPrototypes.forEach((prototype, at) =>
        PATCHED.forEach((name, index) => {
            const descriptor = unpatched[at]![index];
            if (descriptor) Object.defineProperty(prototype, name, descriptor);
            else delete (prototype as Record<string, unknown>)[name];
        }),
    );
    const { runtime, work } = openTurn(t);
    const entry = addRecordEntry(runtime);
    const compaction = addCompaction(runtime);
    work("b");
    lines(runtime.chat);

    runtime.mounted.dispose();

    const actual = patchedPrototypes.map((prototype) =>
        PATCHED.map((name) => Object.getOwnPropertyDescriptor(prototype, name)),
    );
    assert.deepEqual(actual, unpatched);
    assert.match(output(compaction), /\[compaction\]/);
    assert.equal(lines(entry)[0], "");
});

test("compaction and record rows fit narrow widths and draw the same twice", (t) => {
    const { runtime, work } = openTurn(t);
    const entry = addRecordEntry(runtime, toolReview({ summary: "−14 calls · −6 fragments" }));
    const compaction = addCompaction(runtime);
    work("b");
    lines(runtime.chat);

    for (const expanded of [false, true]) {
        entry.setExpanded(expanded);
        compaction.setExpanded(expanded);
        for (const width of [120, 40, 24, 12, 6])
            for (const component of [entry, compaction]) {
                const first = component.render(width);
                for (const row of first)
                    assert.ok(visibleWidth(row) <= width, `${width}: ${JSON.stringify(row)}`);
                assert.deepEqual(component.render(width), first);
            }
    }
});

// ---------------------------------------------------------------------------------------------
// Extension messages on the narrative rail
// ---------------------------------------------------------------------------------------------
const answeredRecord = (): LuneRecord => ({
    title: "Questions answered",
    stage: "agent",
    status: "done",
    summary: "Storage",
    blocks: [{ kind: "text", text: "Which database?" }],
    collapsedBlocks: [{ kind: "fields", items: [{ label: "›", value: "SQLite" }] }],
});
/** A custom message whose renderer draws a record through `ThemedCard`, as Lune extensions do. */
const addRecordMessage = (runtime: TurnFixture) => {
    const record = answeredRecord();
    const message = noticeMessage("answer");
    return add(
        runtime,
        new CustomMessageComponent(
            message,
            (_message, options) =>
                new ThemedCard("renderRecord", () => record, {
                    expanded: options.expanded,
                    key: message,
                    theme: runtime.theme,
                    plain: new Text(record.title, 0, 0),
                }),
        ),
    );
};
const ANSWER_ROW = /^ ● Questions answered {2,}Storage\b/;

test("a message drawn as a record is a row of its turn that runs on to one closing row", (t) => {
    const { runtime, work } = openTurn(t);
    addRecordMessage(runtime);
    work("b");
    addReply(runtime);

    const rows = trimmedLines(runtime.chat);
    assertOneBox(rows, ["Questions answered", "SQLite"]);
    const at = onlyRow(rows, ANSWER_ROW);
    assert.match(rows[at - 1]!, /Ran 1 command/, rows.join("\n"));
    assert.match(rows[at + 1]!, /^ │ +› +SQLite$/, rows.join("\n"));
});

test("a record that arrives after the reply reopens the turn the agent goes on with", (t) => {
    const { runtime, clock } = closedTurn(t);
    addRecordMessage(runtime);
    addStep(runtime, clock, { thought: "next", command: "b", elapsed: 1000 });
    addReply(runtime);

    const rows = spineRows(runtime);
    const at = onlyRow(rows, ANSWER_ROW);
    assert.deepEqual(rows.slice(0, at), REOPENED_ROWS, rows.join("\n"));
    assert.equal(footRows(rows).length, 1, rows.join("\n"));
});

test("a record in a message outside a turn stands alone with no rail", (t) => {
    const { runtime } = openTurn(t);
    addReply(runtime);
    const message = addRecordMessage(runtime);
    lines(runtime.chat);

    const actual = trimmedLines(message);

    assert.equal(actual.length, 3, actual.join("\n"));
    assert.equal(actual[0], "");
    assert.match(actual[1]!, ANSWER_ROW);
    assert.match(actual[2]!, /^ +› +SQLite$/);
});

test("a record that opens a reopened session starts the rail of the work after it", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    addRecordMessage(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    addReply(runtime);

    const rows = trimmedLines(runtime.chat);
    const at = onlyRow(rows, /Questions answered/);
    assert.match(rows[at]!, /^ ╭─● Questions answered\b/, rows.join("\n"));
    assert.match(rows[at + 2]!, /^ │/, rows.join("\n"));
    assert.equal(footRows(rows).length, 1, rows.join("\n"));
});

/** A message of an extension that brings no renderer, unless one is given. */
const addPlain = (
    runtime: TurnFixture,
    content = "Task completed",
    {
        type = "subagent-notify",
        renderer,
    }: { type?: string; renderer?: ConstructorParameters<typeof CustomMessageComponent>[1] } = {},
) => add(runtime, new CustomMessageComponent({ ...noticeMessage(type), content }, renderer));
const PLAIN_ROW = /^ ● subagent-notify\b/;
const greyMark = (theme: Theme) => ` ${theme.fg("muted", "●")} `;

for (const [how, renderer] of [
    ["has no renderer", undefined],
    ["has a renderer that draws nothing", () => undefined],
] as const) {
    test(`a message that ${how} is a marked row with a short text beside its name`, (t) => {
        const { runtime, work } = openTurn(t);
        const message = addPlain(runtime, "Task completed", { renderer });
        work("b");
        addReply(runtime);

        const rows = trimmedLines(runtime.chat);
        assertOneBox(rows, ["subagent-notify"]);
        assert.match(rows[onlyRow(rows, PLAIN_ROW)]!, /^ ● subagent-notify +Task completed$/);
        assert.doesNotMatch(rows.join("\n"), /\[subagent-notify\]/);
        const raw = message.render(120).join("\n");
        assert.ok(raw.includes(greyMark(runtime.theme)), JSON.stringify(raw));
    });
}

test("a message's longer text stands below its name from column 3, beside the rail in a turn", (t) => {
    const { runtime, work } = openTurn(t);
    addPlain(runtime, "first line\nsecond line");
    work("b");
    addReply(runtime);
    const outside = addPlain(runtime, "third line\nfourth line");

    const rows = trimmedLines(runtime.chat);
    const at = onlyRow(rows, /first line/);
    assert.deepEqual(rows.slice(at - 1, at + 2), [
        " ● subagent-notify",
        " │ first line",
        " │ second line",
    ]);
    assert.deepEqual(trimmedLines(outside).slice(1), [
        " ● subagent-notify",
        "   third line",
        "   fourth line",
    ]);
});

for (const [what, addMessage, mark, below] of [
    ["a record", addRecordMessage, ANSWER_ROW, ["›  SQLite"]],
    [
        "a message's text",
        (runtime: TurnFixture) => addPlain(runtime, "first line\nsecond line"),
        PLAIN_ROW,
        ["first line", "second line"],
    ],
] as const) {
    test(`the rail runs beside ${what} that is the newest row only while the agent works`, (t) => {
        const { runtime, work } = openTurn(t);
        startTurn(runtime);
        const message = addMessage(runtime);
        const shown = () => {
            lines(runtime.chat);
            return trimmedLines(message);
        };
        const railed = below.map((line) => ` │ ${line}`);

        const working = shown();
        assert.match(working[0]!, mark);
        assert.deepEqual(working.slice(1), railed);

        runtime.emit("agent_end", { messages: [] });
        assert.deepEqual(
            shown().slice(1),
            below.map((line) => `   ${line}`),
        );

        startTurn(runtime);
        assert.deepEqual(shown(), working);

        work("b");
        assert.deepEqual(shown(), working);
    });
}

/** The most lines a message shows unfolded, and how many a longer one keeps. */
const MESSAGE_FOLD_OVER = 12;
const MESSAGE_FOLDED_LINES = 8;
const longText = (count: number) => numberedLines("told", count);
const toldRows = (component: Component) =>
    lines(component).filter((row) => /told-\d+;/.test(row)).length;
/** A message of one line past the fold inside a turn that goes on, with its closed rows. */
const foldedMessage = (t: TestContext) => {
    const { runtime, work } = openTurn(t);
    const message = addPlain(runtime, longText(MESSAGE_FOLD_OVER + 1));
    work("b");
    lines(runtime.chat);
    return { runtime, message };
};

test("a message folds only when its text is longer than the fold limit", (t) => {
    const { runtime, work } = openTurn(t);
    const whole = addPlain(runtime, longText(MESSAGE_FOLD_OVER));
    const folded = addPlain(runtime, longText(MESSAGE_FOLD_OVER + 1));
    work("b");
    lines(runtime.chat);

    assert.equal(toldRows(whole), MESSAGE_FOLD_OVER);
    assert.doesNotMatch(output(whole), MORE);
    assert.equal(toldRows(folded), MESSAGE_FOLDED_LINES);
    const hidden = MESSAGE_FOLD_OVER + 1 - MESSAGE_FOLDED_LINES;
    assert.match(lines(folded).at(-1)!, new RegExp(`\\+${hidden} lines`));
    assert.match(lines(folded).at(-1)!, MORE);
});

test("a folded message opens and closes at its hint only, and stays open when rebuilt", (t) => {
    const { message } = foldedMessage(t);
    const closed = lines(message);
    const hintRow = closed.length - 1;

    // Its name and its text are no way to open it.
    for (const row of [1, 2]) click(message, row, 5);
    click(message, hintRow, 5);
    assert.deepEqual(lines(message), closed);

    click(message, hintRow, closed[hintRow]!.indexOf(SHOW_MORE));
    assert.equal(toldRows(message), MESSAGE_FOLD_OVER + 1);
    message.invalidate();
    assert.equal(toldRows(message), MESSAGE_FOLD_OVER + 1);

    const opened = lines(message);
    click(message, opened.length - 1, opened.at(-1)!.indexOf(SHOW_LESS));
    assert.equal(toldRows(message), MESSAGE_FOLDED_LINES);
});

test("Pi's tool-output toggle opens and closes a folded message", (t) => {
    const { message } = foldedMessage(t);

    message.setExpanded(true);
    assert.equal(toldRows(message), MESSAGE_FOLD_OVER + 1);
    message.setExpanded(false);
    assert.equal(toldRows(message), MESSAGE_FOLDED_LINES);
});

test("a message with an empty text shows only its name", (t) => {
    const { runtime, work } = openTurn(t);
    const message = addPlain(runtime, "");
    work("b");
    lines(runtime.chat);

    assert.deepEqual(trimmedLines(message), [" ● subagent-notify"]);
});

test("escape sequences and line breaks in a message's name and text never reach the terminal", (t) => {
    const { runtime, work } = openTurn(t);
    const message = addPlain(runtime, "one\x1b[2Jtwo\x1b]0;title\x07\rthree", {
        type: "bad\x1b[2J\nname",
    });
    work("b");
    lines(runtime.chat);

    const rows = message.render(120);

    for (const row of rows) assert.doesNotMatch(row, /\x1b\[2J|\x1b\]0;|\x07|[\r\n]/);
    assert.match(rows.map(stripVTControlCharacters).join("\n"), /bad ?name[^]*onetwo/);
});

test("a message an extension draws keeps its look beside the rail, marked once and never folded", (t) => {
    const { runtime, work } = openTurn(t);
    const own = numberedLines("own", 20).split("\n");
    const message = addPlain(runtime, "unused", {
        renderer: () => new Text(own.join("\n"), 0, 0),
    });
    work("b");
    addReply(runtime);

    const rows = trimmedLines(runtime.chat);
    assertOneBox(rows, own);
    assert.deepEqual(trimmedLines(message), [
        " │",
        ` ● ${own[0]}`,
        ...own.slice(1).map((line) => ` │ ${line}`),
    ]);
    const raw = message.render(120).join("\n");
    assert.ok(raw.includes(greyMark(runtime.theme)), JSON.stringify(raw));
});

test("status lines and Pi's own components get no mark on the rail", (t) => {
    const { runtime, work } = openTurn(t);
    const status = addStatus(runtime);
    const bash = new BashExecutionComponent("make all", runtime.tui as never);
    bash.setComplete(0, false);
    add(runtime, bash);
    work("b");
    lines(runtime.chat);

    for (const component of [status, bash])
        for (const row of trimmedLines(component)) assert.match(row, /^ │/);
});

test("a message without a renderer keeps Pi's box outside narrative, also once on screen", async (t) => {
    const { runtime, work } = openTurn(t);
    const message = addPlain(runtime);
    work("b");
    addReply(runtime);
    const shown = () => {
        const text = output(message);
        return { box: text.includes("[subagent-notify]"), row: /● subagent-notify/.test(text) };
    };
    const row = { box: false, row: true };
    const box = { box: true, row: false };

    assert.deepEqual(shown(), row);
    for (const [mode, expected] of [
        ["on", box],
        ["narrative", row],
        ["off", box],
        ["narrative", row],
    ] as const) {
        await switchMode(runtime, runtime.mounted, mode);
        assert.deepEqual(shown(), expected, mode);
    }

    runtime.mounted.dispose();
    assert.deepEqual(shown(), box);
});

// ---------------------------------------------------------------------------------------------
// Turns the user stopped
// ---------------------------------------------------------------------------------------------
type Clock = ReturnType<typeof turnClock>;
const ABORTED_ROW = " Operation aborted";
const workedStep = (runtime: TurnFixture, clock: Clock) =>
    void addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
const failedBash = (runtime: TurnFixture, command: string) =>
    fail(runtime.add("bash", { command }, undefined, false));
const failedEdit = (runtime: TurnFixture) =>
    fail(runtime.add("edit", { path: "src/a.ts" }, editResult(1, 0), false));
const addStopped = (runtime: TurnFixture, content: TurnBlock[]) =>
    addAssistant(runtime, turnMessage(content, "aborted"));

/** Ways to stop in the middle of a call, by what draws the turn's last row. */
const STOPPED_IN_CALL: {
    name: string;
    build: (runtime: TurnFixture, clock: Clock) => void;
    last: RegExp;
    foot: string;
}[] = [
    {
        name: "a round below the text of the stopped message",
        build: (runtime) => {
            addStopped(runtime, [{ type: "text", text: "Looking." }, callBlock("bash")]);
            failedBash(runtime, "b");
        },
        last: /Ran 1 command {2}b/,
        foot: " ╰─━──── 1 call · 1 failed",
    },
    {
        name: "a round below the thought that heads the turn",
        build: (runtime) => {
            addStopped(runtime, [{ type: "thinking", thinking: "plan" }, callBlock("bash")]);
            failedBash(runtime, "b");
        },
        last: /Ran 1 command {2}b/,
        foot: " ╰─━──── 1 call · 1 failed",
    },
    {
        name: "a round that ran on through a wordless stopped message",
        build: (runtime, clock) => {
            workedStep(runtime, clock);
            addStopped(runtime, [callBlock("bash")]);
            failedBash(runtime, "b");
        },
        last: /Ran 2 commands {2}a, b/,
        foot: " ╰─━━──── 2 calls · 1 failed",
    },
    {
        name: "an edit card",
        build: (runtime, clock) => {
            workedStep(runtime, clock);
            addStopped(runtime, [editCallBlock("cut-edit", "src/a.ts")]);
            failedEdit(runtime);
        },
        last: /⎿ {2}boom/,
        foot: " ╰─━━──── 2 calls · 1 failed",
    },
    {
        name: "a round and an edit card of parallel calls",
        build: (runtime) => {
            addStopped(runtime, [
                { type: "text", text: "Looking." },
                callBlock("bash"),
                editCallBlock("cut-edit", "src/a.ts"),
            ]);
            failedBash(runtime, "b");
            failedEdit(runtime);
        },
        last: /⎿ {2}boom/,
        foot: " ╰─━━──── 2 calls · 2 failed",
    },
];

test("a turn stopped in a call closes once, right below its last row", async (t) => {
    for (const { name, build, last, foot } of STOPPED_IN_CALL)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            addUser(runtime);
            build(runtime, clock);
            const rows = spineRows(runtime);
            const at = assertEndsAtFoot(rows);
            assert.equal(rows[at], foot, rows.join("\n"));
            assert.match(rows[at - 1]!, last, rows.join("\n"));
            assert.ok(!rows.includes(ABORTED_ROW), rows.join("\n"));
            // The row belongs to the component's drawing, so drawing again must not stack it.
            assert.deepEqual(spineRows(runtime), rows);
        });
});

test("a turn stopped outside a call closes right above Pi's notice", async (t) => {
    const cases: { name: string; content: TurnBlock[]; worked: boolean; foot: string }[] = [
        { name: "empty message after work", content: [], worked: true, foot: " ╰─━──── 1 call" },
        {
            name: "a thought after work",
            content: [{ type: "thinking", thinking: "hmm" }],
            worked: true,
            foot: " ╰─━──── 1 call",
        },
        {
            name: "a thought with no work",
            content: [{ type: "thinking", thinking: "hmm" }],
            worked: false,
            foot: " ╰─",
        },
    ];
    for (const { name, content, worked, foot } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            addUser(runtime);
            if (worked) workedStep(runtime, clock);
            addStopped(runtime, content);
            const rows = spineRows(runtime);
            assert.deepEqual(footRows(rows), [foot], rows.join("\n"));
            assert.deepEqual(rows.slice(-2), [foot, ABORTED_ROW], rows.join("\n"));
            assert.notEqual(rows.at(-3), "", "the closing row takes the gap's place");
        });
});

test("a stopped turn that the agent goes on with closes once, over all its calls", async (t) => {
    const stops = [
        ...STOPPED_IN_CALL,
        {
            name: "a stop outside a call",
            build: (runtime: TurnFixture, clock: Clock) => {
                workedStep(runtime, clock);
                addStopped(runtime, []);
            },
        },
    ];
    for (const { name, build } of stops)
        for (const ending of ["a reply", "another stop"] as const)
            await t.test(`${name}, then ${ending}`, (t) => {
                const runtime = fixture(t, "narrative");
                const clock = turnClock(t);
                addUser(runtime);
                build(runtime, clock);
                // Rendered between the steps, as on screen, so stale rows and totals would show.
                const stopped = footRows(spineRows(runtime));
                assert.equal(stopped.length, 1);
                const calls = Number(/(\d+) calls?/.exec(stopped[0]!)![1]);

                addNotice(runtime);
                addCalling(runtime, ["bash"]);
                runtime.add("bash", { command: "c" }, undefined, false);
                const open = spineRows(runtime);
                assert.deepEqual(footRows(open), [], open.join("\n"));

                if (ending === "a reply") addReply(runtime);
                else {
                    addStopped(runtime, [callBlock("bash")]);
                    failedBash(runtime, "d");
                }
                const rows = spineRows(runtime);
                const feet = footRows(rows);
                assert.equal(feet.length, 1, rows.join("\n"));
                const expected = calls + (ending === "a reply" ? 1 : 2);
                assert.match(feet[0]!, new RegExp(` ${expected} calls\\b`), rows.join("\n"));
                if (ending === "a reply")
                    assert.deepEqual(rows.slice(-2), [feet[0], "  Fine."], rows.join("\n"));
                else assert.equal(assertEndsAtFoot(rows), rows.indexOf(feet[0]!));
            });
});

test("a message sent after a stop opens a new turn below the stopped one's closing row", async (t) => {
    const cases = [
        { name: "stopped in a call", content: () => [callBlock("bash")], calls: 2 },
        { name: "stopped outside a call", content: () => [], calls: 1 },
    ];
    for (const { name, content, calls } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            addUser(runtime);
            workedStep(runtime, clock);
            addStopped(runtime, content());
            if (calls === 2) failedBash(runtime, "b");
            const above = spineRows(runtime);
            sendMessage(runtime, "next question");
            workedStep(runtime, clock);
            const rows = spineRows(runtime);
            assert.deepEqual(rows.slice(0, above.length), above, rows.join("\n"));
            assert.match(rows[rowOf(rows, "next question")]!, /^ ╭─ YOU ❯ next question/);
            const feet = footRows(rows);
            assert.equal(feet.length, 1, rows.join("\n"));
            assert.match(feet[0]!, new RegExp(` ${calls} calls?\\b`));
        });
});

test("a closing voice below a turn stopped in a call draws its only closing row", async (t) => {
    for (const { name, build, foot } of STOPPED_IN_CALL)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            addUser(runtime);
            build(runtime, clock);
            spineRows(runtime);
            addVoice(runtime, { ...WATCH, place: "closes", status: "paused" });
            const rows = spineRows(runtime);
            const at = assertEndsAtFoot(rows);
            assert.ok(at > rowOf(rows, "WATCH"), rows.join("\n"));
            assert.equal(rows[at], foot, rows.join("\n"));
        });
});

for (const content of ["a call alone", "a thought and a call"] as const) {
    test(`a live turn gets its closing row when the user stops ${content}`, (t) => {
        const runtime = fixture(t, "narrative");
        const clock = turnClock(t);
        startTurn(runtime);
        addUser(runtime);
        workedStep(runtime, clock);
        const blocks = [callBlock("bash")];
        if (content === "a thought and a call")
            blocks.unshift({ type: "thinking", thinking: "look" });
        const message = turnMessage(blocks);
        const assistant = addAssistant(runtime, message);
        assistant.updateContent(message, true);
        const card = runtime.add("bash", { command: "b" }, undefined, false, true);
        assert.deepEqual(footRows(spineRows(runtime)), [], "the call is still pending");

        message.stopReason = "aborted";
        assistant.updateContent(message, false);
        fail(card);
        const rows = spineRows(runtime);
        const at = assertEndsAtFoot(rows);
        assert.match(rows[at]!, / 2 calls · 1 failed\b/, rows.join("\n"));
        runtime.emit("agent_end", {});
        assert.equal(assertEndsAtFoot(spineRows(runtime)), at);
    });
}

test("a stop leaves answered text, a turn with nothing done and a failure as they were", async (t) => {
    const cases: {
        name: string;
        worked: boolean;
        content: TurnBlock[];
        stopReason: string;
        tail: string[];
        feet: number;
    }[] = [
        {
            name: "text answered before the stop",
            worked: true,
            content: [{ type: "text", text: "Partial" }],
            stopReason: "aborted",
            tail: [" ╰─━──── 1 call", "  Partial", "", ABORTED_ROW],
            feet: 1,
        },
        {
            name: "no work and no thought",
            worked: false,
            content: [],
            stopReason: "aborted",
            tail: ["", ABORTED_ROW],
            feet: 0,
        },
        {
            name: "a failed message after work",
            worked: true,
            content: [],
            stopReason: "error",
            tail: ["", " Error: provider fell over"],
            feet: 0,
        },
    ];
    for (const { name, worked, content, stopReason, tail, feet } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            addUser(runtime);
            if (worked) workedStep(runtime, clock);
            const message = turnMessage(content, stopReason);
            if (stopReason === "error") message.errorMessage = "provider fell over";
            addAssistant(runtime, message);
            const rows = spineRows(runtime);
            assert.deepEqual(rows.slice(-tail.length), tail, rows.join("\n"));
            assert.equal(footRows(rows).length, feet, rows.join("\n"));
        });
});

test('a stopped turn tells no totals in the "on" display and tells them again back in narrative', async (t) => {
    for (const inCall of [true, false])
        await t.test(inCall ? "stopped in a call" : "stopped outside a call", async (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            addUser(runtime);
            workedStep(runtime, clock);
            addStopped(runtime, inCall ? [callBlock("bash")] : []);
            if (inCall) failedBash(runtime, "b");
            const narrative = spineRows(runtime);
            assert.equal(footRows(narrative).length, 1, narrative.join("\n"));

            await switchMode(runtime, runtime.mounted, "on");
            assert.doesNotMatch(spineRows(runtime).join("\n"), /\d+ calls?\b/);

            await switchMode(runtime, runtime.mounted, "narrative");
            assert.deepEqual(footRows(spineRows(runtime)), footRows(narrative));
        });
});

// ---------------------------------------------------------------------------------------------
// Rows at rest: a done row returns the same array until something it shows changes
// ---------------------------------------------------------------------------------------------
/** One frame as Pi draws it: the chat, then the extension's widget. */
const drawFrame = (runtime: TurnFixture) => {
    const rows = runtime.chat.render(120);
    for (const widget of runtime.widgets.values()) widget.render(120);
    return rows;
};
/** Two frames, so whatever can rest does; the rows of one component as the second shows them. */
const settledRows = (runtime: TurnFixture, component: Component) => {
    drawFrame(runtime);
    drawFrame(runtime);
    return component.render(120);
};

for (const mode of ["on", "narrative"] as const) {
    test(`${mode}: adding rows does not look at the earlier messages again`, (t) => {
        const readsWhileAdding = (count: number) => {
            const runtime = fixture(t, mode as "on");
            const clock = turnClock(t);
            addUser(runtime);
            const { assistant } = addStep(runtime, clock, { thought: "first", command: "a" });
            drawFrame(runtime);
            const probed = assistant as unknown as { lastMessage: AssistantMessage };
            const message = probed.lastMessage;
            let reads = 0;
            Object.defineProperty(probed, "lastMessage", {
                configurable: true,
                get() {
                    reads++;
                    return message;
                },
                set() {},
            });
            for (let index = 0; index < count; index++)
                addStep(runtime, clock, { thought: "next", command: "b" });
            const total = reads;
            // Hosts patch Pi's classes globally, so only one may be mounted at a time.
            runtime.mounted.dispose();
            return total;
        };

        const expected = readsWhileAdding(40);
        const actual = readsWhileAdding(160);

        assert.equal(actual, expected);
    });

    test(`${mode}: frames drawn while a chat grows do not change what it shows in the end`, (t) => {
        const clock = turnClock(t);
        const build = (framed: boolean) => {
            const runtime = fixture(t, mode as "on");
            const frame = () => void (framed && drawFrame(runtime));
            const step = (command: string) =>
                addStep(runtime, clock, { thought: `plan ${command}`, command, elapsed: 1000 });
            const additions = [
                () => startTurn(runtime),
                () => addUser(runtime),
                () => step("a"),
                () => step("b"),
                () => addEditTurn(runtime, clock, "file.ts"),
                () => runtime.add("edit", { path: "file.ts" }, undefined, false),
                () => addCompaction(runtime),
                () => step("c"),
                () => addRecordEntry(runtime),
                () => step("d"),
                () => addNotice(runtime),
                () => step("e"),
                () => addReply(runtime),
                () => runtime.emit("agent_end", {}),
                () => startTurn(runtime),
                () => sendMessage(runtime, "go on"),
                () => step("f"),
                () => addReply(runtime),
            ];
            for (const add of additions) {
                add();
                frame();
            }
            const shown = { rows: normalizedRows(runtime), kinds: kinds(runtime) };
            runtime.mounted.dispose();
            return shown;
        };

        const expected = build(false);
        const actual = build(true);

        assert.deepEqual(actual.kinds, expected.kinds);
        assert.deepEqual(actual.rows, expected.rows);
    });

    test(`${mode}: the rows of a finished turn stay the same arrays while the next turn grows`, (t) => {
        const runtime = fixture(t, mode as "on");
        const clock = turnClock(t);
        let asked = 0;
        t.after(
            registerToolPresenters({
                lune_probe: {
                    version: 1,
                    presentHeading: () => {
                        asked++;
                        return { summary: "probe" };
                    },
                },
            }),
        );
        const step = (command: string) =>
            addStep(runtime, clock, { thought: `plan ${command}`, command, elapsed: 1000 });
        startTurn(runtime);
        addUser(runtime);
        step("a");
        addCalling(runtime, ["lune_probe"]);
        runtime.add("lune_probe", {}, undefined, false);
        step("b");
        addEditTurn(runtime, clock, "file.ts");
        runtime.add("edit", { path: "file.ts" }, undefined, false);
        addReply(runtime);
        runtime.emit("agent_end", {});
        drawFrame(runtime);
        const finished = [...runtime.chat.children];
        startTurn(runtime);
        sendMessage(runtime, "go on");
        step("c");
        drawFrame(runtime);
        drawFrame(runtime);
        const expected = finished.map((row) => row.render(120));
        const askedBefore = asked;
        assert.ok(askedBefore > 0, "the presenter drew turn 1");

        for (const add of [() => step("d"), () => step("e"), () => addReply(runtime)]) {
            add();
            clock.advance(1000);
            drawFrame(runtime);
            drawFrame(runtime);
            finished.forEach((row, index) =>
                assert.equal(
                    row.render(120),
                    expected[index],
                    `row ${index}, a ${row.constructor.name}`,
                ),
            );
        }
        assert.equal(asked, askedBefore);
    });
}

for (const mode of ["on", "narrative"] as const) {
    test(`${mode}: every settled row shows the colors of a switched theme`, (t) => {
        const clock = turnClock(t);
        const build = () => {
            const runtime = fixture(t, mode as "on");
            addUser(runtime);
            const step = (command: string) =>
                addStep(runtime, clock, {
                    thought: "plan",
                    command,
                    elapsed: 1000,
                    prose: "Looking.",
                });
            step("a");
            runtime.chat.addChild(new Spacer(1));
            step("b");
            addCompaction(runtime);
            addEditTurn(runtime, clock, "file.ts");
            runtime.add("edit", { path: "file.ts" }, undefined, false);
            addReply(runtime);
            return runtime;
        };
        const rowsOf = (runtime: TurnFixture) =>
            runtime.chat.children.map((child) => child.render(120));
        const switchTheme = (runtime: TurnFixture) => {
            const theme = createPalette("pi-core-light", runtime.theme);
            (runtime.context.ui as { theme: Theme }).theme = theme;
            setThemeInstance(theme);
            runtime.chat.invalidate();
            for (const widget of runtime.widgets.values()) widget.invalidate();
        };
        const fresh = build();
        switchTheme(fresh);
        drawFrame(fresh);
        const expected = rowsOf(fresh);
        fresh.mounted.dispose();

        const runtime = build();
        drawFrame(runtime);
        drawFrame(runtime);
        const before = rowsOf(runtime);
        switchTheme(runtime);
        drawFrame(runtime);
        const actual = rowsOf(runtime);

        assert.notDeepEqual(actual, before);
        assert.equal(actual.length, expected.length);
        actual.forEach((row, index) =>
            assert.deepEqual(
                row,
                expected[index],
                `row ${index}, a ${runtime.chat.children[index]!.constructor.name}`,
            ),
        );
    });
}

test("the hint of a settled row lights up under the pointer and goes out when it leaves", async (t) => {
    const cases: {
        name: string;
        mode: "on" | "narrative";
        build: (turn: TurnFixture) => Component;
    }[] = [
        { name: "a call's card", mode: "on", build: (runtime) => runtime.add("read") },
        {
            name: "a narrative round",
            mode: "narrative",
            build: (runtime) => {
                const first = runtime.add("bash", { command: "a" });
                runtime.add("bash", { command: "b" }, undefined, false);
                return runtime.target(first);
            },
        },
        {
            name: "a thought heading",
            mode: "narrative",
            build: (runtime) =>
                addStep(runtime, turnClock(t), {
                    thought: "plan\nmore detail",
                    command: "a",
                    elapsed: 1000,
                }).assistant,
        },
    ];
    for (const { name, mode, build } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, mode as "on");
            const row = build(runtime);
            addReply(runtime);
            const expected = settledRows(runtime, row);
            const hint = hintAt(row, /\[\+\] more/);
            assert.ok(hint.row >= 0, lines(row).join("\n"));

            mouse(row, "move", hint.row, hint.column);
            drawFrame(runtime);
            const lit = row.render(120);
            mouse(row, "move", hint.row, 1);
            drawFrame(runtime);
            const actual = row.render(120);

            assert.notDeepEqual(lit, expected);
            assert.deepEqual(actual, expected);
        });
});

for (const mode of ["on", "narrative"] as const) {
    test(`${mode}: opening a row by click closes the one a click opened in an earlier turn`, (t) => {
        const runtime = fixture(t, mode as "on");
        // Two calls make a round, which has a hint to open it in either display.
        const addRound = (name: string) => {
            const call = runtime.add("bash", { command: `echo ${name}` }, undefined, false);
            runtime.add("bash", { command: "true" }, undefined, false);
            return runtime.target(call);
        };
        const first = addRound("one");
        addReply(runtime);
        sendMessage(runtime, "go on");
        const second = addRound("two");
        const expected = settledRows(runtime, first);
        clickDisclosure(first);
        const opened = settledRows(runtime, first);

        clickDisclosure(second);
        drawFrame(runtime);
        const actual = first.render(120);

        assert.notDeepEqual(opened, expected);
        assert.deepEqual(actual, expected);
    });

    test(`${mode}: a settled message shows other content it is given`, (t) => {
        const runtime = fixture(t, mode as "on");
        addUser(runtime);
        const message = turnMessage([{ type: "text", text: "First answer." }], "stop");
        const assistant = addAssistant(runtime, message);
        settledRows(runtime, assistant);

        assistant.updateContent(
            { ...message, content: [{ type: "text", text: "Second answer." }] },
            false,
        );
        drawFrame(runtime);
        const actual = output(assistant);

        assert.match(actual, /Second answer\./);
        assert.doesNotMatch(actual, /First answer\./);
    });
}

test("a narrative round shows a result that comes or changes after later rows were added", async (t) => {
    for (const arrival of ["comes", "changes"] as const)
        await t.test(`the result ${arrival}`, (t) => {
            const runtime = fixture(t, "narrative");
            const result = (isError: boolean) => ({
                content: [{ type: "text" as const, text: "boom" }],
                details: undefined,
                isError,
            });
            const card = runtime.stream("bash", { command: "npm test" });
            card.markExecutionStarted();
            card.setArgsComplete();
            if (arrival === "changes") card.updateResult(result(false), false);
            const round = runtime.target(card);
            addAssistant(runtime, turnMessage([{ type: "text", text: "Meanwhile." }]));
            runtime.add("bash", { command: "echo later" }, undefined, false);
            settledRows(runtime, round);
            assert.doesNotMatch(output(round), /boom|failed/);

            card.updateResult(result(true), false);
            drawFrame(runtime);
            const actual = output(round);

            assert.match(actual, /boom|failed/);
        });
});

for (const mode of ["on", "narrative"] as const) {
    test(`${mode}: a settled codemode call shows a nested call that changes`, (t) => {
        const runtime = fixture(t, mode as "on");
        const card = runtime.add(
            "codemode",
            { code: "text(1);" },
            { content: [], details: { calls: [] } },
            false,
        );
        const row = runtime.target(card);
        addReply(runtime);
        settledRows(runtime, row);
        assert.doesNotMatch(output(row), /nested\.ts/);
        const { toolCallId } = card as unknown as { toolCallId: string };
        const nested = { toolCallId: "nested", parentToolCallId: toolCallId, toolName: "read" };

        runtime.emit("tool_execution_start", { ...nested, args: { path: "nested.ts" } });
        drawFrame(runtime);
        const started = output(row);
        runtime.emit("tool_execution_end", { ...nested, isError: true });
        drawFrame(runtime);
        const ended = output(row);

        assert.match(started, /nested\.ts/);
        assert.doesNotMatch(started, /failed/);
        assert.match(ended, /failed/);
    });

    for (const moment of ["between two frames", "between the chat and the widget"] as const) {
        test(`${mode}: a presenter registered ${moment}, then released, shows on drawn rows`, (t) => {
            const runtime = fixture(t, mode as "on");
            const card = runtime.add("lune_probe", {}, undefined, false);
            const row = runtime.target(card);
            addReply(runtime);
            const expected = settledRows(runtime, row);
            const change = (apply: () => void) => {
                if (moment === "between two frames") apply();
                else {
                    runtime.chat.render(120);
                    apply();
                    for (const widget of runtime.widgets.values()) widget.render(120);
                }
                drawFrame(runtime);
                return row.render(120);
            };

            let release = () => {};
            t.after(() => release());
            const registered = change(() => {
                release = registerToolPresenters({
                    lune_probe: {
                        version: 1,
                        presentHeading: () => ({ summary: "PRESENTED" }),
                    },
                });
            });
            const released = change(() => release());

            assert.match(stripVTControlCharacters(registered.join("\n")), /PRESENTED/);
            assert.deepEqual(released, expected);
        });
    }
}

test("a narrative heading that was drawn adds a thought of a later message to its time", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    const { assistant } = addStep(runtime, clock, {
        thought: "first plan",
        command: "a",
        elapsed: 1000,
    });
    settledRows(runtime, assistant);
    assert.match(thoughtRows(runtime)[0]!, /Thought for 1\.0s/);
    const later = turnMessage([
        { type: "thinking", thinking: "second plan" },
        toolCallBlock("call-later", "b"),
    ]);
    addAssistant(runtime, later);
    const think = (type: "thinking_start" | "thinking_end") => {
        runtime.emit("message_update", {
            message: later,
            assistantMessageEvent: { type, contentIndex: 0 },
        });
        drawFrame(runtime);
    };

    think("thinking_start");
    clock.advance(2000);
    think("thinking_end");
    runtime.emit("message_end", { message: later });
    drawFrame(runtime);
    const actual = output(assistant);

    assert.match(actual, /Thought for 3\.0s/);
});

/** A notice whose text can change; Pi builds its content anew when it is invalidated. */
const addChangingNotice = (runtime: TurnFixture) => {
    const text = { summary: "npm test" };
    const message = noticeMessage();
    const notice = new CustomMessageComponent(message, (_message, options) =>
        published().renderActivity(
            {
                title: "notice",
                told: TOLD,
                entries: [{ name: "bash", status: "done", summary: text.summary }],
            },
            { expanded: options.expanded, key: message },
            runtime.theme,
        ),
    );
    runtime.chat.addChild(notice);
    return { notice, text };
};

test("a notice at rest opens and closes by click and by Pi's toggle, and shows new content", (t) => {
    const { runtime } = closedTurn(t);
    const { notice, text } = addChangingNotice(runtime);
    const closed = settledRows(runtime, notice);
    const next = (apply: () => void) => {
        apply();
        drawFrame(runtime);
        return notice.render(120);
    };

    const clicked = next(() => clickLabel(notice, SHOW_MORE));
    const clickedShut = next(() => clickLabel(notice, SHOW_LESS));
    const toggled = next(() => notice.setExpanded(true));
    const toggledShut = next(() => notice.setExpanded(false));
    const rebuilt = next(() => {
        text.summary = "npm run build";
        notice.invalidate();
    });

    assert.notDeepEqual(clicked, closed);
    assert.deepEqual(clickedShut, closed);
    assert.notDeepEqual(toggled, closed);
    assert.deepEqual(toggledShut, closed);
    assert.match(stripVTControlCharacters(rebuilt.join("\n")), /npm run build/);
});

test("a round at rest shows the new content of a notice it tells", (t) => {
    const runtime = fixture(t, "narrative");
    const first = runtime.add("bash", { command: "echo one" });
    const { notice, text } = addChangingNotice(runtime);
    runtime.add("bash", { command: "echo two" }, undefined, false);
    const round = runtime.target(first);
    addReply(runtime);
    settledRows(runtime, round);

    text.summary = "npm run build";
    notice.invalidate();
    drawFrame(runtime);
    const actual = output(round);

    assert.match(actual, /npm run build/);
});

for (const mode of ["on", "narrative"] as const) {
    test(`${mode}: disposing gives calls and messages at rest Pi's own drawing back`, (t) => {
        const runtime = fixture(t, mode as "on");
        const message = turnMessage([
            { type: "thinking", thinking: "plan" },
            { type: "text", text: "Looking." },
            callBlock("read"),
        ]);
        const assistant = addAssistant(runtime, message);
        const args = { path: "file.ts" };
        const result = {
            content: [{ type: "text" as const, text: "first line" }],
            details: undefined,
        };
        const card = runtime.add("read", args, result, false);
        addReply(runtime);
        settledRows(runtime, assistant);
        settledRows(runtime, card);

        runtime.mounted.dispose();

        const native = new ToolExecutionComponent(
            "read",
            (card as unknown as { toolCallId: string }).toolCallId,
            args,
            { showImages: false },
            createReadToolDefinition(process.cwd()) as ToolRenderers,
            runtime.tui as never,
            process.cwd(),
        );
        native.markExecutionStarted();
        native.setArgsComplete();
        native.updateResult({ ...result, isError: false }, false);
        const expectedCard = native.render(120);
        const expectedMessage = new AssistantMessageComponent(
            message,
            true,
            getMarkdownTheme(),
        ).render(120);
        const actualCard = card.render(120);
        const actualMessage = assistant.render(120);
        assert.deepEqual(actualCard, expectedCard);
        assert.deepEqual(actualMessage, expectedMessage);
    });
}

test("the last rows stand beside the line again when the agent goes on without a new row", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    addUser(runtime);
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    const added = [new Spacer(1), addStatus(runtime), addDrawnCard(runtime)];
    const last = () => {
        drawFrame(runtime);
        return added.map((row) => trimmedLines(row));
    };
    last();
    const expected = last();
    runtime.emit("agent_end", {});
    last();
    const stopped = last();

    runtime.emit("agent_start", {});
    const actual = last();

    assert.notDeepEqual(stopped, expected);
    assert.deepEqual(actual, expected);
});

test("an opened heading tells the final content a later settled message is given", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    const step = (thought: string) =>
        addStep(runtime, clock, { thought, command: "a", elapsed: 1000 });
    const first = step("opening idea");
    const later = step("drafted idea");
    addReply(runtime);
    drawFrame(runtime);
    clickDisclosure(first.assistant);
    settledRows(runtime, first.assistant);
    assert.match(output(first.assistant), /drafted idea/);
    const final: AssistantMessage = {
        ...later.message,
        content: later.message.content.map((block) =>
            block.type === "thinking" ? { ...block, thinking: "revised idea" } : block,
        ),
    };

    later.assistant.updateContent(final, false);
    drawFrame(runtime);
    const actual = output(first.assistant);

    assert.match(actual, /revised idea/);
    assert.doesNotMatch(actual, /drafted idea/);
});

test("a round at rest shows the thought that starts in a message already on screen", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    const { card } = addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    const round = runtime.target(card);
    // Some providers never stream the text of a thought.
    const later = turnMessage([{ type: "thinking", thinking: "" }]);
    addAssistant(runtime, later);
    settledRows(runtime, round);
    assert.doesNotMatch(output(round), /Thinking\b/);

    runtime.emit("message_update", {
        message: later,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    drawFrame(runtime);
    const actual = output(round);

    assert.match(actual, /Thinking\b/);
});

test("a call of an earlier turn shows what a record of a later turn reports about it", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    t.after(
        registerToolPresenters({
            lune_spawn: {
                version: 1,
                presentHeading: () => ({
                    summary: "review",
                    subjects: [{ id: "agent-1", label: "review" }],
                }),
            },
        }),
    );
    addUser(runtime);
    const opening = addCalling(runtime, ["lune_spawn"]);
    const card = runtime.add("lune_spawn", {}, undefined, false);
    const round = runtime.target(card);
    addAssistant(runtime, replyTo(opening));
    sendMessage(runtime, "go on");
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    settledRows(runtime, round);
    assert.doesNotMatch(output(round), /crashed/);

    const message = noticeMessage();
    const record: LuneRecord = {
        title: "Agent finished",
        stage: "agent",
        status: "failed",
        summary: "review",
        subjects: [{ id: "agent-1", label: "review", status: "failed", detail: "crashed" }],
        blocks: [],
    };
    runtime.chat.addChild(
        new CustomMessageComponent(
            message,
            (_message, options) =>
                new ThemedCard("renderRecord", () => record, {
                    expanded: options.expanded,
                    key: message,
                    theme: runtime.theme,
                    plain: new Text("Agent finished", 0, 0),
                }),
        ),
    );
    drawFrame(runtime);
    const actual = output(round);

    assert.match(actual, /crashed/);
});

test("Pi's toggle opens and closes the box of a notice that a round at rest tells", (t) => {
    const { runtime, notice } = noticeRound(t);
    const toggle = (expanded: boolean) => {
        (notice as unknown as { setExpanded(value: boolean): void }).setExpanded(expanded);
        drawFrame(runtime);
        return lines(runtime.chat);
    };
    drawFrame(runtime);
    settledRows(runtime, notice);
    const expected = lines(runtime.chat);
    const box = /● notice\b/;

    const opened = toggle(true);
    const closed = toggle(false);

    // Below the rows of the collapsed round, which are drawn above it.
    const boxAt = onlyRow(opened, box);
    assert.ok(boxAt > onlyRow(opened, /Finished 1 shell/), opened.join("\n"));
    assert.deepEqual(closed, expected);
});

test("a narrative heading of changes counts a second file once its path has streamed", (t) => {
    const runtime = fixture(t, "narrative");
    const first = runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
    const second = runtime.add("edit", {}, { content: [], details: undefined }, false, true);
    settledRows(runtime, first);
    assert.ok(nonBlank(first)[0]!.includes("Update(src/a.ts)"), output(first));

    second.updateArgs({ path: "src/b.ts" });
    drawFrame(runtime);
    drawFrame(runtime);
    const actual = nonBlank(first)[0]!;

    assert.ok(actual.includes(`Update(${changeFiles(2)})`), actual);
});

test("a notice left open gets its own box back when Pi's toggle folds its round", async (t) => {
    const cases: { name: string; fold: (group: Component) => void }[] = [
        {
            name: "toggled on the round",
            fold: (group) => (group as Expandable).setExpanded(false),
        },
        {
            name: "toggled on every call of the round",
            fold: (group) => {
                for (const call of (group as Container).children)
                    (call as Expandable).setExpanded(false);
            },
        },
    ];
    for (const { name, fold } of cases)
        await t.test(name, (t) => {
            const { runtime, notice, group } = noticeRound(t);
            (group as Expandable).setExpanded(true);
            (notice as unknown as Expandable).setExpanded(true);
            settledRows(runtime, notice);
            assert.deepEqual(lines(notice), []);
            onlyRow(lines(group), /● notice\b/);

            fold(group);
            drawFrame(runtime);
            const actual = lines(runtime.chat);

            const boxAt = onlyRow(actual, /● notice\b/);
            assert.ok(boxAt > onlyRow(actual, /Finished 1 shell/), actual.join("\n"));
            assert.match(output(notice), /● notice\b/);
        });
});

// ---------------------------------------------------------------------------------------------
// Turns followed row by row
// ---------------------------------------------------------------------------------------------
/** Counts how often a row of the chat is looked up at its place. */
const countReads = (runtime: TurnFixture, index: number) => {
    const { children } = runtime.chat;
    let row = children[index]!;
    let reads = 0;
    Object.defineProperty(children, index, {
        configurable: true,
        enumerable: true,
        get() {
            reads++;
            return row;
        },
        set(value: Component) {
            row = value;
        },
    });
    return () => reads;
};
/** One turn as Pi places it, below its own blank row. */
const addTurn = (runtime: TurnFixture, clock: ReturnType<typeof turnClock>, calls: boolean) => {
    sendMessage(runtime, "go on");
    if (calls) addStep(runtime, clock, { thought: "plan", command: "a" });
    addReply(runtime);
};

for (const mode of ["on", "narrative"] as const) {
    for (const calls of [true, false]) {
        const chat = calls ? "with calls" : "without calls";
        test(`${mode}: adding turns ${chat} does not look at the first row again`, (t) => {
            const clock = turnClock(t);
            const readsWhileAdding = (turns: number) => {
                const runtime = fixture(t, mode as "on");
                // Pi puts no gap above the first entry.
                addUser(runtime);
                if (calls) addStep(runtime, clock, { thought: "plan", command: "a" });
                addReply(runtime);
                drawFrame(runtime);
                const reads = countReads(runtime, 0);
                for (let turn = 0; turn < turns; turn++) addTurn(runtime, clock, calls);
                const total = reads();
                runtime.mounted.dispose();
                return total;
            };

            const expected = readsWhileAdding(40);
            const actual = readsWhileAdding(160);

            assert.equal(actual, expected);
        });
    }

    test(`${mode}: the first drawing of many turns reads the last row no more for more turns`, (t) => {
        const clock = turnClock(t);
        const readsWhileDrawing = (turns: number) => {
            const runtime = fixture(t, mode as "on");
            for (let turn = 0; turn < turns; turn++) addTurn(runtime, clock, true);
            const reads = countReads(runtime, runtime.chat.children.length - 1);
            drawFrame(runtime);
            const total = reads();
            runtime.mounted.dispose();
            return total;
        };

        const expected = readsWhileDrawing(40);
        const actual = readsWhileDrawing(160);

        assert.equal(actual, expected);
    });
}

test("the rail under a message follows its height when Pi's toggle opens it", async (t) => {
    const cases: { name: string; open: (runtime: TurnFixture) => Component }[] = [
        {
            name: "a long message of the user's",
            open: (runtime) => {
                const message = numberedMessage(30);
                runtime.chat.addChild(message);
                return message;
            },
        },
        { name: "a /skill call", open: (runtime) => invokeSkill(runtime, "commit") },
        {
            name: "a long voice that opens work",
            open: (runtime) =>
                addVoice(runtime, {
                    ...WATCH,
                    place: "opens",
                    text: numberedLines("line", 30),
                }),
        },
    ];
    for (const { name, open } of cases)
        await t.test(name, (t) => {
            sendClock(t);
            const build = (unfolded: boolean) => {
                const runtime = fixture(t, "narrative");
                const message = open(runtime) as Component & Expandable;
                addStep(runtime, turnClock(t), { thought: "plan", command: "a" });
                addReply(runtime);
                if (unfolded) message.setExpanded(true);
                return { runtime, message };
            };
            /** The chat's raw rows, and the one right under the message. */
            const shown = ({ runtime, message }: ReturnType<typeof build>) => {
                drawFrame(runtime);
                const rows = [...drawFrame(runtime)];
                const below = runtime.chat.children.slice(
                    runtime.chat.children.indexOf(message) + 1,
                );
                return { rows, under: below.flatMap((row) => row.render(120))[0] };
            };
            const fresh = build(true);
            const expected = shown(fresh);
            fresh.runtime.mounted.dispose();
            const folded = build(false);
            const before = shown(folded);

            folded.message.setExpanded(true);
            const actual = shown(folded);

            assert.notEqual(actual.under, before.under);
            assert.deepEqual(actual.rows, expected.rows);
        });
});

/** A call that Pi has placed and that has no result yet. */
const startCall = (runtime: TurnFixture, name: string, args: Record<string, unknown>) =>
    runtime.add(name, args, { content: [], details: undefined }, false, true);
const finishCall = (card: ToolExecutionComponent, voice?: LuneVoice) =>
    card.updateResult({ ...watchResult(voice), isError: false }, false);
/** A message that thinks "plan one" and calls lune_watch, and before it bash, which finished. */
const addWatchingStep = (
    runtime: TurnFixture,
    clock: ReturnType<typeof turnClock>,
    calls: readonly string[] = ["bash", "lune_watch"],
) => {
    const message = turnMessage([
        { type: "thinking", thinking: "plan one" },
        ...calls.map(callBlock),
    ]);
    addAssistant(runtime, message);
    settleThinking(runtime, clock, message, 1000);
    const bash = calls.includes("bash") ? startCall(runtime, "bash", { command: "a" }) : undefined;
    const watching = startCall(runtime, "lune_watch", { label: "ci" });
    if (bash) finishCall(bash);
    return watching;
};

test("what a call says late shows as if it had said it before the later rows came", async (t) => {
    type Clock = ReturnType<typeof turnClock>;
    const step = (runtime: TurnFixture, clock: Clock, thought: string, command: string) =>
        addStep(runtime, clock, { thought, command, elapsed: 1000 });
    const cases: {
        name: string;
        voice: LuneVoice;
        /** What the message with the watch calls; bash and the watch unless told otherwise. */
        calls?: readonly string[];
        later: (runtime: TurnFixture, clock: Clock) => void;
        check: (rows: string[]) => void;
    }[] = [
        {
            name: "a voice that closes, then a message of the user's",
            voice: WAITING,
            later: (runtime, clock) => {
                sendMessage(runtime, "steer");
                step(runtime, clock, "plan two", "b");
            },
            check: (rows) => {
                const at = rowOf(rows, "╭─ YOU ❯ steer");
                assert.equal(rows[at - 1], "", rows.join("\n"));
                assert.match(rows[at - 2]!, /^ ╰─/, rows.join("\n"));
                assert.ok(onlyRow(rows, /^ ◐ Thought .*plan two/) > at, rows.join("\n"));
            },
        },
        {
            name: "a voice that closes, then a status line and a step",
            voice: WAITING,
            later: (runtime, clock) => {
                addStatus(runtime);
                step(runtime, clock, "plan two", "b");
            },
            check: (rows) => {
                onlyRow(rows, /^ ◐ Thought .*plan two/);
            },
        },
        {
            name: "a voice without a place, then an edit",
            voice: { ...WATCH, status: "noted" },
            later: (runtime) => {
                runtime.add("edit", { path: "src/a.ts" }, editResult(1, 1), false);
            },
            check: (rows) => {
                const card = rows.findIndex((row) => row.includes("Update(src/a.ts)"));
                const voice = rows.findIndex((row) => row.includes("WATCH"));
                assert.ok(voice >= 0 && card > voice, rows.join("\n"));
                assert.match(rows[card - 1]!, /^ │$/, rows.join("\n"));
            },
        },
        {
            name: "a voice that opens, then a step",
            voice: { ...WATCH, place: "opens", status: "armed" },
            later: (runtime, clock) => void step(runtime, clock, "plan two", "b"),
            check: (rows) => {
                assert.match(rows[rowOf(rows, "WATCH")]!, /^ ├─ .*WATCH/, rows.join("\n"));
            },
        },
        {
            name: "a voice that opens, then a step that speaks",
            voice: { ...WATCH, place: "opens", status: "armed" },
            later: (runtime, clock) =>
                void addStep(runtime, clock, {
                    thought: "plan two",
                    command: "b",
                    elapsed: 1000,
                    prose: "Watching now.",
                }),
            check: (rows) => {
                assert.match(rows[rowOf(rows, "WATCH")]!, /^ ├─ .*WATCH/, rows.join("\n"));
            },
        },
        {
            name: "a voice that opens on a call alone in its round, then a step that speaks",
            calls: ["lune_watch"],
            voice: { ...WATCH, place: "opens", status: "armed" },
            later: (runtime, clock) =>
                void addStep(runtime, clock, {
                    thought: "plan two",
                    command: "b",
                    elapsed: 1000,
                    prose: "Watching now.",
                }),
            check: (rows) => {
                assert.match(rows[rowOf(rows, "WATCH")]!, /^ ├─ .*WATCH/, rows.join("\n"));
            },
        },
        {
            name: "a voice that closes, but the run goes on before a message of the user's",
            voice: WAITING,
            later: (runtime, clock) => {
                step(runtime, clock, "plan two", "b");
                sendMessage(runtime, "steer");
                step(runtime, clock, "plan three", "c");
            },
            check: (rows) => {
                onlyRow(rows, /Thought\b/);
                onlyRow(rows, /^ ├─ YOU ❯ steer/);
                // Nothing is closed while the turn runs on.
                assert.deepEqual(footRows(rows), [], rows.join("\n"));
            },
        },
    ];
    for (const { name, voice, calls, later, check } of cases)
        await t.test(name, (t) => {
            const clock = turnClock(t);
            const build = (late: boolean) => {
                const runtime = fixture(t, "narrative");
                watchTool(t);
                startTurn(runtime);
                sendMessage(runtime, "go");
                const watching = addWatchingStep(runtime, clock, calls);
                if (!late) finishCall(watching, voice);
                later(runtime, clock);
                if (late) {
                    drawFrame(runtime);
                    drawFrame(runtime);
                    finishCall(watching, voice);
                }
                return runtime;
            };
            /** As the turn stands, once the reply came, and with the whole chat grouped anew. */
            const shown = (runtime: TurnFixture) => {
                const read = () => {
                    drawFrame(runtime);
                    drawFrame(runtime);
                    // The turn runs on, and the star of its live row turns with the clock.
                    const rows = normalizedRows(runtime).map((row) =>
                        row.replace(/[·✢✳✶✻✽] Thinking/, "* Thinking"),
                    );
                    return { rows, kinds: kinds(runtime) };
                };
                const open = read();
                const rows = trimmedRows(runtime);
                addReply(runtime);
                const replied = read();
                runtime.emit("session_tree", {});
                return { open, replied, regrouped: read(), rows };
            };
            const early = build(false);
            const expected = shown(early);
            early.mounted.dispose();

            const actual = shown(build(true));

            assert.deepEqual(actual.open, expected.open);
            assert.deepEqual(actual.replied, expected.replied);
            assert.deepEqual(actual.regrouped, expected.replied);
            check(actual.rows);
        });
});

test("a notice that comes while the closing call runs stays in its round, above the foot", async (t) => {
    const cases = [
        { name: "then a step that thinks", thinks: true },
        { name: "then a step without a thought", thinks: false },
    ];
    for (const { name, thinks } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            watchTool(t);
            startTurn(runtime);
            sendMessage(runtime, "go");
            const watching = addWatchingStep(runtime, clock);
            addNotice(runtime);
            drawFrame(runtime);
            finishCall(watching, WAITING);
            drawFrame(runtime);
            if (thinks)
                addStep(runtime, clock, { thought: "plan two", command: "b", elapsed: 1000 });
            else {
                addCalling(runtime, ["bash"]);
                runtime.add("bash", { command: "b" }, undefined, false);
            }
            drawFrame(runtime);

            const rows = trimmedRows(runtime);
            const rounds = runtime.chat.children.filter(
                (child) => child.constructor.name === "ToolGroup",
            );
            assert.equal(rounds.length, 2, rows.join("\n"));
            assert.match(output(rounds[0]!), /Finished 1 shell/);
            const foot = onlyRow(rows, /^ ╰─/);
            assert.ok(onlyRow(rows, /Finished 1 shell/) < foot, rows.join("\n"));
            assert.ok(onlyRow(rows, /Ran 1 command +b/) > foot, rows.join("\n"));
            if (thinks) assert.ok(onlyRow(rows, /^ ◐ Thought .*plan two/) > foot, rows.join("\n"));
        });
});

test("a message that says or thinks something between two of its calls splits their round", async (t) => {
    const cases = [
        { name: "a text", block: { type: "text", text: "Found it" }, told: /Found it/ },
        {
            name: "a thought",
            block: { type: "thinking", thinking: "plan two" },
            told: /Thought\b.*plan two/,
        },
    ] as const;
    for (const { name, block, told } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            startTurn(runtime);
            sendMessage(runtime, "go");
            addCalling(runtime, ["bash"]);
            runtime.add("bash", { command: "a" }, undefined, false);
            const message = turnMessage([]);
            const assistant = addAssistant(runtime, message);
            const stream = (...content: TurnBlock[]) => {
                const update = { ...message, content };
                assistant.updateContent(update, true);
                drawFrame(runtime);
                return update;
            };
            const announce = (
                type: "thinking_start" | "thinking_end" | "text_start" | "toolcall_start",
                update: AssistantMessage,
                contentIndex: number,
            ) =>
                runtime.emit("message_update", {
                    message: update,
                    assistantMessageEvent: { type, contentIndex },
                });

            const first = callBlock("bash");
            stream(first);
            runtime.add("bash", { command: "b" }, undefined, false);
            drawFrame(runtime);
            const started = stream(first, block);
            announce(block.type === "text" ? "text_start" : "thinking_start", started, 1);
            clock.advance(1000);
            if (block.type === "thinking") announce("thinking_end", started, 1);
            const last = stream(first, block, callBlock("bash"));
            announce("toolcall_start", last, 2);
            runtime.emit("message_end", { message: last });
            runtime.add("bash", { command: "c" }, undefined, false);
            drawFrame(runtime);

            const rows = trimmedRows(runtime);
            const before = onlyRow(rows, /Ran 2 commands +a, b/);
            const middle = onlyRow(rows, told);
            const after = onlyRow(rows, /Ran 1 command +c/);
            assert.ok(before < middle && middle < after, rows.join("\n"));
        });
});

test("a message Pi drops while it streams leaves the chat as if it never was", async (t) => {
    type Clock = ReturnType<typeof turnClock>;
    const cases: { name: string; goOn: (runtime: TurnFixture, clock: Clock) => void }[] = [
        { name: "with nothing after it", goOn: () => {} },
        {
            name: "with a step and a reply right away",
            goOn: (runtime, clock) => {
                addStep(runtime, clock, { thought: "plan two", command: "b", elapsed: 1000 });
                addReply(runtime);
            },
        },
        {
            name: "with a new message once the agent ended",
            goOn: (runtime, clock) => {
                runtime.emit("agent_end", {});
                sendMessage(runtime, "again");
                addStep(runtime, clock, { thought: "plan two", command: "b", elapsed: 1000 });
            },
        },
    ];
    for (const { name, goOn } of cases)
        await t.test(name, (t) => {
            const clock = turnClock(t);
            const build = (dropped: boolean) => {
                const runtime = fixture(t, "narrative");
                sendMessage(runtime, "go");
                addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
                // Runs beside the line only while something of the turn stands below it.
                addStatus(runtime);
                if (dropped) {
                    const message = addAssistant(
                        runtime,
                        turnMessage([{ type: "text", text: "Half way" }], "stop"),
                    );
                    drawFrame(runtime);
                    drawFrame(runtime);
                    runtime.chat.removeChild(message);
                }
                goOn(runtime, clock);
                drawFrame(runtime);
                drawFrame(runtime);
                const shown = { rows: normalizedRows(runtime), kinds: kinds(runtime) };
                runtime.mounted.dispose();
                return shown;
            };

            const expected = build(false);
            const actual = build(true);

            assert.deepEqual(actual, expected);
        });
});

test("a notice that speaks only later opens work as if it had spoken from the start", (t) => {
    const clock = turnClock(t);
    const build = (speaks: boolean) => {
        const runtime = fixture(t, "narrative");
        let speaking = speaks;
        sendMessage(runtime, "go");
        const message = noticeMessage("watch");
        const notice = new CustomMessageComponent(message, (_message, options) =>
            speaking
                ? published().renderVoice?.(
                      { ...WATCH, place: "opens" },
                      { expanded: options.expanded, key: message },
                      runtime.theme,
                  )
                : { render: () => [], invalidate() {} },
        );
        runtime.chat.addChild(notice);
        addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
        addReply(runtime);
        const shown = () => {
            drawFrame(runtime);
            drawFrame(runtime);
            return { rows: normalizedRows(runtime), kinds: kinds(runtime) };
        };
        const speak = () => {
            speaking = true;
            notice.invalidate();
        };
        return { runtime, shown, speak };
    };
    const spoken = build(true);
    const expected = spoken.shown();
    spoken.runtime.mounted.dispose();
    const late = build(false);
    const before = late.shown();

    late.speak();
    const actual = late.shown();

    assert.notDeepEqual(actual.rows, before.rows);
    assert.deepEqual(actual, expected);
});

for (const thought of [false, true]) {
    const above = thought ? "below a thought" : "with no thought above it";
    test(`a round after a compaction ${above} leaves a rail row only where its thought is untold`, (t) => {
        const runtime = fixture(t, "narrative");
        const clock = turnClock(t);
        sendMessage(runtime, "go");
        if (thought) addStep(runtime, clock, { thought: "plan one", command: "a" });
        else {
            addCalling(runtime, ["bash"]);
            runtime.add("bash", { command: "a" }, undefined, false);
        }
        addCompaction(runtime);
        addStep(runtime, clock, { thought: "plan two", command: "b", elapsed: 1000 });
        addReply(runtime);
        drawFrame(runtime);

        const rows = trimmedRows(runtime);
        const compaction = onlyRow(rows, COMPACTED_ROW);
        const round = onlyRow(rows, /Ran 1 command +b/);
        const between = rows.slice(compaction + 1, round).filter((row) => row !== "");
        // The rail row under the compaction comes first.
        assert.match(between[0]!, /^ │$/, rows.join("\n"));
        if (thought) {
            assert.doesNotMatch(rows.join("\n"), /plan two/);
            assert.equal(between.length, 1, rows.join("\n"));
        } else {
            assert.match(between[1]!, /Thought\b.*plan two/, rows.join("\n"));
            assert.equal(between.length, 2, rows.join("\n"));
        }
    });
}

for (const mode of ["on", "narrative"] as const) {
    test(`${mode}: a finished call whose presenter says it runs keeps moving until it is done`, (t) => {
        const runtime = fixture(t, mode as "on");
        const clock = turnClock(t);
        let status: "running" | "done" = "running";
        t.after(
            registerToolPresenters({
                lune_probe: { version: 1, presentHeading: () => ({ status }) },
            }),
        );
        const card = runtime.add("lune_probe", {}, undefined, false);
        const row = runtime.target(card);
        const first = settledRows(runtime, row);
        const nextFrame = () => {
            clock.advance(300);
            drawFrame(runtime);
            return row.render(120);
        };

        const moved = nextFrame();
        status = "done";
        card.updateResult({ content: [], details: undefined, isError: false }, false);
        const finished = settledRows(runtime, row);
        const actual = nextFrame();

        assert.notDeepEqual(moved, first);
        assert.equal(actual, finished);
    });
}

test("a chat that was there before the theme is grouped like one that grew under it", async (t) => {
    const clock = turnClock(t);
    watchTool(t);
    const build = (runtime: TurnFixture) => {
        const step = (thought: string, command: string) =>
            addStep(runtime, clock, { thought, command });
        sendMessage(runtime, "go");
        step("plan one", "a");
        step("plan two", "b");
        watch(runtime, "ci", WAITING);
        addStatus(runtime);
        step("plan three", "c");
        step("plan four", "d");
        addReply(runtime);
    };
    const shown = (runtime: TurnFixture) => {
        drawFrame(runtime);
        drawFrame(runtime);
        // A message on screen before the theme shows no time.
        const rows = normalizedRows(runtime).map((row) =>
            row.replace(/ +\d\d:\d\d $/, "").trimEnd(),
        );
        return { rows, kinds: kinds(runtime) };
    };
    const grown = fixture(t, "narrative");
    build(grown);
    const expected = shown(grown);
    grown.mounted.dispose();

    const runtime = fixture(t, "narrative");
    runtime.mounted.dispose();
    build(runtime);
    await remount(t, runtime);
    const actual = shown(runtime);

    assert.deepEqual(actual, expected);
});

test("work after a call's voice closed it is grouped as its own turn", async (t) => {
    const cases = [
        { name: "the watch speaks before the next message", late: false, drawn: false },
        { name: "the watch speaks right after the next message", late: true, drawn: false },
        { name: "the watch speaks once a frame showed the next message", late: true, drawn: true },
    ];
    for (const { name, late, drawn } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const clock = turnClock(t);
            watchTool(t);
            sendMessage(runtime, "go");
            const watching = addWatchingStep(runtime, clock);
            if (!late) finishCall(watching, WAITING);
            sendMessage(runtime, "steer");
            if (drawn) drawFrame(runtime);
            if (late) finishCall(watching, WAITING);
            addCalling(runtime, ["bash"]);
            runtime.add("bash", { command: "b" }, undefined, false);
            addStep(runtime, clock, { thought: "plan two", command: "c", elapsed: 1000 });
            addReply(runtime);
            const shown = () => {
                drawFrame(runtime);
                drawFrame(runtime);
                return { rows: normalizedRows(runtime), kinds: kinds(runtime) };
            };

            const expected = shown();
            const rows = trimmedRows(runtime);
            runtime.emit("session_tree", {});
            const actual = shown();

            const first = onlyRow(rows, /Ran 1 command +b$/);
            const heading = onlyRow(rows, /Thought\b.*plan two/);
            const second = onlyRow(rows, /Ran 1 command +c$/);
            assert.ok(first < heading && heading < second, rows.join("\n"));
            assert.deepEqual(actual, expected);
        });
});

/** Counts how often a row is asked to draw itself, below the wrapper that lets it rest. */
const countDraws = (row: Component) => {
    const prototype = Object.getPrototypeOf(row) as Component;
    const own = Object.getOwnPropertyDescriptor(prototype, "render");
    const draw = prototype.render;
    let draws = 0;
    prototype.render = function (this: Component, width: number) {
        if (this === row) draws++;
        return draw.call(this, width);
    };
    return {
        draws: () => draws,
        restore() {
            if (own) Object.defineProperty(prototype, "render", own);
            else delete (prototype as Partial<Component>).render;
        },
    };
};

test("a row at rest is not asked to draw itself until it is woken", async (t) => {
    type Row = { row: Component; wake: () => void };
    const result = { content: [], details: undefined, isError: true };
    const settledCall = (runtime: TurnFixture): Row => {
        const card = runtime.add("read", { path: "a.ts" }, undefined, false);
        return { row: card, wake: () => card.updateResult(result, false) };
    };
    const settledMessage = (runtime: TurnFixture): Row => {
        const message = turnMessage([{ type: "text", text: "First." }], "stop");
        const assistant = addAssistant(runtime, message);
        const content: TurnBlock[] = [{ type: "text", text: "Second." }];
        return {
            row: assistant,
            wake: () => assistant.updateContent({ ...message, content }, false),
        };
    };
    const cases: { name: string; mode: "on" | "narrative"; build: typeof settledCall }[] = [
        { name: "a finished call's card", mode: "on", build: settledCall },
        {
            name: "a finished round",
            mode: "narrative",
            build: (runtime) => {
                const card = runtime.add("read", { path: "a.ts" }, undefined, false);
                return {
                    row: runtime.target(card),
                    wake: () => card.updateResult(result, false),
                };
            },
        },
        {
            name: "a change card",
            mode: "narrative",
            build: (runtime) => {
                const card = runtime.add("edit", { path: "a.ts" }, editResult(1, 1), false);
                return { row: card, wake: () => card.updateResult(result, false) };
            },
        },
        { name: "a settled message", mode: "on", build: settledMessage },
        { name: "a settled narrative message", mode: "narrative", build: settledMessage },
    ];
    for (const { name, mode, build } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, mode as "on");
            const { row, wake } = build(runtime);
            settledRows(runtime, row);
            const counter = countDraws(row);
            try {
                for (let frame = 0; frame < 3; frame++) drawFrame(runtime);
                const atRest = counter.draws();
                wake();
                drawFrame(runtime);

                assert.equal(atRest, 0);
                assert.ok(counter.draws() > 0, "a woken row draws itself");
            } finally {
                // Before the host is disposed, which restores what it patched.
                counter.restore();
            }
        });
});

test("a run that goes on after a closing call is grouped the same with frames between", (t) => {
    const clock = turnClock(t);
    watchTool(t);
    const build = (framed: boolean) => {
        const runtime = fixture(t, "narrative");
        const step = (thought: string, command: string) =>
            addStep(runtime, clock, { thought, command, elapsed: 1000 });
        for (const part of [
            () => sendMessage(runtime, "go"),
            () => finishCall(addWatchingStep(runtime, clock), WAITING),
            () => step("plan two", "b"),
            () => step("plan three", "c"),
        ]) {
            part();
            if (framed) drawFrame(runtime);
        }
        const shown = () => {
            drawFrame(runtime);
            drawFrame(runtime);
            return { rows: normalizedRows(runtime), kinds: kinds(runtime) };
        };
        const live = shown();
        const rows = trimmedRows(runtime);
        runtime.emit("session_tree", {});
        const regrouped = shown();
        runtime.mounted.dispose();
        return { live, regrouped, rows };
    };

    const expected = build(false);
    const actual = build(true);

    assert.deepEqual(actual.live, expected.live);
    assert.deepEqual(expected.regrouped, expected.live);
    assert.deepEqual(actual.regrouped, expected.live);
    onlyRow(actual.rows, /Thought\b/);
    const voice = onlyRow(actual.rows, /WATCH/);
    assert.ok(onlyRow(actual.rows, /Ran 2 commands +b, c$/) > voice, actual.rows.join("\n"));
});

test("a row that tells something new as it is drawn asks for another frame", async (t) => {
    const cases: { name: string; prepare: (t: TestContext, runtime: TurnFixture) => () => void }[] =
        [
            {
                name: "a call's closing voice that comes after later rows",
                prepare: (t, runtime) => {
                    const clock = turnClock(t);
                    watchTool(t);
                    sendMessage(runtime, "go");
                    const watching = addWatchingStep(runtime, clock);
                    sendMessage(runtime, "steer");
                    return () => finishCall(watching, WAITING);
                },
            },
            {
                name: "the streamed path of a second file, counted by the heading above",
                prepare: (_t, runtime) => {
                    runtime.add("edit", { path: "src/a.ts" }, editResult(2, 1), false);
                    const second = runtime.add(
                        "edit",
                        {},
                        { content: [], details: undefined },
                        false,
                        true,
                    );
                    return () => second.updateArgs({ path: "src/b.ts" });
                },
            },
        ];
    for (const { name, prepare } of cases)
        await t.test(name, (t) => {
            const runtime = fixture(t, "narrative");
            const change = prepare(t, runtime);
            drawFrame(runtime);
            drawFrame(runtime);
            change();
            const before = runtime.requests();

            drawFrame(runtime);

            assert.ok(runtime.requests() > before);
        });
});

test("a thought without text shows in its message when the last round is of an earlier turn", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    sendMessage(runtime, "go");
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    addReply(runtime);
    runtime.emit("agent_end", {});
    startTurn(runtime);
    sendMessage(runtime, "again");
    const message = turnMessage([{ type: "thinking", thinking: "" }]);
    addAssistant(runtime, message);
    drawFrame(runtime);

    runtime.emit("message_update", {
        message,
        assistantMessageEvent: { type: "thinking_start", contentIndex: 0 },
    });
    drawFrame(runtime);

    const rows = trimmedRows(runtime);
    const below = rows.slice(rowOf(rows, "YOU ❯ again") + 1);
    onlyRow(below, /^ ◐ Thinking\b/);
});

test("a message that gets its content right after it was placed is grouped by it", (t) => {
    const clock = turnClock(t);
    const build = (empty: boolean) => {
        const runtime = fixture(t, "narrative");
        sendMessage(runtime, "go");
        const message = turnMessage([
            { type: "thinking", thinking: "plan one" },
            callBlock("bash"),
        ]);
        const assistant = addAssistant(runtime, empty ? { ...message, content: [] } : message);
        if (empty) assistant.updateContent(message, false);
        runtime.add("bash", { command: "a" }, undefined, false);
        addStep(runtime, clock, { thought: "plan two", command: "b" });
        drawFrame(runtime);
        drawFrame(runtime);
        const shown = { rows: normalizedRows(runtime), kinds: kinds(runtime) };
        runtime.mounted.dispose();
        return shown;
    };

    const expected = build(false);
    const actual = build(true);

    assert.deepEqual(actual, expected);
    onlyRow(actual.rows, /Ran 2 commands +a, b/);
});

test("disposing leaves Pi's blank row above a message that had joined a turn", (t) => {
    const runtime = fixture(t, "narrative");
    const clock = turnClock(t);
    startTurn(runtime);
    sendMessage(runtime, "go");
    addStep(runtime, clock, { thought: "plan", command: "a", elapsed: 1000 });
    sendMessage(runtime, "steer");
    const message = runtime.chat.children.at(-1)!;
    drawFrame(runtime);
    const gap = () => lines(runtime.chat.children[runtime.chat.children.indexOf(message) - 1]!);
    assert.match(gap().join("\n"), /│/);

    runtime.mounted.dispose();
    const actual = gap();

    assert.deepEqual(actual, [""]);
});

// ---------------------------------------------------------------------------------------------
// Narrative memory: rows for the calls that use Lune Memory, while it is loaded
// ---------------------------------------------------------------------------------------------
const MEMORY_TOOL_NAMES = ["note_write", "note_update", "note_retract", "memory_location"];
/**
 * Draws one call without the padding around it. A subtest of its own disposes the host before the
 * next one mounts, as two hosts at once would draw over each other.
 */
async function memoryRows(
    t: TestContext,
    tools: string[],
    args: Record<string, unknown>,
    result?: Result,
) {
    let rows: string[] = [];
    await t.test(`with ${tools.length} tools: ${JSON.stringify(args)}`, (subtest) => {
        const runtime = fixture(subtest, "narrative", false, { tools });
        rows = lines(runtime.target(runtime.add("bash", args, result)))
            .map((row) => row.replace(/ +\[\+\] more$/, "").trimEnd())
            .filter((row) => row && row !== " │" && row !== "Separator");
    });
    return rows;
}

test("narrative gives memory calls their own rows only while Lune Memory's tools are registered", async (t) => {
    const search = { command: "lune-memory search release steps" };
    const mixed = { command: "rm -rf build; lune-memory search deploy" };

    const found = await memoryRows(t, MEMORY_TOOL_NAMES, search);
    assert.equal(found.length, 1, found.join("\n"));
    assert.match(found[0]!, /^ [╭├]─ MEMORY ❖ searched release steps$/);

    const beside = await memoryRows(t, MEMORY_TOOL_NAMES, mixed);
    assert.equal(beside.length, 1, beside.join("\n"));
    assert.match(beside[0]!, /^ ● Ran 1 command .*rm -rf build.* ❖ memory$/);

    for (const tools of [[], MEMORY_TOOL_NAMES.slice(1)])
        for (const args of [search, mixed]) {
            const actual = await memoryRows(t, tools, args);
            assert.equal(actual.length, 1, actual.join("\n"));
            assert.match(actual[0]!, /^ ● Ran 1 command .*lune-memory search/);
            assert.doesNotMatch(actual[0]!, /MEMORY|❖/);
        }
});

test("narrative leaves a memory command running in the background on its ordinary row", async (t) => {
    const command = "lune-memory search release";
    const background: Result = {
        content: [{ type: "text", text: "started" }],
        details: { background: true },
    };
    for (const [args, result] of [
        [{ command, mode: "background" }],
        [{ command }, background],
    ] as const) {
        const actual = await memoryRows(t, MEMORY_TOOL_NAMES, args, result);
        const expected = await memoryRows(t, [], args, result);

        assert.deepEqual(actual, expected);
        assert.doesNotMatch(actual.join("\n"), /MEMORY|❖/);
    }
});

test("Lune Memory loaded after the session started is recognized from the next turn", (t) => {
    const tools: string[] = [];
    const runtime = fixture(t, "narrative", false, { tools });
    const search = () =>
        lines(runtime.target(runtime.add("bash", { command: "lune-memory search late" }))).join(
            "\n",
        );
    assert.doesNotMatch(search(), /MEMORY/);

    tools.push(...MEMORY_TOOL_NAMES);
    startTurn(runtime);
    runtime.chat.addChild(new UserMessageComponent("again", getMarkdownTheme()));
    assert.match(search(), /MEMORY ❖ searched late/);
});
