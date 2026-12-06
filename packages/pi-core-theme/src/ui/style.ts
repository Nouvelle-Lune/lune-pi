import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { parseColor, type Color } from "@earendil-works/pi-tui";
import { palettes } from "../palettes/index.ts";
import { animationFrame, type CallStatus } from "../renderer/tool/activity.ts";

// Every Lune surface shares this vocabulary so cards, call trees and thinking read as one system.
export const SEPARATOR = " · ";
export const SHOW_MORE = "click to show more";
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
const paletteStages = new Map<string, Partial<Record<Stage, Color>>>(
    Object.entries(palettes).map(([name, { definition }]) => {
        const vars: Readonly<Record<string, string>> = definition.vars;
        const stages = STAGES.filter((stage) => vars[stage]).map((stage) => [
            stage,
            parseColor(vars[stage]!),
        ]);
        return [name, Object.fromEntries(stages)];
    }),
);

export function stageColor(theme: Theme, stage: Stage): Color {
    return paletteStages.get(theme.name ?? "")?.[stage] ?? theme.colors[STAGE_FALLBACK[stage]];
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

/** Done is implied by its mark; failures and cancellations stay readable without color. */
export function statusLabel(status: CallStatus, theme: Theme): string {
    return status === "failed"
        ? theme.fg("error", "failed")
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

export function sectionLabel(theme: Theme, label: string): string {
    return theme.fg("dim", label);
}

export function branch(theme: Theme, last: boolean): string {
    return theme.fg("border", last ? LAST_BRANCH : BRANCH);
}
