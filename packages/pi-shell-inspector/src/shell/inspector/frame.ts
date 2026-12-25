import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { luneThemeTokens } from "@lune_99/pi-lune-extensions-core/theme";

import { cell, pad } from "./cells.ts";
import type { PaneGeometry } from "./geometry.ts";
import type { Notice } from "./footer-notice.ts";

const BACK_TO_BOTTOM_LABEL = "[ ↓ Back to bottom · End ]";
const BACK_TO_BOTTOM_LABEL_WIDTH = visibleWidth(BACK_TO_BOTTOM_LABEL);

/** Widest first: a narrow footer gives up whole hints instead of cutting one mid-word. */
const KEY_HINTS: readonly (readonly (readonly [key: string, action: string])[])[] = [
    [
        ["↑↓/jk", "shell"],
        ["⇧↑↓/jk", "scroll"],
        ["Home/End", ""],
        ["x", "kill"],
        ["c", "clear"],
        ["Esc", "close"],
    ],
    [
        ["↑↓", "shell"],
        ["⇧↑↓", "scroll"],
        ["x", "kill"],
        ["c", "clear"],
        ["Esc", "close"],
    ],
    [
        ["↑↓", "shell"],
        ["x", "kill"],
        ["Esc", "close"],
    ],
    [
        ["x", "kill"],
        ["Esc", "close"],
    ],
];

/** The hints while a foreground command is selected: it can only move, not scroll, kill or clear. */
const FOREGROUND_KEY_HINTS: readonly (readonly (readonly [key: string, action: string])[])[] = [
    [
        ["↑↓/jk", "shell"],
        ["b", "background"],
        ["Esc", "close"],
    ],
    [
        ["↑↓", "shell"],
        ["b", "background"],
        ["Esc", "close"],
    ],
    [
        ["b", "background"],
        ["Esc", "close"],
    ],
];

function border(theme: Theme, text: string): string {
    return theme.fg("border", text);
}

/** Inner rules and pane dividers sit a step behind the frame they belong to. */
function hairline(theme: Theme, text: string): string {
    return theme.fg("borderMuted", text);
}

/** A key in body text with its muted action beside it; the contrast marks the key. */
function hintLine(theme: Theme, hint: readonly (readonly [string, string])[]): string {
    return hint
        .map(
            ([key, action]) =>
                theme.fg("text", key) + (action ? " " + theme.fg("muted", action) : ""),
        )
        .join("  ");
}

export function renderHeader(
    theme: Theme,
    width: number,
    totalJobs: number,
    runningJobs: number,
    foregroundRuns = 0,
): string {
    // Everything goes through cell(), so every budget is the pane width minus its two padding columns.
    const contentWidth = width - 2;
    const tokens = luneThemeTokens(theme);
    // The title names the surface's own action, so it wears the run stage hue when one is published.
    const title = theme.bold(
        tokens ? tokens.stageText("run", "Shell inspector") : theme.fg("text", "Shell inspector"),
    );

    const shells = `${totalJobs} ${totalJobs === 1 ? "shell" : "shells"}`;
    const status = truncateToWidth(
        theme.fg("muted", shells) +
            (runningJobs > 0
                ? theme.fg("muted", " · ") + theme.fg("warning", `${runningJobs} running`)
                : "") +
            (foregroundRuns > 0
                ? theme.fg("muted", " · ") + theme.fg("accent", `${foregroundRuns} foreground`)
                : ""),
        Math.max(0, contentWidth - visibleWidth(title) - 1),
        "…",
    );

    return cell(
        title +
            " ".repeat(Math.max(1, contentWidth - visibleWidth(title) - visibleWidth(status))) +
            status,
        width,
    );
}

export function renderFooter(
    theme: Theme,
    width: number,
    notice: Notice | undefined,
    foregroundSelected = false,
): string {
    if (notice) {
        return cell(theme.fg(notice.color, notice.text), width);
    }

    // cell() spends one padding column on each side, so the hints get what is left.
    const budget = Math.max(0, width - 2);
    const tiers = foregroundSelected ? FOREGROUND_KEY_HINTS : KEY_HINTS;
    const hints =
        tiers.find((hint) => visibleWidth(hintLine(theme, hint)) <= budget) ??
        tiers[tiers.length - 1]!;

    return cell(hintLine(theme, hints), width);
}

export interface BottomSeparator {
    line: string;
    /** Columns of the back-to-bottom label, while one is drawn. */
    label?: { start: number; end: number };
}

/**
 * The separator under the panes; while the output is paused it carries a clickable
 * back-to-bottom label centred under the right pane, so the label never covers output.
 */
export function renderBottomSeparator(
    theme: Theme,
    geometry: PaneGeometry,
    paused: boolean,
): BottomSeparator {
    const { leftWidth, rightWidth, rightStart } = geometry;

    // Keep at least one dash on each side so the label still reads as part of the frame.
    if (!paused || rightWidth < BACK_TO_BOTTOM_LABEL_WIDTH + 2) {
        return {
            line:
                border(theme, "├") +
                hairline(theme, `${`─`.repeat(leftWidth)}┴${`─`.repeat(rightWidth)}`) +
                border(theme, "┤"),
        };
    }

    const before = Math.floor((rightWidth - BACK_TO_BOTTOM_LABEL_WIDTH) / 2);
    const after = rightWidth - BACK_TO_BOTTOM_LABEL_WIDTH - before;
    const start = rightStart + before;

    return {
        line:
            border(theme, "├") +
            hairline(theme, `${`─`.repeat(leftWidth)}┴${`─`.repeat(before)}`) +
            theme.fg("text", BACK_TO_BOTTOM_LABEL) +
            hairline(theme, `─`.repeat(after)) +
            border(theme, "┤"),
        label: { start, end: start + BACK_TO_BOTTOM_LABEL_WIDTH },
    };
}

export interface FrameParts {
    header: string;
    left: readonly string[];
    right: readonly string[];
    separator: string;
    footer: string;
}

export function assembleFrame(theme: Theme, geometry: PaneGeometry, parts: FrameParts): string[] {
    const { bodyHeight, innerWidth, leftWidth, rightWidth } = geometry;
    const edge = border(theme, "│");
    const divider = hairline(theme, "│");

    const lines = [
        border(theme, `╭${"─".repeat(innerWidth)}╮`),
        edge + parts.header + edge,
        border(theme, "├") +
            hairline(theme, `${`─`.repeat(leftWidth)}┬${`─`.repeat(rightWidth)}`) +
            border(theme, "┤"),
    ];

    for (let row = 0; row < bodyHeight; row++) {
        lines.push(
            edge +
                pad(parts.left[row] ?? "", leftWidth) +
                divider +
                pad(parts.right[row] ?? "", rightWidth) +
                edge,
        );
    }

    lines.push(
        parts.separator,
        edge + parts.footer + edge,
        border(theme, `╰${"─".repeat(innerWidth)}╯`),
    );

    return lines;
}
