import type { ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
    Key,
    matchesKey,
    truncateToWidth,
    visibleWidth,
    type Component,
    type TuiMouseEvent,
    type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { DOCK_TICK_MS } from "@lune_99/pi-lune-extensions-core/dock";

import { editGoal } from "./commands.ts";
import type { Goal } from "./goal.ts";
import type { GoalHost } from "./host.ts";
import { inkText, paintSelected } from "./lune-theme.ts";
import { OPEN_MARK, signOf } from "./marks.ts";
import { cut, padTo, spread, wrapParts, wrapText } from "./rows.ts";
import { readHistory, type GoalHistory, type GoalRun } from "./runs.ts";
import { describePause, describeState, formatTokens, standingOf } from "./status.ts";
import { formatClock, formatDuration, formatRunTime, formatShortClock } from "./time.ts";
import type { Wakeup } from "./wakeup.ts";

const PANEL_WIDTH = 88;
const PANEL_MARGIN = 1;
/** The part of the terminal it may cover, and the rows it may take in a low one all the same. */
const MAX_HEIGHT = 0.75;
const LOW_HEIGHT = 20;

/** From this many columns between the borders, the runs and the selected one stand side by side. */
const SPLIT_WIDTH = 60;
const LIST_WIDTH = 28;
const MIN_BODY_HEIGHT = 6;
/** Frame edges, title, and the rules below the title, the goal and the body. */
const FRAME_ROWS = 6;
/** The column of how long a run took, up to `59m 59s`. */
const TOOK_WIDTH = 8;

const EVIDENCE_LEAD = "⎿  ";
const SEPARATOR = " · ";
const HINT_GAP = "  ";

/** A run that ended without a question, a failure or the goal met. */
const RUN_MARK = "●";

/** The wakeup to come, or a run. */
type Item = Wakeup | GoalRun;

const isRun = (item: Item): item is GoalRun => "number" in item;

interface Action {
    readonly key: "g" | "p" | "e" | "c" | "x";
    readonly label: string;
    run(): void;
}

interface Layout {
    readonly listTop: number;
    readonly listStart: number;
    readonly listRows: number;
    /** First column of the details beside the list, if they stand beside it. */
    readonly detailLeft: number | undefined;
    readonly items: readonly Item[];
}

/** The goal, its runs, and single keys for what the `/goal` commands do. */
export async function openGoalPanel(ctx: ExtensionContext, host: GoalHost): Promise<void> {
    const choice = await ctx.ui.custom<"edit" | undefined>(
        (tui, theme, _keybindings, done) =>
            new GoalPanel(ctx, host, {
                theme,
                close: done,
                requestRender: () => tui.requestRender(),
                terminalRows: () => tui.terminal.rows,
            }),
        {
            overlay: true,
            overlayOptions: {
                anchor: "center",
                width: PANEL_WIDTH,
                maxHeight: "100%",
                margin: PANEL_MARGIN,
            },
        },
    );
    if (choice === "edit" && host.goal) await editGoal(host, host.goal, "", ctx);
}

export interface GoalPanelView {
    theme: Theme;
    close(choice?: "edit"): void;
    requestRender(): void;
    terminalRows(): number;
}

export class GoalPanel implements Component {
    private readonly ctx: ExtensionContext;
    private readonly host: GoalHost;
    private readonly view: GoalPanelView;
    private readonly releases: (() => void)[];

    /** ID of the wakeup or number of the run. Undefined follows what the goal is at now. */
    private selected: string | number | undefined;
    private scroll = 0;
    private maxScroll = 0;
    /** Only grows, so that the panel does not jump while the user goes through the runs. */
    private bodyHeight = MIN_BODY_HEIGHT;
    private layout: Layout | undefined;
    private read: { leaf: string | null; goal: Goal; history: GoalHistory } | undefined;

    constructor(ctx: ExtensionContext, host: GoalHost, view: GoalPanelView) {
        this.ctx = ctx;
        this.host = host;
        this.view = view;
        // The moon, the clocks and the calls of a run move on without an event.
        const ticking = setInterval(view.requestRender, DOCK_TICK_MS);
        this.releases = [host.watch(view.requestRender), () => clearInterval(ticking)];
    }

    /** Pi calls it when the overlay goes away. */
    dispose(): void {
        for (const release of this.releases.splice(0)) release();
    }

    invalidate(): void {}

    // ---- Input ----

    handleInput(data: string): void {
        if (matchesKey(data, Key.escape)) return this.view.close();
        if (matchesKey(data, Key.shift("up")) || matchesKey(data, Key.shift("k")))
            return this.scrollBy(-1);
        if (matchesKey(data, Key.shift("down")) || matchesKey(data, Key.shift("j")))
            return this.scrollBy(1);
        if (matchesKey(data, Key.up) || matchesKey(data, "k")) return this.move(-1);
        if (matchesKey(data, Key.down) || matchesKey(data, "j")) return this.move(1);

        const { goal } = this.host;
        if (!goal) return;
        this.actions(goal)
            .find(({ key }) => matchesKey(data, key))
            ?.run();
    }

    /** What the goal allows now. Each key does what its command does. */
    private actions(goal: Goal): Action[] {
        const { host, view } = this;
        const standing = standingOf(goal);
        const open = goal.state !== "finished";
        const actions: (Action & { when: boolean })[] = [
            {
                key: "g",
                label: "go on now",
                // A question needs an answer, which the user types after closing the panel.
                when: open && standing !== "working" && standing !== "blocked",
                run: () => host.resumeGoal(goal),
            },
            {
                key: "p",
                label: "pause",
                when: goal.state === "active",
                run: () => host.pauseByUser(),
            },
            { key: "e", label: "edit", when: open, run: () => view.close("edit") },
            {
                key: "c",
                label: "cancel wakeup",
                when: host.wakeup !== undefined,
                run: () => void host.cancelWakeup(),
            },
            {
                key: "x",
                label: "end",
                when: open,
                run: () => {
                    host.clearGoal(goal);
                    view.close();
                },
            },
        ];
        return actions.filter(({ when }) => when);
    }

    handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
        const { layout } = this;
        if (!layout) return undefined;
        const { detailLeft, items, listRows, listStart, listTop } = layout;
        const row = event.y - listTop;
        const inList = row >= 0 && row < listRows && event.x < (detailLeft ?? event.width);
        if (event.type === "wheel") {
            if (inList) this.move(event.wheelDelta ?? 0);
            else this.scrollBy(event.wheelDelta ?? 0);
            // Otherwise the wheel would move the transcript behind the panel.
            return { handled: true };
        }
        const item = inList ? items[listStart + row] : undefined;
        if (event.type !== "press" || event.button !== "left" || !item) return undefined;
        this.select(items, item);
        return { handled: true };
    }

    private move(delta: number): void {
        const items = this.items();
        const index = this.selectedIndex(items) + delta;
        const item = items[Math.max(0, Math.min(items.length - 1, index))];
        if (item) this.select(items, item);
    }

    private select(items: readonly Item[], item: Item): void {
        this.selected = item === items[this.currentIndex(items)] ? undefined : keyOf(item);
        this.scroll = 0;
        this.view.requestRender();
    }

    private scrollBy(delta: number): void {
        this.scroll = Math.max(0, Math.min(this.maxScroll, this.scroll + delta));
        this.view.requestRender();
    }

    // ---- What it shows ----

    private history(goal: Goal): GoalHistory {
        const { sessionManager } = this.ctx;
        const leaf = sessionManager.getLeafId();
        if (this.read?.leaf !== leaf || this.read.goal !== goal) {
            const history = readHistory(sessionManager.getBranch(), goal.id);
            this.read = { leaf, goal, history };
        }
        return this.read.history;
    }

    /** What comes next, then the runs from new to old. */
    private items(): Item[] {
        const { goal, wakeup } = this.host;
        if (!goal) return [];
        return [...(wakeup ? [wakeup] : []), ...this.history(goal).runs.toReversed()];
    }

    private selectedIndex(items: readonly Item[]): number {
        const index = items.findIndex((item) => keyOf(item) === this.selected);
        return index === -1 ? this.currentIndex(items) : index;
    }

    /** What comes next while the goal waits for it, otherwise the latest run. */
    private currentIndex(items: readonly Item[]): number {
        if (this.host.goal?.stop?.kind === "waiting") return 0;
        return Math.max(0, items.findIndex(isRun));
    }

    private isWorking(run: GoalRun, goal: Goal): boolean {
        const latest = this.history(goal).runs.at(-1);
        return run === latest && !run.end && this.host.isRunning;
    }

    // ---- Drawing ----

    render(width: number): string[] {
        const { goal } = this.host;
        const inner = width - 2;
        if (!goal || inner < 4) return [];
        const { theme } = this.view;
        const now = Date.now();
        const text = inner - 2;
        const split = inner >= SPLIT_WIDTH;
        const items = this.items();
        const index = this.selectedIndex(items);
        const item = items[index];

        const listWidth = split ? LIST_WIDTH : inner;
        const detailWidth = split ? inner - LIST_WIDTH - 1 : inner;
        const details = item ? this.details(item, goal, detailWidth - 2, now) : [];
        const meta = wrapParts(this.meta(goal, now), SEPARATOR, text).map((line) =>
            theme.fg("muted", line),
        );

        const terminalRows = this.view.terminalRows();
        const room =
            Math.max(
                Math.floor(terminalRows * MAX_HEIGHT),
                Math.min(LOW_HEIGHT, terminalRows - 2 * PANEL_MARGIN),
            ) -
            FRAME_ROWS -
            meta.length -
            (split ? 0 : 1);
        // A long goal leaves room for the runs; `/goal` shows all of it.
        const objective = cut(
            wrapText(goal.objective, text),
            Math.max(1, Math.floor(room / 2)),
        ).map((line) => inkText(theme, line));

        const footer = (overflows: boolean) =>
            wrapParts(this.hints(goal, items.length > 1, overflows), HINT_GAP, text);
        const wanted = split
            ? Math.max(items.length, details.length)
            : items.length + details.length;
        const limit = Math.max(2, room - objective.length - footer(true).length);
        this.bodyHeight = Math.min(limit, Math.max(this.bodyHeight, wanted));
        const listRows = split
            ? this.bodyHeight
            : Math.min(items.length, Math.max(1, Math.floor(this.bodyHeight / 2)));
        const detailRows = split ? this.bodyHeight : Math.max(1, this.bodyHeight - listRows);
        this.maxScroll = Math.max(0, details.length - detailRows);
        this.scroll = Math.min(this.scroll, this.maxScroll);

        const listStart = Math.max(
            0,
            Math.min(index - Math.floor(listRows / 2), items.length - listRows),
        );
        const list = items
            .slice(listStart, listStart + listRows)
            .map((entry) => this.listRow(entry, entry === item, goal, listWidth, now));
        const shown = details.slice(this.scroll, this.scroll + detailRows);

        const edge = (line: string) => theme.fg("border", line);
        const thin = (line: string) => theme.fg("borderMuted", line);
        const row = (line: string) => `${edge("│")} ${padTo(line, text)} ${edge("│")}`;
        const rule = (cross = "") => {
            const line = cross
                ? "─".repeat(listWidth) + cross + "─".repeat(detailWidth)
                : "─".repeat(inner);
            return edge("├") + thin(line) + edge("┤");
        };
        const head = [
            edge(`╭${"─".repeat(inner)}╮`),
            row(this.title(goal, text, now)),
            rule(),
            ...objective.map(row),
            ...meta.map(row),
            rule(split ? "┬" : ""),
        ];
        this.layout = {
            listTop: head.length,
            listStart,
            listRows: list.length,
            detailLeft: split ? listWidth + 2 : undefined,
            items,
        };

        const detailCell = (line = "") => ` ${padTo(line, detailWidth - 2)} `;
        const body = split
            ? Array.from(
                  { length: this.bodyHeight },
                  (_, at) =>
                      edge("│") +
                      padTo(list[at] ?? "", listWidth) +
                      thin("│") +
                      detailCell(shown[at]) +
                      edge("│"),
              )
            : [
                  ...list.map((line) => edge("│") + line + edge("│")),
                  rule(),
                  ...Array.from(
                      { length: detailRows },
                      (_, at) => edge("│") + detailCell(shown[at]) + edge("│"),
                  ),
              ];
        return [
            ...head,
            ...body,
            rule(split ? "┴" : ""),
            ...footer(this.maxScroll > 0).map(row),
            edge(`╰${"─".repeat(inner)}╯`),
        ];
    }

    /** `Goal` and how it stands, such as `✧ waiting until 14:32 · 21m left`. */
    private title(goal: Goal, width: number, now: number): string {
        const { theme } = this.view;
        const { wakeup } = this.host;
        const standing = standingOf(goal);
        const { mark, tone } = signOf(standing);
        const name = theme.bold(theme.fg("accent", "Goal"));
        const parts = [describeState(goal)];
        if (standing === "working") parts.push(formatDuration(now - goal.setAt));
        if (standing === "waiting" && wakeup) {
            parts[0] = `waiting until ${formatClock(wakeup.dueAt, now)}`;
            if (wakeup.dueAt > now) parts.push(`${formatDuration(wakeup.dueAt - now)} left`);
        }
        const { finishedAt } = this.history(goal);
        if (standing === "met" && finishedAt !== undefined) {
            parts[0] = `met at ${formatClock(finishedAt, now)}`;
            parts.push(formatDuration(finishedAt - goal.setAt));
        }
        const room = width - visibleWidth(name) - 1;
        const full = `${mark} ${parts.join(SEPARATOR)}`;
        const state = visibleWidth(full) <= room ? full : `${mark} ${parts[0]}`;
        return spread(name, theme.fg(tone, truncateToWidth(state, room, "…")), width);
    }

    /** `set 14:02 · revision 1 · 1 of 50 automatic runs · 412k tokens` */
    private meta(goal: Goal, now: number): string[] {
        const { automaticRunLimit, counts } = this.host;
        const { runs } = this.history(goal);
        const tokens = runs.reduce((total, run) => total + run.tokens, 0);
        return [
            `set ${formatClock(goal.setAt, now)}`,
            `revision ${goal.revision}`,
            // The count starts over when the user acts, so it says nothing about a finished goal.
            goal.state === "finished"
                ? count(runs.length, "run")
                : `${counts.automaticRuns} of ${automaticRunLimit} automatic runs`,
            `${formatTokens(tokens)} tokens`,
        ];
    }

    /** ` › ● run 2    14:06    52s ` */
    private listRow(item: Item, selected: boolean, goal: Goal, width: number, now: number) {
        const { theme } = this.view;
        const { mark, tone } = this.itemSign(item, goal, selected);
        const label = isRun(item) ? `run ${item.number}` : nextName(goal);
        const at = isRun(item) ? item.startedAt : item.dueAt;
        const until = isRun(item) && this.isWorking(item, goal) ? now : undefined;
        const took = isRun(item) ? formatRunTime((until ?? item.endedAt) - item.startedAt) : "";
        const left =
            ` ${selected ? theme.fg("accent", "›") : " "} ${theme.fg(tone, mark)} ` +
            (selected ? theme.bold(inkText(theme, label)) : theme.fg("text", label));
        const clock = theme.fg("muted", formatShortClock(at, now));
        const full = spread(left, `${clock}${theme.fg("dim", took.padStart(TOOK_WIDTH))} `, width);
        const row = visibleWidth(full) <= width ? full : padTo(`${left} ${clock}`, width);
        return selected ? paintSelected(theme, row) : row;
    }

    private itemSign(
        item: Item,
        goal: Goal,
        selected: boolean,
    ): { mark: string; tone: ThemeColor } {
        if (!isRun(item)) return { mark: OPEN_MARK, tone: selected ? "accent" : "muted" };
        if (this.isWorking(item, goal)) return signOf("working");
        const standing = item.end && standingOf(item.end);
        if (standing !== "blocked" && standing !== "failed" && standing !== "met")
            return { mark: RUN_MARK, tone: "muted" };
        const { mark, tone } = signOf(standing);
        // A question that was answered since no longer asks for anything.
        const answered = standing === "blocked" && item !== this.history(goal).runs.at(-1);
        return { mark, tone: answered ? "muted" : tone };
    }

    private details(item: Item, goal: Goal, width: number, now: number): string[] {
        const { theme } = this.view;
        const wrap = (text: string, tone: ThemeColor) =>
            wrapText(text, width).map((line) => theme.fg(tone, line));
        const title = (text: string) =>
            wrapText(text, width).map((line) => theme.bold(inkText(theme, line)));

        if (!isRun(item)) {
            const by = this.history(goal).runs.find((run) => run.wakeupsSet.includes(item.id));
            const setAt = formatClock(item.setAt, now);
            const name = nextName(goal);
            return [
                ...title(
                    `${name[0]!.toUpperCase()}${name.slice(1)} at ${formatClock(item.dueAt, now)}`,
                ),
                ...wrap(item.message, "text"),
                "",
                ...wrap(`Set ${by ? `by run ${by.number} ` : ""}at ${setAt}.`, "muted"),
            ];
        }

        const { heading, body, evidence } = this.outcome(item, goal, now);
        const hang = " ".repeat(EVIDENCE_LEAD.length);
        const proofs = (evidence ?? []).flatMap((proof, at) =>
            wrapText(proof, width - EVIDENCE_LEAD.length).map(
                (line, row) =>
                    (at === 0 && row === 0 ? theme.fg("dim", EVIDENCE_LEAD) : hang) +
                    theme.fg("text", line),
            ),
        );
        const facts = [
            ...(item.start ? [item.start] : []),
            count(item.calls, "call"),
            `${formatTokens(item.tokens)} tokens`,
        ];
        return [
            ...title(`Run ${item.number} ${heading}`),
            ...(body ? wrap(body, "text") : []),
            ...proofs,
            "",
            ...wrapParts(facts, SEPARATOR, width).map((line) => theme.fg("muted", line)),
        ];
    }

    private outcome(
        run: GoalRun,
        goal: Goal,
        now: number,
    ): { heading: string; body?: string | undefined; evidence?: readonly string[] | undefined } {
        const { end, wakeup, words } = run;
        if (!end)
            return { heading: this.isWorking(run, goal) ? "is working" : "ended", body: words };
        const { evidence, pause, stop } = end;
        if (evidence) return { heading: "met the goal", evidence };
        if (pause) {
            const heading =
                pause.cause === "failed" ? "failed" : `was paused${describePause(pause)}`;
            return { heading, body: pause.detail };
        }
        switch (stop?.kind) {
            case "waiting":
                return {
                    heading: `stopped to wait${wakeup ? ` until ${formatClock(wakeup.dueAt, now)}` : ""}`,
                    body: wakeup?.message,
                };
            case "blocked":
                return { heading: "stopped to ask you", body: stop.need };
            case "stalled":
                return { heading: "stalled", body: stop.reason };
            case undefined:
                return { heading: "ended", body: words };
        }
    }

    private hints(goal: Goal, several: boolean, overflows: boolean): string[] {
        const { theme } = this.view;
        const hint = (key: string, action: string) =>
            `${theme.fg("text", key)} ${theme.fg("muted", action)}`;
        return [
            ...(several ? [hint("↑↓/jk", "run")] : []),
            ...(overflows ? [hint("⇧↑↓/jk", "scroll")] : []),
            ...this.actions(goal).map(({ key, label }) => hint(key, label)),
            hint("Esc", standingOf(goal) === "blocked" ? "close and answer" : "close"),
        ];
    }
}

function keyOf(item: Item): string | number {
    return isRun(item) ? item.number : item.id;
}

/** A wakeup from outside a goal that is paused or over does not start one of its runs. */
function nextName(goal: Goal): string {
    return goal.state === "active" ? "next run" : "wakeup";
}

function count(amount: number, one: string): string {
    return `${amount} ${one}${amount === 1 ? "" : "s"}`;
}
