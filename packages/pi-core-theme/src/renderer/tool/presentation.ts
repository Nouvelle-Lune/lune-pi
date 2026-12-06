import type { Theme } from "@earendil-works/pi-coding-agent";
import { hyperlink, visibleWidth } from "@earendil-works/pi-tui";
import { config } from "../../config/config.ts";
import { meta, SEPARATOR, stageText, statusMark, toolStage } from "../../ui/style.ts";
import type { CallStatus } from "./activity.ts";
import { fitSummary } from "./summary.ts";

export function formatDuration(milliseconds: number | undefined): string {
    if (milliseconds === undefined) return "";
    const seconds = milliseconds / 1000;
    return seconds < 1
        ? `${Math.round(milliseconds)}ms`
        : seconds < 60
          ? `${seconds.toFixed(1)}s`
          : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

// Cards and call trees share one row: mark, name, summary, then outcome metadata beside the command.
export function renderToolLine(
    theme: Theme,
    width: number,
    call: {
        name: string;
        summary: string;
        status: CallStatus;
        durationMs?: number;
        detail?: string;
        /** Links the summary after clipping, which would otherwise cut the OSC 8 sequence. */
        href?: string;
    },
    prefix = "",
    align: "inline" | "right" = "inline",
): string {
    const stage = toolStage(call.name);
    const name = stage ? stageText(theme, stage, call.name) : theme.fg("toolTitle", call.name);
    const title = `${prefix}${statusMark(call.status, theme)} ${name}`;
    const tail = meta(theme, [call.detail, formatDuration(call.durationMs)]);
    const gapWidth = align === "right" ? 2 : visibleWidth(SEPARATOR);
    const tailWidth = tail ? gapWidth + visibleWidth(tail) : 0;
    const room = Math.max(0, width - visibleWidth(title) - tailWidth - 2);
    const summary = fitSummary(call.summary, room, config.toolLabelClip || 80);
    const text = theme.fg("muted", summary);
    const head = summary ? `${title}  ${call.href ? hyperlink(text, call.href) : text}` : title;
    if (!tail) return head;
    if (align === "right") {
        const gap = width - visibleWidth(head) - visibleWidth(tail);
        if (gap >= 2) return `${head}${" ".repeat(gap)}${tail}`;
    }
    return `${head}${theme.fg("dim", SEPARATOR)}${tail}`;
}

/** Only non-zero outcomes that need attention; empty parts are dropped by `meta`. */
export function attentionCounts(theme: Theme, statuses: readonly CallStatus[]): string[] {
    const count = (status: CallStatus) => statuses.filter((value) => value === status).length;
    const running = count("running");
    const waiting = count("waiting");
    const failed = count("failed");
    const cancelled = count("cancelled");
    return [
        running ? theme.fg("muted", `${running} running`) : "",
        waiting ? theme.fg("warning", `${waiting} waiting`) : "",
        failed ? theme.fg("error", `${failed} failed`) : "",
        cancelled ? `${cancelled} cancelled` : "",
    ];
}

/** Totals lead; only non-zero outcomes that need attention follow. */
export function callCounts(theme: Theme, statuses: readonly CallStatus[]): string {
    return meta(theme, [
        `${statuses.length} ${statuses.length === 1 ? "call" : "calls"}`,
        ...attentionCounts(theme, statuses),
    ]);
}
