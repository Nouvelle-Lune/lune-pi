import type { Theme, ThemeBg, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
    backgroundAnsi,
    mixColors,
    parseColor,
    truncateToWidth,
    visibleWidth,
    type Color,
} from "@earendil-works/pi-tui";
import { palettes } from "../palettes/index.ts";
import type { LuneStage, LuneSurface, LuneTone } from "@lune_99/pi-lune-extensions-core/theme";
import { animationFrame, type CallStatus } from "../renderer/tool/activity.ts";

// Every Lune surface shares this vocabulary so cards, call trees and thinking read as one system.
export const SEPARATOR = " · ";
// Index labels name a section or surface; identifiers such as tool names never pass through them.
export const LABEL_SEPARATOR = " / ";
// Disclosure shows its real state: [+] opens a collapsed surface, [-] closes an open one.
export const OPEN_MARK = "[+]";
export const CLOSE_MARK = "[-]";
export const SHOW_MORE = `${OPEN_MARK} more`;
export const SHOW_LESS = `${CLOSE_MARK} less`;
export const BRANCH = "├";
export const LAST_BRANCH = "└";
export const THINKING_MARK = "✻";
/** Hangs a call's result under its row, as in `⎿  Added 3 lines`. */
export const RESULT_MARK = "⎿";
// A running call waxes through the moon; settled calls are full or new moons.
export const MOON_PHASES = ["◐", "◓", "◑", "◒"] as const;
/** The moon of work under way, a phase further with each animation frame. */
export const turningMoon = () => MOON_PHASES[animationFrame() % MOON_PHASES.length]!;
const DONE_MARK = "●";
/** A compaction, under way on the input box and then as a row of its turn, where it is none of the calls. */
export const COMPACTION_MARK = "◇";
export const FAILED_NODE = "✕";

// Running is neutral: stage hues name the action, and only outcomes get semantic color.
function statusColor(status: CallStatus) {
    return status === "running"
        ? "muted"
        : status === "failed"
          ? "error"
          : status === "waiting"
            ? "warning"
            : status === "cancelled"
              ? "dim"
              : "success";
}

export function statusMark(status: CallStatus, theme: Theme): string {
    const mark =
        status === "running"
            ? turningMoon()
            : status === "cancelled"
              ? "○"
              : status === "waiting"
                ? "?"
                : DONE_MARK;
    return theme.fg(statusColor(status), mark);
}

/**
 * A narrative step's mark on the spine. One that worked takes the hue of its stage, so a turn reads
 * by what it did and only trouble changes the shape.
 */
export function stageNode(theme: Theme, status: CallStatus, stage?: LuneStage): string {
    if (status === "failed") return theme.fg("error", FAILED_NODE);
    if (status !== "done") return statusMark(status, theme);
    return stage ? stageText(theme, stage, DONE_MARK) : theme.fg("muted", DONE_MARK);
}

/** A stage names the kind of action, never its outcome. */
export type Stage = LuneStage;
export const STAGES: readonly Stage[] = ["thinking", "search", "read", "edit", "run", "agent"];
// Palettes without stage vars borrow the nearest semantic role, so stages stay apart in any theme.
const STAGE_FALLBACK: Readonly<Record<Stage, ThemeColor>> = {
    thinking: "warning",
    search: "syntaxString",
    read: "syntaxFunction",
    edit: "syntaxKeyword",
    run: "bashMode",
    agent: "syntaxType",
};
const SURFACES: readonly LuneSurface[] = ["surfaceRaised", "surfaceActive"];
// Palettes without elevation vars use Pi's nearest backgrounds, which they already tune.
const SURFACE_FALLBACK: Readonly<Record<LuneSurface, ThemeBg>> = {
    surfaceRaised: "userMessageBg",
    surfaceActive: "selectedBg",
};
const CHROME_VARS = ["ink", "controlBorder", "phase5"] as const;
type ChromeVar = (typeof CHROME_VARS)[number];
type PaletteVar = Stage | LuneSurface | ChromeVar;
const paletteVars = new Map<string, Partial<Record<PaletteVar, Color>>>(
    Object.entries(palettes).map(([name, { definition }]) => {
        const vars: Readonly<Record<string, string>> = definition.vars;
        const known = [...STAGES, ...SURFACES, ...CHROME_VARS]
            .filter((key) => vars[key])
            .map((key) => [key, parseColor(vars[key]!)]);
        return [name, Object.fromEntries(known)];
    }),
);
const paletteVar = (theme: Theme, key: PaletteVar) => paletteVars.get(theme.name ?? "")?.[key];

export function stageColor(theme: Theme, stage: Stage): Color {
    return paletteVar(theme, stage) ?? theme.colors[STAGE_FALLBACK[stage]];
}

export function inkColor(theme: Theme): Color {
    return paletteVar(theme, "ink") ?? theme.colors.text;
}

export function inkText(theme: Theme, text: string): string {
    return theme.style(text, { fg: inkColor(theme) });
}

/** Full moonlight, the brightest phase of a palette's moon. */
export function moonlightColor(theme: Theme): Color {
    return paletteVar(theme, "phase5") ?? theme.colors.text;
}

/** Words lit like a rising moon: from the accent to full moonlight, a step for each character. */
export function moonrise(theme: Theme, words: readonly string[]): string[] {
    const last = words.reduce((sum, word) => sum + [...word].length, 0) - 1;
    const light = moonlightColor(theme);
    let step = 0;
    return words.map((word) =>
        [...word]
            .map((char) => {
                const risen = last > 0 ? step++ / last : 1;
                const fg = mixColors(theme.colors.accent, light, risen, "srgb");
                return theme.style(char, { fg, bold: true });
            })
            .join(""),
    );
}

export function controlBorderColor(theme: Theme): Color {
    return paletteVar(theme, "controlBorder") ?? theme.colors.border;
}

export function surface(theme: Theme, layer: LuneSurface): Color | ThemeBg {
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

export function validStage(value: unknown): Stage | undefined {
    return STAGES.find((stage) => stage === value);
}

const TOOL_STAGES = new Map<string, Stage>([
    ["read", "read"],
    ["memory_location", "read"],
    ["subagent_status", "read"],
    ["grep", "search"],
    ["find", "search"],
    ["ls", "search"],
    ["brave_web_search", "search"],
    ["web_search", "search"],
    ["tool_search", "search"],
    ["edit", "edit"],
    ["write", "edit"],
    ["note_write", "edit"],
    ["note_update", "edit"],
    ["note_retract", "edit"],
    ["bash", "run"],
    ["powershell", "run"],
    ["background_shell", "run"],
    ["kill_background_shell", "run"],
    ["codemode", "run"],
    ["subagent_start", "agent"],
    ["subagent_send", "agent"],
    ["subagent_stop", "agent"],
    ["subagent_archive", "agent"],
    ["ask_user_questions", "agent"],
    ["withdraw_user_questions", "agent"],
]);

/** Built-in and Lune tools by base name, so namespaced calls such as `fs.read` keep their stage. */
export function toolStage(name: string): Stage | undefined {
    return TOOL_STAGES.get(name.slice(name.lastIndexOf(".") + 1));
}

export function uniformStage(stages: readonly (Stage | undefined)[]): Stage | undefined {
    const first = stages[0];
    return first !== undefined && stages.every((stage) => stage === first) ? first : undefined;
}

const STAGE_LABELS: Readonly<Record<Stage, string>> = {
    thinking: "THINK",
    search: "SEARCH",
    read: "READ",
    edit: "EDIT",
    run: "RUN",
    agent: "AGENT",
};

/**
 * A badge is a neutral index tag or an explicit status label: uppercase colored text, never a
 * filled chip, so it reads the same on any terminal background.
 */
export function badge(theme: Theme, text: string, fg: ThemeColor | Color = "text"): string {
    return theme.style(text.toUpperCase(), { fg });
}

/** The stage marker names the action, such as THINK in gold, never its outcome. */
export function stageBadge(theme: Theme, stage: Stage): string {
    return badge(theme, STAGE_LABELS[stage], stageColor(theme, stage));
}

/** A key in body text without a background, as in the header and the dock. */
export function keyLabel(theme: Theme, key: string): string {
    return theme.fg("text", key);
}

/** Uppercase parts joined by " / ", such as `OUTPUT` or `LUNE / CONTEXT`. */
export function indexLabel(
    theme: Theme,
    parts: readonly string[],
    color: ThemeColor | Color = "muted",
) {
    return theme.style(parts.map((part) => part.toUpperCase()).join(LABEL_SEPARATOR), {
        fg: color,
    });
}

const LUNE_TONES: ReadonlySet<unknown> = new Set<LuneTone>([
    "text",
    "muted",
    "dim",
    "accent",
    "success",
    "warning",
    "error",
]);

export function normalizeTone(tone: unknown, fallback: LuneTone = "text"): LuneTone {
    return LUNE_TONES.has(tone) ? (tone as LuneTone) : fallback;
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
    if (width === undefined) return text;
    const rule = width - visibleWidth(text) - 1;
    return rule > 0
        ? `${text} ${theme.fg("borderMuted", "─".repeat(rule))}`
        : truncateToWidth(text, width, "…");
}

/** Hover is monochrome: body text on the active surface, never a blue wash. */
export function hoverText(theme: Theme, text: string): string {
    return theme.style(text, { fg: "text", bg: surface(theme, "surfaceActive") });
}

export function branch(theme: Theme, last: boolean): string {
    return theme.fg("border", last ? LAST_BRANCH : BRANCH);
}
