import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { luneThemeTokens, type LuneThemeTokens } from "@lune_99/pi-lune-extensions-core/theme";

import type { ShellJob } from "../shell-manager.ts";
import { cell, fill } from "./cells.ts";
import {
    foregroundMeta,
    jobMeta,
    statusColor,
    statusMarker,
    type CommandPreviews,
    type ForegroundRow,
    type InspectorRow,
    type ThemeColor,
} from "./job-format.ts";
import type { WrappedOutput } from "./output-rows.ts";
import type { OutputViewport } from "./output-viewport.ts";
import { paintScrollbar, scrollThumb } from "./scrollbar.ts";

export interface JobListView {
    /** Only the rows the pane shows, beginning at `start` in the whole list. */
    visibleJobs: readonly InspectorRow[];
    start: number;
    totalJobs: number;
    selectedIndex: number;
    showScrollbar: boolean;
}

/**
 * The left pane.
 * › ◐ npm test                    running
 *   ◐ npm example bash ...        running
 */
export function renderJobList(
    theme: Theme,
    previews: CommandPreviews,
    view: JobListView,
    width: number,
    height: number,
): string[] {
    const contentWidth = width - 2;
    const tokens = luneThemeTokens(theme);

    const rows = view.visibleJobs.map((job, offset) => {
        const color = statusColor(job.status);
        const status = theme.fg(color, job.status);
        const selected = view.start + offset === view.selectedIndex;

        // Four columns go to the cursor and the status dot; the name then
        // reserves a gap column so it never touches the status text.
        const nameWidth = Math.max(4, contentWidth - 5 - visibleWidth(status));
        const preview = previews.fit(job.label ?? job.command, nameWidth);
        const name = selected
            ? theme.bold(bodyText(theme, tokens, preview))
            : theme.fg("muted", preview);

        const gap = Math.max(1, contentWidth - 4 - visibleWidth(name) - visibleWidth(status));

        const row = cell(
            (selected ? theme.fg("accent", "›") : " ") +
                ` ${theme.fg(color, statusMarker(job.status))} ${name}` +
                `${" ".repeat(gap)}${status}`,
            width,
        );

        return selected ? paintSelectedRow(theme, tokens, row) : row;
    });

    return paintScrollbar(
        theme,
        fill(rows, width, height),
        view.showScrollbar ? scrollThumb(view.start, height, view.totalJobs) : undefined,
    );
}

export function renderEmptyList(theme: Theme, width: number, height: number): string[] {
    return fill([cell(theme.fg("muted", "No background shell running"), width)], width, height);
}

export interface ForegroundDetailsView {
    row: ForegroundRow;
    /** How the move shortcut reads, for the note on moving every foreground command at once. */
    moveKeyLabel: string;
}

/**
 * The right pane for a foreground command: what runs and where. Its output streams in the
 * transcript, so the pane only says how to move it.
 */
export function renderForegroundDetails(
    theme: Theme,
    previews: CommandPreviews,
    view: ForegroundDetailsView,
    width: number,
    height: number,
): string[] {
    const { row } = view;
    const contentWidth = width - 2;
    const color = statusColor(row.status);
    const tokens = luneThemeTokens(theme);
    const command = theme.bold(
        bodyText(theme, tokens, previews.fit(row.command, Math.max(4, contentWidth - 2))),
    );
    const key = (text: string): string => theme.fg("text", text);
    const muted = (text: string): string => theme.fg("muted", text);

    const rows: string[] = [
        cell(`${theme.fg(color, statusMarker(row.status))} ${command}`, width),
        ...wrap(
            theme,
            theme.fg(color, row.status) + muted(` · ${foregroundMeta(row)}`),
            contentWidth,
        ),
        cell("", width),
        ...wrap(
            theme,
            muted("Its output streams in the transcript while the agent waits for it."),
            contentWidth,
        ),
        cell("", width),
        ...wrap(
            theme,
            key("b") +
                muted(" moves it to a background shell; ") +
                key(view.moveKeyLabel) +
                muted(" moves every foreground command."),
            contentWidth,
        ),
    ];

    return fill(rows, width, height);
}

export interface DetailsView {
    job: Readonly<ShellJob>;
    output: WrappedOutput;
    viewport: OutputViewport;
    showScrollbar: boolean;
}

/** The right pane: the selected job's status line, then its output through the viewport. */
export function renderDetails(
    theme: Theme,
    previews: CommandPreviews,
    view: DetailsView,
    width: number,
    height: number,
): string[] {
    const { job, output } = view;
    const contentWidth = width - 2;
    const color = statusColor(job.status);
    const tokens = luneThemeTokens(theme);
    const command = theme.bold(
        bodyText(theme, tokens, previews.fit(job.command, Math.max(4, contentWidth - 2))),
    );

    const rows: string[] = [
        cell(`${theme.fg(color, statusMarker(job.status))} ${command}`, width),
        ...wrap(
            theme,
            theme.fg(color, job.status) + theme.fg("muted", ` · ${jobMeta(job)}`),
            contentWidth,
        ),
    ];

    if (job.error) {
        rows.push(...wrap(theme, `Error: ${job.error}`, contentWidth, "error"));
    }

    // The blank line and the Output header stay fixed, so the scrolling window gets what is left.
    const available = Math.max(0, height - rows.length - 2);
    const window = view.viewport.view(output, available, view.showScrollbar);

    const header = [
        theme.fg("muted", "OUTPUT"),
        theme.fg("dim", ` · ${output.lineCount} ${output.lineCount === 1 ? "line" : "lines"}`),
    ];

    if (window.newestHidden > 0) {
        header.push(theme.fg("warning", ` · paused ↑${window.newestHidden}`));
    }

    rows.push(cell("", width), cell(header.join(""), width));

    if (output.lineCount === 0) {
        rows.push(
            cell(
                theme.fg("muted", job.status === "running" ? "no output yet" : "no output"),
                width,
            ),
        );
    } else {
        rows.push(
            ...paintScrollbar(
                theme,
                window.rows.map((line) => cell(line, width)),
                window.position && view.showScrollbar
                    ? scrollThumb(window.position.start, available, window.position.total)
                    : undefined,
            ),
        );
    }

    return fill(rows, width, height);
}

function wrap(theme: Theme, text: string, width: number, color?: ThemeColor): string[] {
    return wrapTextWithAnsi(text, width).map((line) => (color ? theme.fg(color, line) : line));
}

/** Body text under the theme's own ink; the standalone fallback keeps the plain `text` token. */
function bodyText(theme: Theme, tokens: LuneThemeTokens | undefined, text: string): string {
    return tokens ? tokens.inkText(text) : theme.fg("text", text);
}

/**
 * Paints a whole row with the neutral raised surface the other Lune surfaces use for selection.
 *
 * The last column stays unpainted: the scrollbar paint replaces it, and a background reset cut
 * there would corrupt the escape sequence.
 */
function paintSelectedRow(theme: Theme, tokens: LuneThemeTokens | undefined, row: string): string {
    const body = row.endsWith(" ") ? row.slice(0, -1) : row;

    // The theme's own painter re-applies the surface across inner resets and closes it after the row.
    if (tokens) {
        return `${tokens.paintRow(body, "surfaceActive")}${row.slice(body.length)}`;
    }

    // Reapply the background across ANSI resets while keeping the scrollbar column unpainted.
    const painted = body
        .split(/(\x1b\[[\d;:]*m)/)
        .map((part, index) =>
            index % 2 === 0 && part.length > 0 ? theme.bg("userMessageBg", part) : part,
        )
        .join("");

    return `${painted}${row.slice(body.length)}`;
}
