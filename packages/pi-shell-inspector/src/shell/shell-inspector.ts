import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";

import {
    Key,
    matchesKey,
    type Component,
    type TuiMouseEvent,
    type TuiMouseEventResult,
} from "@earendil-works/pi-tui";

import { FooterNotice } from "./inspector/footer-notice.ts";
import {
    assembleFrame,
    renderBottomSeparator,
    renderFooter,
    renderHeader,
} from "./inspector/frame.ts";
import {
    BODY_TOP,
    listWindowStart,
    paneGeometry,
    type PaneGeometry,
} from "./inspector/geometry.ts";
import {
    CommandPreviews,
    isForegroundRow,
    type ForegroundRow,
    type InspectorRow,
    type ThemeColor,
} from "./inspector/job-format.ts";
import { OutputRowsCache } from "./inspector/output-rows.ts";
import { OutputViewport } from "./inspector/output-viewport.ts";
import {
    renderDetails,
    renderEmptyList,
    renderForegroundDetails,
    renderJobList,
} from "./inspector/panes.ts";
import { ScrollbarVisibility } from "./inspector/scrollbar.ts";
import type { ForegroundRuns } from "./foreground-runs.ts";
import { formatKeyLabel } from "./key-label.ts";
import { formatShellCommand } from "./shell-command.ts";
import type { ShellManager } from "./shell-manager.ts";

const REFRESH_INTERVAL_MS = 1000;

export async function openShellInspector(
    ctx: ExtensionContext,
    manager: ShellManager,
    runs?: ForegroundRuns,
): Promise<void> {
    await ctx.ui.custom<void>(
        (tui, _theme, _keybindings, done) => {
            const inspector = new ShellInspector(
                ctx,
                manager,
                () => tui.requestRender(),
                () => done(),
                () => tui.terminal.rows,
                ctx.ui.theme,
                runs,
            );

            return inspector;
        },
        {
            overlay: true,

            overlayOptions: {
                anchor: "center",

                width: "80%",
                minWidth: 70,

                maxHeight: "75%",

                margin: 2,
            },
        },
    );
}

/**
 * Pane layout of the last frame. Mouse events arrive as overlay-local cells, so hit-testing
 * has to use the geometry the user actually sees rather than recompute it from a new width.
 */
interface FrameLayout {
    geometry: PaneGeometry;
    listStart: number;
    /** Row IDs as the list showed them, so a click selects the shell the user saw in that row. */
    order: readonly string[];
    /** Columns of the back-to-bottom label on the bottom separator, while one is drawn. */
    backToBottom?: { start: number; end: number };
}

export class ShellInspector implements Component {
    private readonly ctx: ExtensionContext;
    private readonly manager: ShellManager;
    private readonly requestRender: () => void;
    private readonly close: () => void;
    private readonly terminalRows: () => number;
    private readonly theme: Theme;
    private readonly runs: ForegroundRuns | undefined;

    private selectedId: string | undefined;
    /** Row of the selection in the last frame, which a cleared shell leaves to the next one. */
    private selectedIndex = 0;
    private unsubscribeJobs: (() => void) | undefined;
    private unsubscribeRuns: (() => void) | undefined;
    private refreshTimer: ReturnType<typeof setInterval> | undefined;

    private readonly viewport = new OutputViewport();
    private readonly outputs = new OutputRowsCache();
    private readonly previews = new CommandPreviews();
    private readonly scrollbars: ScrollbarVisibility;
    private readonly footerNotice: FooterNotice;
    private outputWidth = 1;
    private layout: FrameLayout | undefined;

    constructor(
        ctx: ExtensionContext,
        manager: ShellManager,
        requestRender: () => void,
        close: () => void,
        terminalRows: () => number = () => 40,
        theme: Theme = ctx.ui.theme,
        runs?: ForegroundRuns,
    ) {
        this.ctx = ctx;
        this.manager = manager;
        this.requestRender = requestRender;
        this.close = close;
        this.terminalRows = terminalRows;
        this.theme = theme;
        this.runs = runs;

        this.scrollbars = new ScrollbarVisibility(() => this.requestRender());
        this.footerNotice = new FooterNotice(() => this.requestRender());

        // The selection is memory-only state on the manager: reopening the overlay resumes the last
        // shell, while a fresh session starts on the first shell.
        this.selectedId = this.manager.getInspectorJobId();

        this.unsubscribeJobs = this.manager.subscribe(() => {
            this.syncRefreshTimer();
            this.requestRender();
        });

        // A foreground command joins the list once it runs long, and leaves it when it ends or moves.
        this.unsubscribeRuns = this.runs?.subscribe(() => {
            this.syncRefreshTimer();
            this.requestRender();
        });

        this.syncRefreshTimer();
    }

    handleInput(data: string): void {
        if (matchesKey(data, Key.escape)) {
            this.dispose();
            this.close();
            return;
        }

        const selected = this.selectedJob();

        if (!selected) {
            return;
        }

        if (isForegroundRow(selected)) {
            this.handleForegroundInput(selected, data);
            return;
        }

        if (data === "x") {
            this.manager.settleJob(selected.id, {
                type: "killed",
                error: "Shell killed by user",
            });
            return;
        }

        if (data === "c") {
            this.clearSelectedJob(selected);
            return;
        }

        if (matchesKey(data, Key.home)) {
            this.jumpToOldestLine();
            return;
        }

        if (matchesKey(data, Key.end)) {
            this.followNewestLine();
            return;
        }

        if (matchesKey(data, Key.shift("up")) || matchesKey(data, Key.shift("k"))) {
            this.scrollOutput(-1);
            return;
        }

        if (matchesKey(data, Key.shift("down")) || matchesKey(data, Key.shift("j"))) {
            this.scrollOutput(1);
            return;
        }

        this.handleListNavigation(data);
    }

    /** A foreground command has no output pane here: it can only move to a background shell. */
    private handleForegroundInput(row: ForegroundRow, data: string): void {
        if (data === "b") {
            this.moveToBackground(row);
            return;
        }

        this.handleListNavigation(data);
    }

    private handleListNavigation(data: string): void {
        if (matchesKey(data, Key.down) || data === "j") {
            this.moveSelection(1);
        } else if (matchesKey(data, Key.up) || data === "k") {
            this.moveSelection(-1);
        }
    }

    private moveToBackground(row: ForegroundRow): void {
        // The background shell keeps the call's id, so the selection stays on the moved command.
        if (this.runs?.move(row.id)) {
            this.viewport.follow();
            this.showNotice(
                `Moved ${formatShellCommand(row.command, 28)} to background`,
                "success",
            );
        } else {
            this.showNotice("Move failed, the command already ended", "accent");
        }
    }

    /**
     * Fullscreen mode routes the mouse here; regular mode leaves it to the terminal, so every
     * action below also has a key.
     */
    handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
        const layout = this.layout;

        if (!layout) {
            return undefined;
        }

        const { bodyHeight, rightStart } = layout.geometry;

        if (event.type === "wheel") {
            const delta = event.wheelDelta ?? 0;

            if (event.x >= rightStart) {
                this.scrollOutput(delta);
            } else {
                this.moveSelection(delta);
            }

            // Unhandled wheel events would fall through to the transcript behind the overlay.
            return { handled: true };
        }

        // Only presses on a job row or the back-to-bottom label are claimed: anything else keeps
        // the TUI's text selection, which is how output gets copied out of the pane.
        if (event.type !== "press" || event.button !== "left") {
            return undefined;
        }

        const label = layout.backToBottom;

        if (
            label &&
            event.y === BODY_TOP + bodyHeight &&
            event.x >= label.start &&
            event.x < label.end
        ) {
            this.followNewestLine();

            return { handled: true };
        }

        const row = event.y - BODY_TOP;

        if (event.x < 1 || event.x >= rightStart - 1 || row < 0 || row >= bodyHeight) {
            return undefined;
        }

        const jobs = this.listedJobs();
        const index = jobs.findIndex((job) => job.id === layout.order[layout.listStart + row]);

        if (index === -1) {
            return undefined;
        }

        this.selectJob(jobs, index);

        return { handled: true };
    }

    render(width: number): string[] {
        const jobs = this.listedJobs();
        const hasJobs = jobs.length > 0;

        this.syncRefreshTimer();

        const index = this.selectionIndex(jobs);

        if (hasJobs) {
            this.selectedIndex = index;
            this.selectedId = jobs[index]!.id;
        } else {
            this.selectedIndex = 0;
            this.selectedId = undefined;
            this.viewport.reset();
        }

        // The shell the user sees is also what a later reopen should restore.
        this.manager.setInspectorJobId(this.selectedId);

        const geometry = paneGeometry(width, this.terminalRows());
        const { bodyHeight, leftWidth, rightWidth } = geometry;
        const listStart = listWindowStart(this.selectedIndex, jobs.length, bodyHeight);

        const layout: FrameLayout = { geometry, listStart, order: jobs.map((job) => job.id) };
        const selected = hasJobs ? jobs[this.selectedIndex]! : undefined;
        this.layout = layout;

        const left = hasJobs
            ? renderJobList(
                  this.theme,
                  this.previews,
                  {
                      visibleJobs: jobs.slice(listStart, listStart + bodyHeight),
                      start: listStart,
                      totalJobs: jobs.length,
                      selectedIndex: this.selectedIndex,
                      showScrollbar: this.scrollbars.isVisible("jobs"),
                  },
                  leftWidth,
                  bodyHeight,
              )
            : renderEmptyList(this.theme, leftWidth, bodyHeight);

        let right: string[] = [];

        if (selected && isForegroundRow(selected)) {
            right = renderForegroundDetails(
                this.theme,
                this.previews,
                { row: selected, moveKeyLabel: formatKeyLabel(this.runs?.moveKey ?? "") },
                rightWidth,
                bodyHeight,
            );
        } else if (selected) {
            this.outputWidth = rightWidth - 2;
            right = renderDetails(
                this.theme,
                this.previews,
                {
                    job: selected,
                    output: this.outputs.get(this.manager, selected.id, this.outputWidth),
                    viewport: this.viewport,
                    showScrollbar: this.scrollbars.isVisible("output"),
                },
                rightWidth,
                bodyHeight,
            );
        }

        const foregroundSelected = selected !== undefined && isForegroundRow(selected);

        // The details pane clamps the output position, so the separator can only read it afterwards.
        const header = renderHeader(
            this.theme,
            geometry.innerWidth,
            jobs.length,
            this.manager.jobsStatusStat.runningCount,
            jobs.filter(isForegroundRow).length,
        );
        const separator = renderBottomSeparator(
            this.theme,
            geometry,
            hasJobs && !foregroundSelected && this.viewport.paused,
        );

        layout.backToBottom = separator.label;

        return assembleFrame(this.theme, geometry, {
            header,
            left,
            right,
            separator: separator.line,
            footer: renderFooter(
                this.theme,
                geometry.innerWidth,
                this.footerNotice.active,
                foregroundSelected,
            ),
        });
    }

    invalidate(): void {}

    /** Called by the overlay on teardown, and by the Esc path before closing. */
    dispose(): void {
        // Both resources outlive the component unless someone releases them:
        // the timer would otherwise keep rendering into a disposed TUI.
        if (this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = undefined;
        }

        this.footerNotice.dispose();
        this.scrollbars.dispose();
        this.outputs.clear();
        this.previews.clear();

        this.unsubscribeJobs?.();
        this.unsubscribeJobs = undefined;
        this.unsubscribeRuns?.();
        this.unsubscribeRuns = undefined;
    }

    private clearSelectedJob(
        job: Readonly<{ id: string; label?: string; command: string }> | undefined,
    ): void {
        if (!job) {
            return;
        }

        if (this.manager.clearJob(job.id)) {
            this.viewport.follow();
            this.showNotice(
                `Cleared ${formatShellCommand(job.label ?? job.command, 28)}`,
                "success",
            );
        } else {
            this.showNotice("Clear failed, only completed, failed, or killed", "accent");
        }
    }

    private showNotice(text: string, color: ThemeColor): void {
        this.footerNotice.show(text, color);
        this.requestRender();
    }

    /**
     * Long-running foreground commands first, then running shells, then the rest. Each part keeps
     * start order, so rows move only as commands start, move or settle.
     */
    private listedJobs(): readonly InspectorRow[] {
        const jobs = this.manager.getAllJobsList();
        const foreground: ForegroundRow[] = (this.runs?.listLong() ?? []).map((run) => ({
            ...run,
            status: "foreground",
        }));

        return [
            ...foreground,
            ...jobs.filter((job) => job.status === "running"),
            ...jobs.filter((job) => job.status !== "running"),
        ];
    }

    /**
     * The selected shell's row, or -1 without shells. A cleared shell leaves its row to the next one.
     */
    private selectionIndex(jobs: readonly InspectorRow[]): number {
        const index = jobs.findIndex((job) => job.id === this.selectedId);

        return index === -1 ? Math.min(this.selectedIndex, jobs.length - 1) : index;
    }

    private selectedJob(): InspectorRow | undefined {
        const jobs = this.listedJobs();

        return jobs[this.selectionIndex(jobs)];
    }

    private moveSelection(step: number): void {
        const jobs = this.listedJobs();

        if (jobs.length === 0 || step === 0) {
            return;
        }

        const index = this.selectionIndex(jobs);

        this.selectJob(jobs, Math.min(jobs.length - 1, Math.max(0, index + step)));
    }

    private selectJob(jobs: readonly InspectorRow[], index: number): void {
        const job = jobs[index];

        if (!job || job.id === this.selectedId) {
            return;
        }

        this.selectedId = job.id;
        this.selectedIndex = index;
        this.manager.setInspectorJobId(job.id);

        // A different job has a different output; reading it from the middle would be confusing.
        this.viewport.follow();
        this.scrollbars.hide("output");

        if (this.layout && jobs.length > this.layout.geometry.bodyHeight) {
            this.scrollbars.show("jobs");
        }

        this.requestRender();
    }

    private scrollOutput(step: number): void {
        const job = this.selectedJob();

        // A foreground command's output streams in the transcript, not in this pane.
        if (!job || isForegroundRow(job)) {
            return;
        }

        const result = this.viewport.scrollBy(step, () =>
            this.outputs.get(this.manager, job.id, this.outputWidth),
        );

        if (result === "ignored") {
            return;
        }

        if (result === "moved") {
            this.scrollbars.show("output");
        }

        this.requestRender();
    }

    private jumpToOldestLine(): void {
        if (this.viewport.jumpToOldest()) {
            this.scrollbars.show("output");
        }

        this.requestRender();
    }

    private followNewestLine(): void {
        if (this.viewport.follow()) {
            this.scrollbars.show("output");
        }

        this.requestRender();
    }

    private syncRefreshTimer(): void {
        // A foreground row shows how long its command has run, so it ticks like a running shell.
        const hasRunningJobs =
            this.manager.jobsStatusStat.runningCount > 0 || (this.runs?.listLong().length ?? 0) > 0;

        if (hasRunningJobs && !this.refreshTimer) {
            this.refreshTimer = setInterval(() => {
                this.requestRender();
            }, REFRESH_INTERVAL_MS);
        }

        if (!hasRunningJobs && this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = undefined;
        }
    }
}
