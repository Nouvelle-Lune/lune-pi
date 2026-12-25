import type { ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import {
    createDockContribution,
    DOCK_TICK_MS,
    dockMoon,
    type DockHandle,
    type IndependentDock,
    type LuneDockSnapshot,
} from "@lune_99/pi-lune-extensions-core/dock";

import { displayedStatus } from "../notify/notification-box.ts";
import { fitRanked, type RankedPart } from "../render/text.ts";
import type { RunManager } from "../run/run-manager.ts";
import type { Run } from "../run/run.ts";
import { DockAlerts } from "./dock-alert.ts";

export const SUBAGENT_CONTRIBUTION_ID = "subagents";

const WIDGET_ID = "pi-subagent";

type DockStatus =
    | "running"
    | "needs input"
    | "blocked"
    | "failed"
    | "interrupted"
    | "done"
    | "idle";

/**
 * The statuses in display order, with their ranks: a narrow cell drops the lowest ranks first, so
 * the counts that need the user stay longest.
 */
const STATUS_RANKS: ReadonlyArray<readonly [DockStatus, number]> = [
    ["running", 7],
    ["needs input", 8],
    ["blocked", 9],
    ["failed", 10],
    ["interrupted", 5],
    ["done", 3],
    ["idle", 2],
];
const ELSEWHERE_RANK = 6;
const LATEST_RANK = 1;
const HINT_RANK = 0;
/** The longest name of the one running run, so a long title leaves room for the other items. */
const NAME_WIDTH = 28;

/**
 * The Dock item of the unarchived runs on the current branch, and of unarchived runs on other
 * branches that still work or whose ended turn waits for that branch. Its lines count the runs by
 * status and never cut a part: a narrow cell leaves out whole parts, then the title. A failed or
 * blocked turn turns the marker red for a short time, or until the user sees the run in the
 * inspector or archives it; a later failure turns it red again. With only archived runs, the item
 * looks as it does without runs.
 */
export class SubagentDockContribution {
    private ctx: ExtensionContext | undefined;
    private manager: RunManager | undefined;
    private readonly alerts = new DockAlerts(() => this.refresh());
    private readonly standalone: StandaloneDock;
    private readonly dock: DockHandle;

    constructor(open: (ctx: ExtensionContext) => Promise<void>) {
        this.standalone = new StandaloneDock((theme) => this.row(theme));
        this.dock = createDockContribution({
            id: SUBAGENT_CONTRIBUTION_ID,
            getSnapshot: (ctx) => this.snapshot(ctx.ui.theme),
            activate: (ctx) => open(ctx),
            standalone: this.standalone,
        });
    }

    attach(ctx: ExtensionContext, manager: RunManager): void {
        this.detach({ retired: true });
        this.ctx = ctx;
        this.manager = manager;
        this.dock.attach(ctx);
    }

    detach(options?: { retired?: boolean }): void {
        this.ctx = undefined;
        this.manager = undefined;
        this.alerts.clear();
        this.dock.detach(options);
    }

    refresh(): void {
        if (this.ctx) {
            this.dock.refresh();
        }
    }

    /** The user saw the run's outcome in the inspector. */
    acknowledge(run: Run): void {
        if (this.alerts.acknowledge(alertKey(run))) {
            this.refresh();
        }
    }

    /**
     * This branch's runs, and the runs of other branches that still work, such as runs kept running
     * on a tree navigation, or whose ended turn waits for their branch. Archived runs are left out.
     * Their alerts end too, so a restored run does not raise one that was dismissed.
     */
    private runs(): { here: Run[]; elsewhere: Run[] } {
        const manager = this.manager;

        if (!manager) {
            return { here: [], elsewhere: [] };
        }

        const { here, elsewhere, archive } = manager.runsByBranch();

        for (const run of here) {
            if (archive.has(run.id) && run.needsAttention) {
                this.alerts.acknowledge(alertKey(run));
            }
        }

        return {
            here: here.filter((run) => !archive.has(run.id)),
            elsewhere: elsewhere.filter(
                (run) =>
                    !archive.has(run.id) && (run.state === "running" || manager.reportPending(run)),
            ),
        };
    }

    private alarming(run: Run): boolean {
        return run.needsAttention && this.alerts.shows(alertKey(run), turnEndedAt(run));
    }

    /** Base names the item; detail adds the counts; full adds the run that changed last. */
    private snapshot(theme: Theme): LuneDockSnapshot {
        const { here, elsewhere } = this.runs();
        const runs = [...here, ...elsewhere];
        const summary = () => this.summary(runs, elsewhere.length, theme);

        return {
            base: this.line(runs, theme, () => []),
            detail: this.line(runs, theme, summary),
            full: this.line(runs, theme, () => [...summary(), ...this.latest(runs, theme)]),
            state: runs.some((run) => run.state === "running")
                ? "running"
                : runs.length > 0
                  ? undefined
                  : "idle",
        };
    }

    /** The standalone row: the full line and how to open the inspector; undefined hides it. */
    private row(theme: Theme): StandaloneRow | undefined {
        const { here, elsewhere } = this.runs();
        const runs = [...here, ...elsewhere];

        if (runs.length === 0) {
            return undefined;
        }

        return {
            line: this.line(runs, theme, () => [
                ...this.summary(runs, elsewhere.length, theme),
                ...this.latest(runs, theme),
                { text: theme.fg("dim", "/agents to open"), rank: HINT_RANK },
            ]),
            running: runs.some((run) => run.state === "running"),
        };
    }

    /** `◐ Agents · 2 running · 1 done` with every part that fits, down to the marker alone. */
    private line(
        runs: readonly Run[],
        theme: Theme,
        parts: () => readonly RankedPart[],
    ): Component {
        const separator = theme.fg("muted", " · ");

        return {
            // The moon and the clock of a running run move on between snapshots.
            render: (width) => {
                const [color, symbol] = this.marker(runs);
                const marker = theme.fg(color, symbol);

                return [
                    fitRanked(parts(), width, (texts) =>
                        [`${marker} Agents`, ...texts].join(separator),
                    ) ?? marker,
                ];
            },
            invalidate() {},
        };
    }

    /** `2 running · 1 needs input · 1 on another branch`, and nothing without runs. */
    private summary(runs: readonly Run[], elsewhere: number, theme: Theme): RankedPart[] {
        if (runs.length === 0) {
            return [];
        }

        const muted = (text: string): string => theme.fg("muted", text);

        const counts = new Map<DockStatus, number>();

        for (const run of runs) {
            const status = dockStatus(run);

            counts.set(status, (counts.get(status) ?? 0) + 1);
        }

        const only = onlyRunning(runs);

        const parts = STATUS_RANKS.filter(([status]) => counts.has(status)).flatMap(
            ([status, rank]) =>
                status === "running" && only
                    ? [
                          {
                              text: truncateToWidth(muted(only.run.title), NAME_WIDTH, muted("…")),
                              rank: LATEST_RANK,
                          },
                          {
                              text: muted(`${Math.floor((Date.now() - only.since) / 1000)}s`),
                              rank,
                          },
                      ]
                    : [{ text: muted(`${counts.get(status)} ${status}`), rank }],
        );

        if (elsewhere > 0) {
            parts.push({
                text: muted(
                    `${elsewhere} on ${elsewhere === 1 ? "another branch" : "other branches"}`,
                ),
                rank: ELSEWHERE_RANK,
            });
        }

        return parts;
    }

    /** `latest: reviewer done`: the run whose turn started or ended last, unless the line names it. */
    private latest(runs: readonly Run[], theme: Theme): RankedPart[] {
        let latest: Run | undefined;
        let latestAt = -Infinity;

        for (const run of runs) {
            const at = lastActivity(run);

            if (at >= latestAt) {
                latest = run;
                latestAt = at;
            }
        }

        return latest && latest !== onlyRunning(runs)?.run
            ? [
                  {
                      text: theme.fg("muted", `latest: ${latest.title} ${dockStatus(latest)}`),
                      rank: LATEST_RANK,
                  },
              ]
            : [];
    }

    private marker(runs: readonly Run[]): [ThemeColor, string] {
        if (runs.some((run) => this.alarming(run))) {
            return ["error", "✕"];
        }

        if (runs.some((run) => run.needsInput)) {
            return ["accent", "?"];
        }

        if (runs.some((run) => run.state === "running")) {
            return ["warning", dockMoon()];
        }

        // Settled with failures: green would claim success, and red stays for new failures.
        if (runs.some((run) => run.needsAttention)) {
            return ["muted", "●"];
        }

        if (runs.length > 0) {
            return ["success", "●"];
        }

        return ["dim", "○"];
    }
}

/** One run at work goes by its name and clock; several, or one without a start time, as a count. */
function onlyRunning(runs: readonly Run[]): { run: Run; since: number } | undefined {
    const running = runs.filter((run) => run.state === "running");
    const since = Date.parse(running[0]?.turnStartedAt ?? "");

    return running.length === 1 && !Number.isNaN(since) ? { run: running[0]!, since } : undefined;
}

/** One status per run: the session's state, and the last report once the session is idle. */
function dockStatus(run: Run): DockStatus {
    if (run.state !== "idle") {
        return run.state;
    }

    switch (
        run.lastTurn &&
        displayedStatus(run.state, run.lastTurn.report?.status, run.lastTurn.cutShort)
    ) {
        case "needs_input":
            return "needs input";
        case "blocked":
            return "blocked";
        case "done":
            return "done";
        default:
            return "idle";
    }
}

/** Each ended turn can raise its own alert, so seeing one failure does not hide a later one. */
function alertKey(run: Run): string {
    return `${run.id}#${run.turns}`;
}

/** A run that failed to load has no turn time; its alert starts when the Dock first shows it. */
function turnEndedAt(run: Run): number | undefined {
    const time = Date.parse(run.lastTurn?.endedAt ?? "");

    return Number.isNaN(time) ? undefined : time;
}

function lastActivity(run: Run): number {
    const time = Date.parse(
        run.turnStartedAt ?? run.lastTurn?.endedAt ?? run.snapshot?.createdAt ?? "",
    );

    return Number.isNaN(time) ? -Infinity : time;
}

interface StandaloneRow {
    line: Component;
    /** Its moon and clock move on without an event. */
    running: boolean;
}

/** The row below the editor while no shared Dock is attached. */
class StandaloneDock implements IndependentDock {
    private ctx: ExtensionContext | undefined;
    private readonly row: (theme: Theme) => StandaloneRow | undefined;

    constructor(row: (theme: Theme) => StandaloneRow | undefined) {
        this.row = row;
    }

    setCtx(ctx: ExtensionContext | undefined): void {
        this.ctx = ctx;
    }

    render(): void {
        if (!this.ctx?.hasUI) {
            return;
        }

        const row = this.row(this.ctx.ui.theme);

        // Pi pads string rows by one column on each side; this row keeps the same margins.
        this.ctx.ui.setWidget(
            WIDGET_ID,
            row === undefined
                ? undefined
                : (tui) => {
                      const ticker = row.running
                          ? setInterval(() => tui.requestRender(), DOCK_TICK_MS).unref()
                          : undefined;

                      return {
                          render: (width) =>
                              row.line.render(Math.max(0, width - 2)).map((line) => ` ${line}`),
                          invalidate() {},
                          // Pi calls it when the row is replaced or removed.
                          dispose: () => clearInterval(ticker),
                      };
                  },
            { placement: "belowEditor" },
        );
    }

    clear(): void {
        if (this.ctx?.hasUI) {
            this.ctx.ui.setWidget(WIDGET_ID, undefined);
        }
    }
}
