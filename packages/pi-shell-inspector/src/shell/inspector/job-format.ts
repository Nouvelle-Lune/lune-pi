import type { Theme } from "@earendil-works/pi-coding-agent";

import type { ForegroundRunView } from "../foreground-runs.ts";
import { collapseShellCommand, fitShellCommand } from "../shell-command.ts";
import type { ShellJob } from "../shell-manager.ts";

/** A running foreground command as an inspector row: the user can move it to a background shell. */
export interface ForegroundRow extends ForegroundRunView {
    readonly status: "foreground";
    readonly label?: undefined;
}

/** One row of the inspector's list. */
export type InspectorRow = Readonly<ShellJob> | ForegroundRow;

export type RowStatus = InspectorRow["status"];

export function isForegroundRow(row: InspectorRow): row is ForegroundRow {
    return row.status === "foreground";
}

export type ThemeColor = Parameters<Theme["fg"]>[0];

const MAX_CACHED_COMMANDS = 64;

/**
 * Single-row previews of job commands.
 *
 * Collapsing and measuring scales with the command length, and a heredoc script is tens of
 * kilobytes; the same few commands are previewed again on every frame, so they are done once.
 */
export class CommandPreviews {
    private readonly byCommand = new Map<
        string,
        { collapsed: string; fitted: Map<number, string> }
    >();

    fit(command: string, maxWidth: number): string {
        let entry = this.byCommand.get(command);

        if (!entry) {
            if (this.byCommand.size >= MAX_CACHED_COMMANDS) {
                this.byCommand.clear();
            }

            entry = { collapsed: collapseShellCommand(command), fitted: new Map() };
            this.byCommand.set(command, entry);
        }

        let preview = entry.fitted.get(maxWidth);

        if (preview === undefined) {
            preview = fitShellCommand(entry.collapsed, maxWidth);
            entry.fitted.set(maxWidth, preview);
        }

        return preview;
    }

    clear(): void {
        this.byCommand.clear();
    }
}

export function statusColor(status: RowStatus): ThemeColor {
    switch (status) {
        case "foreground":
            return "accent";
        case "running":
            return "warning";
        case "completed":
            return "success";
        case "failed":
            return "error";
        case "killed":
            return "dim";
    }
}

export function statusMarker(status: RowStatus): string {
    switch (status) {
        case "foreground":
        case "running":
            return "◐";
        case "killed":
            return "○";
        case "completed":
        case "failed":
            return "●";
    }
}

/** What the details pane says under a foreground command: where it runs and for how long. */
export function foregroundMeta(row: ForegroundRow): string {
    return [row.cwd, formatDuration(Date.now() - row.startedAt)].join(" · ");
}

export function jobMeta(job: Readonly<ShellJob>): string {
    const parts = [job.cwd, formatDuration((job.finishedAt ?? Date.now()) - job.startedAt)];

    if (job.exitCode !== undefined) {
        parts.push(`exit ${job.exitCode}`);
    }

    return parts.join(" · ");
}

export function formatDuration(ms: number): string {
    if (ms < 1000) {
        return `${ms}ms`;
    }

    const seconds = ms / 1000;

    if (seconds < 60) {
        return `${seconds.toFixed(1)}s`;
    }

    const minutes = Math.floor(seconds / 60);

    if (minutes < 60) {
        return `${minutes}m${Math.floor(seconds % 60)}s`;
    }

    return `${Math.floor(minutes / 60)}h${minutes % 60}m`;
}
