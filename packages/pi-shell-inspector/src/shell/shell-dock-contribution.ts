import type { ExtensionContext, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import {
    createDockContribution,
    dockMoon,
    type DockHandle,
    type LuneDockSnapshot,
} from "@lune_99/pi-lune-extensions-core/dock";
import { DockAlerts } from "./dock-alert.ts";
import { fitRanked, type RankedPart } from "./dock-line.ts";
import type { ForegroundRuns } from "./foreground-runs.ts";
import { moveToBackgroundHint, ShellDock } from "./shell-dock.ts";
import { collapseShellCommand } from "./shell-command.ts";
import { openShellInspector } from "./shell-inspector.ts";
import type { ShellJob, ShellManager, ShellManagerEvent } from "./shell-manager.ts";

export const SHELL_CONTRIBUTION_ID = "shell-inspector";

/**
 * Ranks of the line's parts: a narrow cell drops the lowest first, so the move hint of a running
 * foreground command stays longest, then failures, and the runtime goes before the command it
 * belongs to.
 */
const MOVE_HINT_RANK = 6;
const FAILED_RANK = 5;
const RUNNING_RANK = 4;
const COMPLETED_RANK = 3;
const LATEST_RANK = 2;
const ELAPSED_RANK = 1;
/** The longest name of the one running job, so a long command leaves room for the other items. */
const NAME_WIDTH = 28;

/**
 * The Dock item of the background shells. Its lines count the jobs by status and never cut a
 * part: a narrow cell leaves out whole parts, then the title. A failed or killed job turns the
 * marker red for a short time, or until the user opens the inspector.
 */
export class ShellDockContribution {
    private generation = 0;
    private readonly alerts = new DockAlerts(() => this.render());
    private ctx: ExtensionContext | undefined;
    private timer: ReturnType<typeof setInterval> | undefined;
    private readonly manager: ShellManager;
    private readonly runs: ForegroundRuns | undefined;
    private readonly dock: DockHandle;

    /** Without `runs` the item shows the background shells only. */
    constructor(manager: ShellManager, runs?: ForegroundRuns) {
        this.manager = manager;
        this.runs = runs;
        this.dock = createDockContribution({
            id: SHELL_CONTRIBUTION_ID,
            getSnapshot: (ctx) => this.getSnapshot(ctx),
            activate: (ctx) => this.open(ctx),
            standalone: new ShellDock(manager, runs),
        });
    }

    attach(ctx: ExtensionContext): void {
        this.detach({ retired: true });
        this.ctx = ctx;
        this.dock.attach(ctx);
        this.syncTimer();
    }

    detach(options?: { retired?: boolean }): void {
        this.generation++;
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        this.ctx = undefined;
        this.dock.detach(options);
        this.alerts.clear();
    }

    onManagerEvent(event: ShellManagerEvent): void {
        if (event.type === "jobs-cleared") this.alerts.clear();
        if (event.type === "job-cleared") this.alerts.forget(event.id);
        // Output chunks affect the independent command/runtime row, not the shared summary.
        this.dock.refresh({ summaryChanged: event.type !== "output-updated" });
        this.syncTimer();
    }

    /** A foreground command started, ended, moved, or became long enough to offer the move. */
    onForegroundRunsChanged(): void {
        this.dock.refresh({ summaryChanged: true });
    }

    render(): void {
        this.dock.refresh();
    }

    private syncTimer(): void {
        if (this.ctx?.mode === "tui" && this.manager.getRunningJobsList().length > 0) {
            this.timer ??= setInterval(() => this.render(), 1000);
        } else if (this.timer) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
    }

    /** Base names the item; detail adds the counts; full adds the latest job and its runtime. */
    getSnapshot(ctx = this.ctx!): LuneDockSnapshot {
        const theme = ctx.ui.theme;
        const jobs = this.manager.getAllJobsList();
        const failed = jobs.filter((job) => job.status === "failed" || job.status === "killed");
        const running = jobs.filter((job) => job.status === "running");
        const completed = jobs.filter((job) => job.status === "completed");
        let color: ThemeColor;
        // A function, since the moon of a running job turns between snapshots.
        let marker: string | (() => string);
        if (failed.some((job) => this.alerts.shows(job.id, job.finishedAt))) {
            color = "error";
            marker = "✕";
        } else if (running.length > 0) {
            color = "warning";
            marker = dockMoon;
        } else if (failed.length > 0) {
            // Settled with failures: green would claim success, and red stays for new failures.
            color = "muted";
            marker = "●";
        } else if (completed.length > 0) {
            color = "success";
            marker = "●";
        } else {
            color = "dim";
            marker = "○";
        }
        const muted = (text: string): string => theme.fg("muted", text);
        const elapsed = (job: ShellJob): string =>
            muted(`${Math.floor(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000)}s`);
        // One job goes by its name and clock; several only fit as a count.
        const only = running.length === 1 ? running[0]! : undefined;
        const summary = (): RankedPart[] => [
            ...(only
                ? [
                      {
                          text: truncateToWidth(
                              muted(only.label ?? collapseShellCommand(only.command)),
                              NAME_WIDTH,
                              muted("…"),
                          ),
                          rank: LATEST_RANK,
                      },
                      { text: elapsed(only), rank: RUNNING_RANK },
                  ]
                : running.length > 0
                  ? [{ text: muted(`${running.length} running`), rank: RUNNING_RANK }]
                  : []),
            ...settled,
        ];
        const settled: RankedPart[] = [
            completed.length > 0
                ? { text: muted(`${completed.length} completed`), rank: COMPLETED_RANK }
                : undefined,
            failed.length > 0
                ? { text: muted(`${failed.length} failed/killed`), rank: FAILED_RANK }
                : undefined,
            this.runs && this.runs.listLong().length > 0
                ? { text: moveToBackgroundHint(theme, this.runs.moveKey), rank: MOVE_HINT_RANK }
                : undefined,
        ].filter((part) => part !== undefined);
        const latest = jobs[jobs.length - 1];
        // The one running job already stands in the line with its clock.
        const details = (): RankedPart[] =>
            latest && latest !== only
                ? [
                      {
                          text: muted(`latest: ${collapseShellCommand(latest.command)}`),
                          rank: LATEST_RANK,
                      },
                      { text: elapsed(latest), rank: ELAPSED_RANK },
                  ]
                : [];
        // `● Shell · 2 running · 1 completed` with every part that fits, down to the marker alone.
        const component = (parts: () => readonly RankedPart[]): Component => ({
            render: (width) => {
                const symbol = theme.fg(color, typeof marker === "string" ? marker : marker());
                return [
                    fitRanked(parts(), width, (texts) =>
                        [`${symbol} Shell`, ...texts].join(muted(" · ")),
                    ) ?? (visibleWidth(symbol) <= width ? symbol : ""),
                ];
            },
            invalidate() {},
        });
        // A long foreground command offers its move here, so the item stays while one runs.
        const movable = this.runs !== undefined && this.runs.listLong().length > 0;
        return {
            base: component(() => []),
            detail: component(summary),
            full: component(() => [...summary(), ...details()]),
            state: running.length > 0 ? "running" : jobs.length > 0 || movable ? undefined : "idle",
        };
    }

    async open(ctx: ExtensionContext): Promise<void> {
        const generation = this.generation;
        // A failure arriving after the panel opened has not necessarily been seen. Only
        // the opening snapshot is acknowledged, and only after a successful interaction.
        const seen = this.manager
            .getAllJobsList()
            .filter((job) => job.status === "failed" || job.status === "killed")
            .map((job) => job.id);
        await openShellInspector(ctx, this.manager, this.runs);
        if (generation !== this.generation) return;
        for (const id of seen) this.alerts.acknowledge(id);
        this.render();
    }
}
