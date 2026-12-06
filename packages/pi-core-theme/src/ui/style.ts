import type { Theme, ThemeBg, ThemeColor } from "@earendil-works/pi-coding-agent";
import { backgroundAnsi, parseColor, type Color } from "@earendil-works/pi-tui";
import { palettes } from "../palettes/index.ts";
import { animationFrame, type CallStatus } from "../renderer/tool/activity.ts";

// Every Lune surface shares this vocabulary so cards, call trees and thinking read as one system.
export const SEPARATOR = " · ";
// Index labels name a section or surface; identifiers such as tool names never pass through them.
export const LABEL_SEPARATOR = " / ";
// Disclosure shows its real state: [+] opens a collapsed surface, [-] closes an open one.
export const SHOW_MORE = "[+] more";
export const SHOW_LESS = "[-] less";
export const BRANCH = "├";
export const LAST_BRANCH = "└";
// A running call waxes through the moon; settled calls are full or new moons.
const MOON_PHASES = ["◐", "◓", "◑", "◒"] as const;

// Running is neutral: stage hues name the action, and only outcomes get semantic color.
function statusColor(status: CallStatus) {
    return status === "running"
        ? "muted"
        : status === "failed"
          ? "error"
          : status === "cancelled"
            ? "dim"
            : "success";
}

export function statusMark(status: CallStatus, theme: Theme): string {
    const mark =
        status === "running"
            ? MOON_PHASES[animationFrame() % MOON_PHASES.length]!
            : status === "cancelled"
              ? "○"
              : "●";
    return theme.fg(statusColor(status), mark);
}

/** A stage names the kind of action, never its outcome. */
export type Stage = "thinking" | "search" | "read" | "edit";
const STAGES: readonly Stage[] = ["thinking", "search", "read", "edit"];
// Palettes without stage vars borrow the nearest syntax role, so stages stay apart in any theme.
const STAGE_FALLBACK: Readonly<Record<Stage, ThemeColor>> = {
    thinking: "warning",
    search: "syntaxString",
    read: "syntaxFunction",
    edit: "syntaxKeyword",
};
/** Raised layers by elevation: badges and keys sit on `raised`, hover and tooltips on `active`. */
export type Surface = "surfaceRaised" | "surfaceActive";
const SURFACES: readonly Surface[] = ["surfaceRaised", "surfaceActive"];
// Palettes without elevation vars use Pi's nearest backgrounds, which they already tune.
const SURFACE_FALLBACK: Readonly<Record<Surface, ThemeBg>> = {
    surfaceRaised: "userMessageBg",
    surfaceActive: "selectedBg",
};
type PaletteVar = Stage | Surface;
const paletteVars = new Map<string, Partial<Record<PaletteVar, Color>>>(
    Object.entries(palettes).map(([name, { definition }]) => {
        const vars: Readonly<Record<string, string>> = definition.vars;
        const known = [...STAGES, ...SURFACES]
            .filter((key) => vars[key])
            .map((key) => [key, parseColor(vars[key]!)]);
        return [name, Object.fromEntries(known)];
    }),
);
const paletteVar = (theme: Theme, key: PaletteVar) => paletteVars.get(theme.name ?? "")?.[key];

export function stageColor(theme: Theme, stage: Stage): Color {
    return paletteVar(theme, stage) ?? theme.colors[STAGE_FALLBACK[stage]];
}

export function surface(theme: Theme, layer: Surface): Color | ThemeBg {
    return paletteVar(theme, layer) ?? SURFACE_FALLBACK[layer];
}

/** Paints a whole row; truncation resets SGR, and nested colors release their own background. */
export function paintRow(theme: Theme, line: string, background: ThemeBg | Color): string {
    const code =
        typeof background === "string"
            ? theme.getBgAnsi(background)
            : backgroundAnsi(background, theme.getColorMode());
    return `${code}${line.replace(/\x1b\[(?:0|49)?m/g, (reset) => reset + code)}\x1b[49m`;
}

export function stageText(theme: Theme, stage: Stage, text: string): string {
    return theme.style(text, { fg: stageColor(theme, stage) });
}

const TOOL_STAGES = new Map<string, Stage>([
    ["read", "read"],
    ["grep", "search"],
    ["find", "search"],
    ["ls", "search"],
    ["edit", "edit"],
    ["write", "edit"],
]);

/** Built-in tools by base name, so namespaced calls such as `fs.read` keep their stage. */
export function toolStage(name: string): Stage | undefined {
    return TOOL_STAGES.get(name.slice(name.lastIndexOf(".") + 1));
}

const STAGE_LABELS: Readonly<Record<Stage, string>> = {
    thinking: "THINK",
    search: "SEARCH",
    read: "READ",
    edit: "EDIT",
};

/**
 * A badge is a neutral index tag or an explicit status label. It sits one step above its row:
 * raised on the canvas, active inside a raised card.
 */
export function badge(
    theme: Theme,
    text: string,
    fg: ThemeColor | Color = "text",
    layer: Surface = "surfaceRaised",
): string {
    return theme.style(` ${text.toUpperCase()} `, { fg, bg: surface(theme, layer) });
}

/** The stage marker names the action, such as THINK in gold, never its outcome. */
export function stageBadge(theme: Theme, stage: Stage, layer: Surface = "surfaceRaised"): string {
    return badge(theme, STAGE_LABELS[stage], stageColor(theme, stage), layer);
}

/** A key cap: the key in body text on the raised surface, as in the header and the dock. */
export function keyCap(theme: Theme, key: string): string {
    return theme.style(` ${key} `, { fg: "text", bg: surface(theme, "surfaceRaised") });
}

/** Uppercase parts joined by " / ", such as `OUTPUT` or `LUNE / CONTEXT`. */
export function indexLabel(theme: Theme, parts: readonly string[], color: ThemeColor = "muted") {
    return theme.fg(color, parts.map((part) => part.toUpperCase()).join(LABEL_SEPARATOR));
}

/**
 * Outcome markers stay readable without color. Done is implied by its mark, and running and
 * queued stay neutral, so only failures and cancellations name themselves.
 */
export const OUTCOME_FAILED = "[X]";
export function statusLabel(status: CallStatus, theme: Theme): string {
    return status === "failed"
        ? theme.fg("error", `${OUTCOME_FAILED} failed`)
        : status === "cancelled"
          ? theme.fg("dim", "cancelled")
          : "";
}

/** Plain parts are dimmed; pre-styled parts keep their own color. */
export function meta(theme: Theme, parts: readonly (string | undefined)[]): string {
    return parts
        .filter((part): part is string => !!part)
        .map((part) => (part.includes("\x1b[") ? part : theme.fg("dim", part)))
        .join(theme.fg("dim", SEPARATOR));
}

/**
 * A section heading inside an open card: the muted index label, then a hairline to the row end,
 * like a table header over its rows.
 */
export function sectionLabel(theme: Theme, label: string, width?: number): string {
    const text = indexLabel(theme, [label]);
    const rule = width === undefined ? 0 : width - label.length - 1;
    return rule > 0 ? `${text} ${theme.fg("borderMuted", "─".repeat(rule))}` : text;
}

/** Hover is monochrome: body text on the active surface, never a blue wash. */
export function hoverText(theme: Theme, text: string): string {
    return theme.style(text, { fg: "text", bg: surface(theme, "surfaceActive") });
}

export function branch(theme: Theme, last: boolean): string {
    return theme.fg("border", last ? LAST_BRANCH : BRANCH);
}
