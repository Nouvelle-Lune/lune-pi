import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
    createDockContribution,
    type DockHandle,
    type LuneDockSnapshot,
} from "@lune_99/pi-lune-extensions-core/dock";
import { registerComposerLabel } from "@lune_99/pi-lune-extensions-core/theme";

import { GoalLabel } from "./box-label.ts";
import { NO_GOAL } from "./commands.ts";
import type { Goal } from "./goal.ts";
import { openGoalPanel } from "./goal-panel.ts";
import type { GoalHost } from "./host.ts";
import { OPEN_MARK, signOf } from "./marks.ts";
import { fitRanked, type RankedPart } from "./ranked-line.ts";
import { describeWakeup, standingOf, type Standing } from "./status.ts";
import { formatClock, formatDuration } from "./time.ts";

const CONTRIBUTION_ID = "goal";

/** A narrow cell drops the lowest rank first, so how the goal stands stays longest. */
const STATE_RANK = 3;
const WAKEUP_RANK = 2;
const RUNS_RANK = 1;

/**
 * Shows the goal outside the transcript: as a Dock item that opens the panel, or as a label on the
 * input box while there is no Dock.
 */
export class GoalDockItem {
    private readonly host: GoalHost;
    private readonly dock: DockHandle;
    private readonly releases: (() => void)[];

    constructor(host: GoalHost) {
        this.host = host;
        const label = new GoalLabel(host);
        this.dock = createDockContribution({
            id: CONTRIBUTION_ID,
            getSnapshot: (ctx) => this.snapshot(ctx.ui.theme),
            activate: (ctx) => this.open(ctx),
            standalone: label,
        });
        this.releases = [
            registerComposerLabel(CONTRIBUTION_ID, label.onComposer),
            host.watch(() => this.dock.refresh()),
        ];
    }

    attach(ctx: ExtensionContext): void {
        this.dock.attach(ctx);
    }

    dispose(): void {
        for (const release of this.releases) release();
        this.dock.detach({ retired: true });
    }

    private snapshot(theme: Theme): LuneDockSnapshot {
        const { goal, wakeup } = this.host;
        const standing = goal && standingOf(goal);
        const over = standing === undefined || standing === "met" || standing === "ended";
        const line = (parts: () => RankedPart[]) => this.line(theme, parts);
        return {
            base: line(() => []),
            detail: line(() => this.summary(theme)),
            full: line(() => [...this.summary(theme), ...this.runs(theme)]),
            ...(standing === "working" && { state: "running" }),
            // Nothing to tell, but the panel still opens from here, with the evidence of a met goal.
            ...(over && !wakeup && { state: "idle" }),
        };
    }

    /** `✧ Goal · until 14:32` with every part that fits, down to the mark alone. */
    private line(theme: Theme, parts: () => RankedPart[]): Component {
        return {
            // The moon and the clock move on between snapshots.
            render: (width) => {
                const goal = this.shownGoal();
                const { mark, tone } = goal
                    ? signOf(standingOf(goal))
                    : this.host.wakeup
                      ? ({ mark: OPEN_MARK, tone: "muted" } as const)
                      : signOf("ended");
                const sign = theme.fg(tone, mark);
                const name = goal || !this.host.wakeup ? "Goal" : "Wakeup";
                const separator = theme.fg("muted", " · ");
                return [
                    fitRanked(parts(), width, (texts) =>
                        [`${sign} ${name}`, ...texts].join(separator),
                    ) ?? (width > 0 ? sign : ""),
                ];
            },
            invalidate() {},
        };
    }

    /** A finished goal gives way to a wakeup, which still has something to come. */
    private shownGoal(): Goal | undefined {
        const { goal, wakeup } = this.host;
        if (goal?.state !== "finished") return goal;
        return goal.evidence && !wakeup ? goal : undefined;
    }

    private summary(theme: Theme): RankedPart[] {
        const { wakeup } = this.host;
        const goal = this.shownGoal();
        const now = Date.now();
        const at = wakeup && formatClock(wakeup.dueAt, now);
        if (!goal) return at ? [{ text: theme.fg("muted", at), rank: STATE_RANK }] : [];

        const standing = standingOf(goal);
        const text = this.state(goal, standing, now);
        const { tone } = signOf(standing);
        const plain = standing === "working" || standing === "met";
        return [
            { text: theme.fg(plain ? "muted" : tone, text), rank: STATE_RANK },
            ...(at && standing !== "waiting"
                ? [{ text: theme.fg("muted", `wakeup ${at}`), rank: WAKEUP_RANK }]
                : []),
        ];
    }

    private state(goal: Goal, standing: Standing, now: number): string {
        const { wakeup } = this.host;
        switch (standing) {
            case "working":
                return formatDuration(now - goal.setAt);
            case "waiting":
                return wakeup ? `until ${formatClock(wakeup.dueAt, now)}` : "waiting";
            case "blocked":
                return "needs you";
            case "failed":
                return goal.pause?.cause === "failed" ? "run failed" : "could not continue";
            default:
                return standing;
        }
    }

    private runs(theme: Theme): RankedPart[] {
        const { counts, automaticRunLimit, goal } = this.host;
        if (counts.automaticRuns === 0 || !goal || goal.state === "finished") return [];
        const text = `run ${counts.automaticRuns} of ${automaticRunLimit}`;
        return [{ text: theme.fg("muted", text), rank: RUNS_RANK }];
    }

    private async open(ctx: ExtensionContext): Promise<void> {
        const { goal, wakeup } = this.host;
        if (goal && standingOf(goal) !== "ended") await openGoalPanel(ctx, this.host);
        else if (wakeup) this.host.tell(describeWakeup(wakeup, Date.now()), "info");
        else this.host.tell(NO_GOAL, "info");
    }
}
