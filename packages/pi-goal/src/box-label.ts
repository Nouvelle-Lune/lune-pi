import type { ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import type { IndependentDock } from "@lune_99/pi-lune-extensions-core/dock";
import { composerFrame, type ComposerLabel } from "@lune_99/pi-lune-extensions-core/theme";

import type { GoalHost } from "./host.ts";
import { FAILED_MARK, NEED_MARK, OPEN_MARK } from "./marks.ts";
import { fitRanked, type RankedPart } from "./ranked-line.ts";
import { describeState, standingOf, statusLine, type Standing } from "./status.ts";
import { formatClock } from "./time.ts";

const STATUS_KEY = "pi-goal";

const STATE_RANK = 2;
const WAKEUP_RANK = 1;

/** The label is grey until something needs the user. */
const TONES: Partial<Record<Standing, ThemeColor>> = {
    blocked: "warning",
    paused: "warning",
    stalled: "warning",
    failed: "error",
};
const LIT_MARKS: Partial<Record<Standing, string>> = { blocked: NEED_MARK, failed: FAILED_MARK };

/**
 * The goal while no Dock shows it: a still label on the input box, or Pi's own status row when
 * Lune Core Theme does not draw that box.
 */
export class GoalLabel implements IndependentDock {
    private readonly host: GoalHost;
    private ctx: ExtensionContext | undefined;
    private shown = false;
    private status: string | undefined;

    readonly onComposer: ComposerLabel = {
        render: (width, theme) => (this.shown ? this.line(width, theme) : undefined),
        onFrameChange: () => {
            if (this.shown) this.render();
        },
    };

    constructor(host: GoalHost) {
        this.host = host;
    }

    setCtx(ctx: ExtensionContext | undefined): void {
        this.ctx = ctx;
        this.status = undefined;
        this.shown = false;
    }

    render(): void {
        this.shown = true;
        const { goal, wakeup } = this.host;
        const labelled = composerFrame()?.drawsLabels === true;
        const status = labelled ? undefined : statusLine(goal, wakeup, Date.now());
        // Pi redraws on every status change, also an empty one, and the label needs that.
        if (labelled || status !== this.status) this.setStatus(status);
    }

    clear(): void {
        this.shown = false;
        this.setStatus(undefined);
    }

    private setStatus(status: string | undefined): void {
        this.status = status;
        this.ctx?.ui.setStatus(STATUS_KEY, status);
    }

    /** `GOAL ✧ waiting until 14:32`, or `GOAL ✧` while the agent just works. */
    private line(width: number, theme: Theme): string | undefined {
        const { goal, wakeup } = this.host;
        const at = wakeup && formatClock(wakeup.dueAt, Date.now());
        const name = (text: string, mark: string) => `${theme.fg("muted", text)} ${mark}`;
        const open = theme.fg("muted", OPEN_MARK);
        if (!goal || goal.state === "finished") {
            if (!at) return undefined;
            const part = { text: theme.fg("text", at), rank: WAKEUP_RANK };
            return fitRanked([part], width, (texts) => [name("WAKEUP", open), ...texts].join(" "));
        }

        const standing = standingOf(goal);
        const tone = TONES[standing] ?? "text";
        const lit = LIT_MARKS[standing];
        const parts: RankedPart[] = [];
        if (standing === "waiting" && at) {
            parts.push({ text: theme.fg("text", `waiting until ${at}`), rank: STATE_RANK });
        } else {
            if (standing !== "working")
                parts.push({ text: theme.fg(tone, describeState(goal)), rank: STATE_RANK });
            if (at) parts.push({ text: theme.fg("text", `wakeup ${at}`), rank: WAKEUP_RANK });
        }
        const head = name("GOAL", lit ? theme.fg(tone, lit) : open);
        return fitRanked(parts, width, (texts) =>
            texts.length > 0 ? `${head} ${texts.join(theme.fg("muted", " · "))}` : head,
        );
    }
}
