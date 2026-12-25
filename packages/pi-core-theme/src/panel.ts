import { defineSettingsPanel } from "@lune_99/pi-lune-extensions-core";
import { createLuneHeader, type HeaderOptions } from "./header.ts";
import { themeSettings } from "./settings.ts";
import { createPalette } from "./palette.ts";
import { paletteNames, palettes } from "./palettes/index.ts";
import { renderEditDiffResult } from "./renderer/tool/diff/diff-edit-render.ts";
import { parseColor, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Config } from "./config/config.ts";
import { Disclosure } from "./ui/disclosure.ts";
import { renderToolLine } from "./renderer/tool/presentation.ts";
import { changeCounts, changeTitle } from "./renderer/narrative.ts";
import { spineRail } from "./renderer/spine.ts";
import { thoughtRow } from "./renderer/spine-row.ts";
import { ledgerLine, ledgerRows } from "./renderer/ledger.ts";
import { leadRoom } from "./ui/disclosure.ts";
import { CHANGE_LEAD } from "./renderer/cards.ts";
import { SHOW_MORE } from "./ui/style.ts";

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

export function createThemePanel(header: HeaderOptions) {
    return defineSettingsPanel(themeSettings, {
        id: "core-theme",
        label: "Theme",
        fields: (field) => [
            field("enabled", {
                label: "Core theme",
                description:
                    "Enable the Lune header, palettes, tool cards and other appearance options.",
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
            field("mode", {
                label: "Tool display",
                group: "Style",
                description:
                    "Narrative tells the work between the replies as one row per kind of action, with each change under its own heading; on is the legacy display of individual cards and groups; off restores native Pi rendering. Requires Core theme to be enabled.",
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
                preview: ({ value, theme }) => ({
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
                                  new Disclosure().render(
                                      theme,
                                      width,
                                      3,
                                      false,
                                      changeTitle(
                                          theme,
                                          {
                                              status: "done",
                                              verb: "Update",
                                              stage: "edit",
                                              path: "src/greet.ts",
                                          },
                                          leadRoom(width, SHOW_MORE),
                                      ),
                                      SHOW_MORE,
                                      "right",
                                  ),
                                  truncateToWidth(
                                      `${spineRail(theme)}${theme.fg("dim", CHANGE_LEAD)}${changeCounts(theme, 1, 1)}`,
                                      width,
                                      "",
                                  ),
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
            field("palette", {
                label: "Color palette",
                group: "Style",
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
                group: "Style",
                description:
                    "Paint the terminal background and default text with the palette's own colors, so dark and light palettes look right on any terminal profile. Off keeps the terminal's colors.",
            }),
            field("excludeRenderers", {
                label: "Native tools",
                group: "Style",
                description:
                    "Tool names to leave with their original renderer. Self-framed extension tools retain their own interactions automatically.",
                editor: "json",
            }),
            field("toolLabelClip", {
                label: "Summary width",
                group: "Style",
                description: "Maximum summary columns; 0 uses the available terminal width.",
            }),
            field("diffViewMode", {
                label: "Layout",
                group: "Diff",
                description:
                    "Auto selects split on wide terminals and unified on narrow terminals.",
                preview: diffPreview,
            }),
            field("diffIndicatorMode", {
                label: "Indicators",
                group: "Diff",
                description: "Choose subtle color bars, classic plus/minus markers, or no markers.",
                preview: diffPreview,
            }),
            field("diffSplitMinWidth", {
                label: "Split threshold",
                group: "Diff",
                description: "Minimum terminal width for automatic side-by-side diffs.",
                preview: diffPreview,
            }),
            field("editDiffCollapsedLines", {
                label: "Edit preview",
                group: "Diff",
                description: "Visible edit diff lines while collapsed; 0 keeps only change counts.",
                preview: diffPreview,
            }),
            field("writeDiffCollapsedLines", {
                label: "Write preview",
                group: "Diff",
                description:
                    "Visible write diff lines while collapsed; 0 keeps the creation or overwrite summary.",
                preview: diffPreview,
            }),
            field("diffWordWrap", {
                label: "Wrap lines",
                group: "Diff",
                description: "Wrap long changed lines instead of clipping them.",
                preview: diffPreview,
            }),
            field("expandedInputMaxLines", {
                label: "Input preview",
                group: "UI",
                description: "Maximum input lines rendered inside an expanded card.",
            }),
            field("expandedOutputMaxLines", {
                label: "Output preview",
                group: "UI",
                description: "Maximum output lines rendered inside an expanded card.",
            }),
            field("expandedPreviewMaxLines", {
                label: "Preview budget",
                group: "UI",
                description:
                    "Maximum expanded diff lines; call lists always reveal every call when expanded.",
            }),
            field("expandedCardBackground", {
                label: "Expanded surface",
                group: "UI",
                description: "Semantic palette surface for expanded cards.",
            }),
            field("previewLines", {
                label: "Group preview",
                group: "UI",
                description:
                    "Collapsed call summaries (up to five calls); 0 hides calls. Thinking keeps at least one live preview line.",
            }),
            field("animationIntervalMs", {
                label: "Activity refresh",
                group: "UI",
                description:
                    "Tool activity interval, with a 300ms minimum. Thinking shimmer runs on an independent 30fps clock; idle views run no timer.",
            }),
            field("fullscreenMouse", {
                label: "Mouse interactions",
                group: "UI",
                description:
                    "Hints open detail; click any expanded panel to close it. Hidden-output rows open the full-output browser. Drag selection and navigation remain native.",
            }),
            field("showStartupHeader", {
                label: "Lune header",
                group: "UI",
                description: "Show the existing Lune crescent logo and keyboard hints.",
                preview: ({ theme }) => createLuneHeader(theme, header),
            }),
            field("imagePlaceholders", {
                label: "Image placeholders",
                group: "UI",
                description:
                    "Show image files as [Image #n] in the input box, sent messages and tool rows. The model still gets the paths. Turn off to see the paths.",
            }),
        ],
    });
}
