import { defineSettingsPanel } from "@lune_99/pi-lune-extensions-core";
import type { Static } from "typebox";
import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { parseColor, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { createLuneHeader, type HeaderOptions } from "./header.ts";
import { themeSettings } from "./settings.ts";
import { createPalette } from "./palette.ts";
import { paletteNames, palettes } from "./palettes/index.ts";
import { renderEditDiffResult } from "./renderer/tool/diff/diff-edit-render.ts";
import type { Config } from "./config/config.ts";
import { Disclosure, leadRoom, openHint } from "./ui/disclosure.ts";
import { renderToolLine } from "./renderer/tool/presentation.ts";
import { changeCounts, changeTitle } from "./renderer/narrative.ts";
import { SPINE_GUTTER, spineRail } from "./renderer/spine.ts";
import { thoughtRow } from "./renderer/spine-row.ts";
import { ledgerLine, ledgerRows } from "./renderer/ledger.ts";
import { CHANGE_LEAD } from "./renderer/cards.ts";
import { SHOW_LESS, SHOW_MORE } from "./ui/style.ts";

type Values = Static<typeof themeSettings.schema>;
/** Settings that do nothing in the current display stay out of the list. */
const enabled = ({ values }: { values: Values }) => values.enabled;
const drawsTools = ({ values }: { values: Values }) => values.enabled && values.mode !== "off";
const inNarrative = ({ values }: { values: Values }) =>
    values.enabled && values.mode === "narrative";
const inCards = ({ values }: { values: Values }) => values.enabled && values.mode === "on";

const lineCount = (value: number) => `${value} ${value === 1 ? "line" : "lines"}`;
const columns = (value: number) => `${value} columns`;
const closedLines = (value: number) => (value === 0 ? "counts only" : lineCount(value));

const sampleDiff =
    "  1 export function greet(name: string) {\n- 2   return 'Hi ' + name;\n+ 2   return `Hello, ${name}!`;\n  3 }";
/** The crescent of a palette from its lit edge down, as the header tints it. */
const MOON = ["moon1", "moon2", "moon3", "moon4", "moon5"] as const;
const diffPreview = ({ values, theme }: { values: Config; theme: Theme }): Component =>
    renderEditDiffResult(
        { diff: sampleDiff, firstChangedLine: 2 },
        { expanded: true, filePath: "src/greet.ts" },
        values,
        theme,
        "",
    );

/** One narrative change as the transcript tells it, with its diff once it is open. */
function changePreview(theme: Theme, width: number, values: Config, open: boolean): string[] {
    const hint = open ? SHOW_LESS : SHOW_MORE;
    const title = changeTitle(
        theme,
        { status: "done", verb: "Update", stage: "edit", path: "src/greet.ts" },
        leadRoom(width, hint),
    );
    const rail = spineRail(theme);
    const indent = " ".repeat(visibleWidth(CHANGE_LEAD));
    const room = Math.max(1, width - SPINE_GUTTER - indent.length);
    return [
        open
            ? openHint(theme, width, title, hint, "right")
            : new Disclosure().render(theme, width, 0, false, title, hint, "right"),
        `${rail}${theme.fg("dim", CHANGE_LEAD)}${changeCounts(theme, 1, 1)}`,
        ...(open
            ? diffPreview({ values, theme })
                  .render(room)
                  .map((row) => `${rail}${indent}${row}`)
            : []),
    ].map((row) => truncateToWidth(row, width, ""));
}

export function createThemePanel(header: HeaderOptions, getTools: ExtensionAPI["getAllTools"]) {
    return defineSettingsPanel(themeSettings, {
        id: "core-theme",
        label: "Theme",
        fields: (field) => [
            field("enabled", {
                label: "Core theme",
                description:
                    "Lune's header, palettes and transcript. Off restores Pi's own look and hides the settings below.",
                preview: ({ value, theme }) =>
                    value
                        ? createLuneHeader(theme, header)
                        : {
                              render: (width) => [
                                  truncateToWidth(
                                      theme.fg("muted", "Pi's built-in appearance"),
                                      width,
                                  ),
                              ],
                              invalidate() {},
                          },
            }),
            field("palette", {
                label: "Color palette",
                group: "Look",
                visible: enabled,
                // Too many to step through one by one, and each is best judged by its preview.
                editor: "select",
                description:
                    "Lune palettes tint the crescent, transcript and code. Inherit keeps the active Pi theme; disabling Core restores the preceding palette.",
                choices: [
                    { value: "inherit", label: "Inherit Pi theme" },
                    ...paletteNames.map((value) => ({
                        value,
                        label: palettes[value].label,
                        description: palettes[value].description,
                        swatch: MOON.map((name) =>
                            parseColor(palettes[value].definition.vars[name]),
                        ),
                    })),
                ],
                preview: ({ value, theme }) => {
                    const resolved = value === "inherit" ? theme : createPalette(value, theme);
                    const previewHeader = createLuneHeader(resolved, header);
                    return {
                        invalidate() {
                            previewHeader.invalidate();
                        },
                        render: (width) => [
                            ...previewHeader.render(width).slice(0, 6),
                            truncateToWidth(
                                ` ${renderToolLine(resolved, Math.max(1, width - 1), {
                                    name: "read",
                                    summary: "src/greet.ts",
                                    status: "done",
                                    durationMs: 8,
                                })}`,
                                width,
                                "",
                            ),
                            truncateToWidth(
                                ` ${renderToolLine(resolved, Math.max(1, width - 1), {
                                    name: "bash",
                                    summary: "npm test",
                                    status: "done",
                                    durationMs: 420,
                                })}`,
                                width,
                                "",
                            ),
                        ],
                    };
                },
            }),
            field("paletteBackground", {
                label: "Palette background",
                group: "Look",
                visible: ({ values }) => values.enabled && values.palette !== "inherit",
                description:
                    "Paint the terminal background and default text with the palette's own colors, so dark and light palettes look right on any terminal profile. Off keeps the terminal's colors.",
            }),
            field("showStartupHeader", {
                label: "Lune header",
                group: "Look",
                visible: enabled,
                description: "Show the Lune moon and the main keyboard hints above the session.",
                preview: ({ theme }) => createLuneHeader(theme, header),
            }),
            field("mode", {
                label: "Tool display",
                group: "Transcript",
                visible: enabled,
                description:
                    "Narrative: one row per kind of action, each change under its own heading. On: the legacy cards. Off: Pi's own tools.",
                choices: [
                    {
                        value: "narrative",
                        label: "narrative",
                        description: "One row per kind of action, and change summaries",
                    },
                    {
                        value: "on",
                        label: "on",
                        description: "Legacy: one Lune card per call; a later release removes it",
                    },
                    { value: "off", label: "off", description: "Native Pi tools" },
                ],
                preview: ({ value, values, theme }) => ({
                    invalidate() {},
                    render: (width) =>
                        value === "narrative"
                            ? [
                                  new Disclosure().render(
                                      theme,
                                      width,
                                      0,
                                      false,
                                      thoughtRow(
                                          theme,
                                          { elapsedMs: 4200, about: "Find the greeting" },
                                          leadRoom(width, SHOW_MORE),
                                      ),
                                      SHOW_MORE,
                                      "right",
                                  ),
                                  ...ledgerRows([
                                      { name: "read", status: "done", summary: "src/greet.ts" },
                                      { name: "read", status: "done", summary: "src/app.ts" },
                                      { name: "bash", status: "done", summary: "npm test" },
                                  ]).map((row) => ledgerLine(theme, row, width)),
                                  ...changePreview(theme, width, values, values.autoExpandDiffs),
                              ]
                            : value === "off"
                              ? [
                                    theme.bg(
                                        "toolSuccessBg",
                                        theme.fg("toolTitle", "read src/greet.ts"),
                                    ),
                                    theme.fg(
                                        "toolOutput",
                                        "export function greet(name: string) { … }",
                                    ),
                                ].map((line) => truncateToWidth(line, width, ""))
                              : [
                                    new Disclosure().render(
                                        theme,
                                        width,
                                        0,
                                        false,
                                        ` ${renderToolLine(theme, width, {
                                            name: "read",
                                            summary: "src/greet.ts",
                                            status: "done",
                                            durationMs: 8,
                                            detail: "12 lines",
                                        })}`,
                                    ),
                                    new Disclosure().render(
                                        theme,
                                        width,
                                        1,
                                        false,
                                        ` ${renderToolLine(theme, width, {
                                            name: "edit",
                                            summary: "src/greet.ts",
                                            status: "done",
                                            durationMs: 12,
                                            detail: `${theme.fg("toolDiffAdded", "+1")} ${theme.fg("toolDiffRemoved", "-1")}`,
                                        })}`,
                                    ),
                                    new Disclosure().render(
                                        theme,
                                        width,
                                        2,
                                        false,
                                        ` ${renderToolLine(theme, width, {
                                            name: "bash",
                                            summary: "npm test",
                                            status: "done",
                                            durationMs: 842,
                                            detail: "24 lines",
                                        })}`,
                                    ),
                                ],
                }),
            }),
            field("autoExpandDiffs", {
                label: "Auto-expand diffs",
                group: "Transcript",
                visible: inNarrative,
                description:
                    "Show the diff under every edit and write as soon as it is done. [-] less still closes a single one.",
                preview: ({ value, values, theme }) => ({
                    invalidate() {},
                    render: (width) => changePreview(theme, width, values, value),
                }),
            }),
            field("imagePlaceholders", {
                label: "Image placeholders",
                group: "Transcript",
                visible: enabled,
                description:
                    "Show image files as [Image #n] in the input box, sent messages and tool rows. The model still gets the paths.",
            }),
            field("fullscreenMouse", {
                label: "Mouse interactions",
                group: "Transcript",
                visible: drawsTools,
                description:
                    "In fullscreen, a click on a hint opens its detail and a click on an open card closes it. Selecting text and scrolling stay Pi's own.",
            }),
            field("expandedPreviewMaxLines", {
                label: "Open length",
                inMenu: "diffs",
                description:
                    "The most lines an open diff shows. The rest opens in the full-output browser.",
                formatValue: lineCount,
            }),
            field("editDiffCollapsedLines", {
                label: "Closed edits",
                inMenu: "diffs",
                visible: inCards,
                description: "Diff lines a closed edit card shows; 0 shows only its counts.",
                formatValue: closedLines,
            }),
            field("writeDiffCollapsedLines", {
                label: "Closed writes",
                inMenu: "diffs",
                visible: inCards,
                description: "Diff lines a closed write card shows; 0 shows only its counts.",
                formatValue: closedLines,
            }),
            field("diffViewMode", {
                label: "Layout",
                inMenu: "diffs",
                description:
                    "Split puts the old and new lines side by side, unified under each other. Auto splits a diff that is wide enough.",
                preview: diffPreview,
            }),
            field("diffSplitMinWidth", {
                label: "Split from",
                inMenu: "diffs",
                visible: ({ values }) => values.diffViewMode === "auto",
                description: "The width from which the auto layout splits a diff.",
                formatValue: columns,
            }),
            field("diffIndicatorMode", {
                label: "Indicators",
                inMenu: "diffs",
                description: "Choose subtle color bars, classic plus/minus markers, or no markers.",
                preview: diffPreview,
            }),
            field("diffWordWrap", {
                label: "Wrap lines",
                inMenu: "diffs",
                description: "Wrap long changed lines instead of clipping them.",
                preview: diffPreview,
            }),
            field("expandedInputMaxLines", {
                label: "Input",
                inMenu: "cards",
                description: "The most lines of its input an open card shows.",
                formatValue: lineCount,
            }),
            field("expandedOutputMaxLines", {
                label: "Output",
                inMenu: "cards",
                description:
                    "The most lines of its output an open card shows. The rest opens in the full-output browser.",
                formatValue: lineCount,
            }),
            field("previewLines", {
                label: "Preview",
                inMenu: "cards",
                description:
                    "Lines a closed card shows, and output lines under each call inside an open one. A closed group lists five calls at most.",
                formatValue: (value) => (value === 0 ? "none" : lineCount(value)),
            }),
            field("toolLabelClip", {
                label: "Summary width",
                inMenu: "cards",
                description:
                    "The most columns a command, path or other call summary takes in its row.",
                formatValue: columns,
            }),
            field("expandedCardBackground", {
                label: "Surface",
                inMenu: "cards",
                // The names say little about the shades, so each is judged by its preview.
                editor: "select",
                description: "The palette color behind open cards.",
                choices: [
                    { value: "userMessageBg", label: "message" },
                    { value: "customMessageBg", label: "notice" },
                    { value: "selectedBg", label: "selection" },
                    { value: "searchMatchBg", label: "search match" },
                    { value: "toolPendingBg", label: "running tool" },
                    { value: "toolSuccessBg", label: "finished tool" },
                    { value: "toolErrorBg", label: "failed tool" },
                ],
                preview: ({ value, theme }) => ({
                    invalidate() {},
                    render: (width) =>
                        ["$ npm test", "24 lines", "all tests passed"].map((row) =>
                            theme.bg(
                                value,
                                theme.fg("text", truncateToWidth(` ${row}`, width, "", true)),
                            ),
                        ),
                }),
            }),
            field("excludeRenderers", {
                label: "Native tools",
                inMenu: "cards",
                description:
                    "Tools that keep Pi's own look. A tool that draws its own frame keeps it either way.",
                formatValue: (value) => value.join(", ") || "none",
                choiceSource: {
                    multiple: true,
                    rowLayout: "inline",
                    load: ({ values }) => {
                        const tools = getTools();
                        const known = new Set(tools.map(({ name }) => name));
                        return [
                            ...tools.map(({ name, description }) => ({
                                value: name,
                                label: name,
                                description,
                            })),
                            ...values.excludeRenderers
                                .filter((name) => !known.has(name))
                                .map((name) => ({
                                    value: name,
                                    label: name,
                                    badge: "Not loaded",
                                    description: "No loaded extension has this tool now.",
                                })),
                        ];
                    },
                },
            }),
        ],
        menus: [
            {
                id: "diffs",
                label: "Diffs",
                group: "Transcript",
                visible: drawsTools,
                description: "Length and layout of the diffs under edits and writes.",
                summary: ({ values }) =>
                    `${values.diffViewMode} · ${lineCount(values.expandedPreviewMaxLines)}`,
            },
            {
                id: "cards",
                label: "Cards",
                group: "Transcript",
                visible: drawsTools,
                description:
                    "What open and closed tool cards show, and which tools keep Pi's own look.",
                summary: ({ values }) => `output ${lineCount(values.expandedOutputMaxLines)}`,
            },
        ],
    });
}
