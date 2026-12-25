import type { ExtensionContext, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import {
    Input,
    Key,
    matchesKey,
    truncateToWidth,
    visibleWidth,
    wrapTextWithAnsi,
    type Component,
    type TuiMouseEvent,
    type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { luneThemeTokens, type LuneThemeTokens } from "@lune_99/pi-lune-extensions-core/theme";

import { displayedStatus, reportColor, stateColor } from "../notify/notification-box.ts";
import { clipToWidth, displayLine, fitRanked, type RankedPart } from "../render/text.ts";
import type { RunManager } from "../run/run-manager.ts";
import type { Run, WorktreeRelease } from "../run/run.ts";
import { formatPercent } from "../tools/format.ts";
import { detailRows } from "./details.ts";
import {
    assembleFrame,
    BODY_TOP,
    cell,
    listWindowStart,
    paintScrollbar,
    paintSelectedRow,
    paneGeometry,
    type PaneGeometry,
} from "./layout.ts";
import { TranscriptRenderer } from "./transcript.ts";
import { Viewport } from "./viewport.ts";

const REFRESH_INTERVAL_MS = 1000;
const NOTICE_MS = 2500;
const ERROR_NOTICE_MS = 6000;

/** The selection key of the fold row; no run ID looks like it. */
const FOLD_ID = "archived";

export interface InspectorOptions {
    ctx: ExtensionContext;
    manager: RunManager;
    /** The user saw the run's outcome; the Dock stops marking it. */
    onSeen: (run: Run) => void;
}

export async function openSubagentInspector(options: InspectorOptions): Promise<void> {
    await options.ctx.ui.custom<void>(
        (tui, _theme, _keybindings, done) =>
            new SubagentInspector(
                options,
                () => tui.requestRender(),
                () => done(),
                () => tui.terminal.rows,
            ),
        {
            overlay: true,
            overlayOptions: {
                anchor: "center",
                width: "90%",
                minWidth: 72,
                maxHeight: "85%",
                margin: 1,
            },
        },
    );
}

interface FrameLayout {
    geometry: PaneGeometry;
    listStart: number;
    /** Row keys as the list showed them, so a click selects the row the user saw. */
    order: readonly string[];
}

/**
 * The `/agents` panel: runs on the left, the selected run's live transcript on the right.
 *
 * Runs of the current branch come first; runs of other branches follow, dimmed, so their reports
 * can be copied over. Running runs lead each group. Archived runs sit behind a fold row that the
 * user opens and closes; the manager remembers its state. Every write goes through the manager,
 * which enforces read-only runs.
 */
export class SubagentInspector implements Component {
    private readonly ctx: ExtensionContext;
    private readonly manager: RunManager;
    private readonly onSeen: (run: Run) => void;
    private readonly requestRender: () => void;
    private readonly close: () => void;
    private readonly terminalRows: () => number;
    private readonly theme: Theme;
    private readonly transcripts: TranscriptRenderer;
    private readonly viewport = new Viewport();

    private selectedId: string | undefined;
    private details = false;
    private chat: Input | undefined;
    private notice: { text: string; color: ThemeColor } | undefined;
    private noticeTimer: ReturnType<typeof setTimeout> | undefined;
    private refreshTimer: ReturnType<typeof setInterval> | undefined;
    private unsubscribe: (() => void) | undefined;
    private layout: FrameLayout | undefined;
    private disposed = false;

    constructor(
        options: InspectorOptions,
        requestRender: () => void,
        close: () => void,
        terminalRows: () => number,
    ) {
        this.ctx = options.ctx;
        this.manager = options.manager;
        this.onSeen = options.onSeen;
        this.requestRender = requestRender;
        this.close = close;
        this.terminalRows = terminalRows;
        this.theme = options.ctx.ui.theme;
        this.transcripts = new TranscriptRenderer(this.theme);
        // A remembered run that is not listed falls back to the first row: it left the branch, or
        // it is archived and the fold is closed.
        const rows = this.rows();
        const remembered = this.manager.inspectorRunId;

        this.selectedId = rows.some((row) => rowId(row) === remembered)
            ? remembered
            : rows[0] && rowId(rows[0]);
        // The list shows states only, so another run's streamed tokens change nothing on screen.
        this.unsubscribe = this.manager.subscribe((change, run) => {
            if (change === "state" || run?.id === this.selectedId) {
                this.requestRender();
            }
        });
    }

    handleInput(data: string): void {
        if (this.chat) {
            if (matchesKey(data, Key.escape)) {
                this.chat = undefined;
                this.requestRender();
                return;
            }

            this.chat.handleInput(data);
            this.requestRender();
            return;
        }

        if (matchesKey(data, Key.escape)) {
            this.dispose();
            this.close();
            return;
        }

        const rows = this.rows();
        const row = rows[this.settle(rows)];
        const entry = row?.kind === "run" ? row : undefined;

        if (matchesKey(data, Key.shift("up")) || data === "K") {
            this.scroll(-1);
        } else if (matchesKey(data, Key.shift("down")) || data === "J") {
            this.scroll(1);
        } else if (matchesKey(data, Key.up) || data === "k") {
            this.moveSelection(-1);
        } else if (matchesKey(data, Key.down) || data === "j") {
            this.moveSelection(1);
        } else if (matchesKey(data, Key.home)) {
            this.viewport.jumpToOldest();
            this.requestRender();
        } else if (matchesKey(data, Key.end)) {
            this.viewport.follow();
            this.requestRender();
        } else if (matchesKey(data, Key.enter) && row?.kind === "fold") {
            this.toggleFold();
        } else if (matchesKey(data, Key.enter) && entry) {
            this.startChat(entry);
        } else if (data === "d" && entry) {
            this.details = !this.details;
            this.viewport.follow();
            this.requestRender();
        } else if (data === "x" && entry) {
            this.stop(entry.run);
        } else if (data === "c" && entry) {
            this.copy(entry);
        } else if (data === "a" && entry) {
            this.toggleArchived(entry, rows);
        } else if (data === "A") {
            this.archiveSettled(rows);
        }
    }

    /** Fullscreen mode routes the mouse here; every action also has a key. */
    handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
        const layout = this.layout;

        if (!layout) {
            return undefined;
        }

        const { bodyHeight, rightStart } = layout.geometry;
        const row = event.y - BODY_TOP;

        if (event.type === "wheel") {
            const delta = event.wheelDelta ?? 0;

            if (event.x >= rightStart) {
                this.scroll(delta);
            } else {
                this.moveSelection(delta);
            }

            return { handled: true };
        }

        // Presses on the transcript stay with the TUI's text selection, which copies text out.
        if (
            row < 0 ||
            row >= bodyHeight ||
            event.x >= rightStart ||
            event.type !== "press" ||
            event.button !== "left" ||
            event.x < 1
        ) {
            return undefined;
        }

        const rowKey = layout.order[layout.listStart + row];

        if (rowKey === undefined) {
            return undefined;
        }

        this.select(rowKey);

        if (rowKey === FOLD_ID) {
            this.toggleFold();
        }

        return { handled: true };
    }

    render(width: number): string[] {
        const rows = this.rows();
        const index = this.settle(rows);
        const row = rows[index];
        const selected = row?.kind === "run" ? row : undefined;

        this.syncRefreshTimer(selected?.run);

        if (selected) {
            this.onSeen(selected.run);
        }

        const geometry = paneGeometry(width, this.terminalRows());
        const { bodyHeight, leftWidth, rightWidth } = geometry;
        const listStart = listWindowStart(Math.max(0, index), rows.length, bodyHeight);
        // Looked up on every frame: Core Theme can be switched while the panel stays open.
        const tokens = luneThemeTokens(this.theme);
        const left = this.listRows(rows, listStart, index, leftWidth, bodyHeight, tokens);
        let right: string[];

        if (row?.kind === "fold") {
            const text =
                "Archived runs are hidden from the Dock and from the main agent's run list. " +
                `Enter ${row.open ? "hides" : "shows"} them; a restores the selected run.`;

            right = wrapTextWithAnsi(text, Math.max(1, rightWidth - 2)).map((line) =>
                cell(this.theme.fg("muted", line), rightWidth),
            );
        } else if (selected) {
            const contentWidth = Math.max(1, rightWidth - 2);
            const transcript = this.details
                ? detailRows(selected.run, this.theme, contentWidth)
                : this.transcriptOf(selected.run, contentWidth);
            const agentRows = this.agentRows(selected.run, contentWidth);
            const modelRows = this.modelRows(selected.run, contentWidth);
            const capacity = Math.max(1, bodyHeight - 1 - agentRows.length - modelRows.length);
            const view = this.viewport.window(transcript.length, capacity);
            const rows = transcript
                .slice(view.start, view.start + capacity)
                .map((row) => cell(row, rightWidth));

            while (rows.length < capacity) {
                rows.push(" ".repeat(rightWidth));
            }

            right = [
                cell(this.title(selected, view.newestHidden, contentWidth, tokens), rightWidth),
                ...agentRows.map((row) => cell(row, rightWidth)),
                ...modelRows.map((row) => cell(row, rightWidth)),
                ...paintScrollbar(this.theme, rows, view.start, capacity, transcript.length),
            ];
        } else {
            right = [cell(this.theme.fg("muted", "No subagent runs in this session."), rightWidth)];
        }

        this.layout = { geometry, listStart, order: rows.map(rowId) };

        return assembleFrame(this.theme, geometry, {
            header: cell(this.header(rows, geometry.innerWidth - 2, tokens), geometry.innerWidth),
            left,
            right,
            footer: this.footer(geometry.innerWidth, row, rows),
        });
    }

    invalidate(): void {
        this.transcripts.clear();
    }

    /** A run file that cannot be read shows its error in place of the transcript. */
    private transcriptOf(run: Run, width: number): readonly string[] {
        try {
            return this.transcripts.render(run, width);
        } catch (error) {
            const text = `The run transcript cannot be read: ${error instanceof Error ? error.message : String(error)}`;

            return wrapTextWithAnsi(displayLine(text), width).map((row) =>
                this.theme.fg("error", row),
            );
        }
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }

        this.disposed = true;
        this.manager.inspectorRunId = this.selectedId;
        clearInterval(this.refreshTimer);
        clearTimeout(this.noticeTimer);
        this.unsubscribe?.();
        this.unsubscribe = undefined;
    }

    /**
     * The rows as the list shows them: the unarchived runs of this branch, those of other
     * branches, then the fold row when any run is archived, and the archived runs when it is open.
     */
    private rows(): Row[] {
        const { here, elsewhere, archive, archived } = this.manager.runsByBranch();
        const unarchived = (runs: readonly Run[]): Run[] =>
            runs.filter((run) => !archive.has(run.id));
        const rows: Row[] = [
            ...runningFirst(unarchived(here)).map((run) => runEntry(run, false, false)),
            ...runningFirst(unarchived(elsewhere)).map((run) => runEntry(run, true, false)),
        ];

        if (archived.length > 0) {
            const open = this.manager.inspectorArchiveOpen;

            rows.push({ kind: "fold", count: archived.length, open });

            if (open) {
                const other = new Set(elsewhere);

                rows.push(...archived.map((run) => runEntry(run, other.has(run), true)));
            }
        }

        return rows;
    }

    /**
     * The index of the selected row, or -1 when no row is listed. A selected run that left the list
     * gives way to the run that followed it in its part of the list, else the one before it, else
     * the fold row. With no record of the earlier list, the first row is selected.
     */
    private settle(
        rows: readonly Row[],
        before: readonly string[] = this.layout?.order ?? [],
    ): number {
        const keys = rows.map(rowId);
        const found = keys.indexOf(this.selectedId ?? "");

        if (found !== -1 || rows.length === 0) {
            return found;
        }

        const was = before.indexOf(this.selectedId ?? "");
        const fold = before.indexOf(FOLD_ID);
        let target: string | undefined;

        if (was !== -1) {
            // The fold row divides the list into two parts; the selection stays in its own part.
            const from = fold === -1 || was < fold ? 0 : fold + 1;
            const to = fold === -1 || was > fold ? before.length : fold;
            const part = before.slice(from, to);
            const at = was - from;
            const listed = (key: string): boolean => key !== FOLD_ID && keys.includes(key);

            target =
                part.slice(at + 1).find(listed) ??
                part.slice(0, at).reverse().find(listed) ??
                (keys.includes(FOLD_ID) ? FOLD_ID : undefined);
        }

        this.selectedId = target ?? keys[0];
        this.details = false;
        this.viewport.follow();

        return keys.indexOf(this.selectedId!);
    }

    private listRows(
        entries: readonly Row[],
        start: number,
        selected: number,
        width: number,
        height: number,
        tokens: LuneThemeTokens | undefined,
    ): string[] {
        const rows: string[] = [];
        const contentWidth = width - 2;

        for (let index = start; index < Math.min(entries.length, start + height); index++) {
            const entry = entries[index]!;
            const cursor = index === selected ? this.theme.fg("accent", "›") : " ";
            const emphasize = (text: string): string =>
                index === selected ? this.theme.bold(text) : text;
            const pushRow = (line: string): void => {
                rows.push(index === selected ? paintSelectedRow(this.theme, line, tokens) : line);
            };

            if (entry.kind === "fold") {
                // The label sits under the titles, and `show` or `hide` in the status column.
                const action = entry.open ? "hide" : "show";
                const label = clipToWidth(
                    `${entry.count} archived`,
                    Math.max(0, contentWidth - 5 - action.length),
                );
                const gap = Math.max(1, contentWidth - 4 - visibleWidth(label) - action.length);

                pushRow(
                    cell(
                        `${cursor}   ${emphasize(this.theme.fg("muted", label))}` +
                            " ".repeat(gap) +
                            this.theme.fg("dim", action),
                        width,
                    ),
                );
                continue;
            }

            const { run, elsewhere, archived } = entry;
            const dimmed = elsewhere || archived;
            // One status per run, as in the Dock, so that it fits whole in the narrowest list.
            const report =
                run.state === "idle" && run.lastTurn
                    ? displayedStatus(run.state, run.lastTurn.report?.status, run.lastTurn.cutShort)
                    : undefined;
            const status = report ?? run.state;
            const marker = listMarker(run, elsewhere);
            // The cursor and marker take four columns, and one more separates title and status.
            const name = clipToWidth(run.title, Math.max(0, contentWidth - 5 - status.length));
            const title = this.theme.fg(dimmed ? "muted" : "text", name);
            const gap = Math.max(1, contentWidth - 4 - visibleWidth(name) - status.length);
            const statusColor = report ? reportColor(report) : stateColor(run.state);
            const text =
                cursor +
                " " +
                this.theme.fg(dimmed ? "dim" : statusColor, marker) +
                " " +
                emphasize(title) +
                " ".repeat(gap) +
                this.theme.fg(statusColor, status);
            pushRow(cell(text, width));
        }

        return paintScrollbar(this.theme, rows, start, height, entries.length);
    }

    /** Counts of the unarchived runs, and of the archived ones; a narrow header drops whole counts. */
    private header(rows: readonly Row[], width: number, tokens?: LuneThemeTokens): string {
        const runs = rows.filter((row) => row.kind === "run");
        const running = runs.filter((entry) => entry.run.state === "running").length;
        const here = runs.filter((entry) => !entry.elsewhere && !entry.archived).length;
        const elsewhere = runs.filter((entry) => entry.elsewhere && !entry.archived).length;
        const archived = rows.find((row) => row.kind === "fold")?.count ?? 0;
        const parts: Array<RankedPart | undefined> = [
            { text: this.theme.fg("muted", `${here} on this branch`), rank: 4 },
            elsewhere > 0
                ? { text: this.theme.fg("muted", `${elsewhere} on other branches`), rank: 3 }
                : undefined,
            archived > 0
                ? { text: this.theme.fg("muted", `${archived} archived`), rank: 2 }
                : undefined,
            running > 0
                ? { text: this.theme.fg("warning", `${running} running`), rank: 5 }
                : undefined,
        ];
        const name = this.theme.bold(
            tokens ? tokens.stageText("agent", "Subagents") : this.theme.fg("text", "Subagents"),
        );

        return (
            fitRanked(
                parts.filter((part) => part !== undefined),
                width,
                (texts) =>
                    texts.length === 0
                        ? name
                        : `${name}  ${texts.join(this.theme.fg("dim", " · "))}`,
            ) ?? name
        );
    }

    /** The run's title and every label that fits; a narrow pane leaves out the least useful first. */
    private title(
        entry: Entry,
        newestHidden: number,
        width: number,
        tokens?: LuneThemeTokens,
    ): string {
        const { run } = entry;
        const report =
            run.lastTurn &&
            displayedStatus(run.state, run.lastTurn.report?.status, run.lastTurn.cutShort);
        const title = this.theme.bold(
            tokens ? tokens.inkText(run.title) : this.theme.fg("text", run.title),
        );
        const parts: Array<RankedPart | undefined> = [
            // A run without a readable snapshot is already named by its ID.
            run.title !== run.id ? { text: this.theme.fg("dim", run.id), rank: 1 } : undefined,
            { text: this.theme.fg(stateColor(run.state), run.state), rank: 5 },
            report && run.state !== "running"
                ? { text: this.theme.fg(reportColor(report), report), rank: 4 }
                : undefined,
            entry.elsewhere ? { text: this.theme.fg("muted", "other branch"), rank: 3 } : undefined,
            run.readOnly ? { text: this.theme.fg("muted", "read-only"), rank: 3 } : undefined,
            this.details ? { text: this.theme.fg("muted", "details"), rank: 2 } : undefined,
            newestHidden > 0
                ? { text: this.theme.fg("text", `↓ ${newestHidden} newer · End`), rank: 6 }
                : undefined,
        ];

        return (
            fitRanked(
                parts.filter((part) => part !== undefined),
                width,
                (texts) => [title, ...texts].join(this.theme.fg("dim", " · ")),
            ) ?? title
        );
    }

    /**
     * `Agent test-writer · project` for a custom agent's run, with `project` only for a project
     * definition. A narrow pane drops the `Agent` label, then gives `project` its own row; nothing
     * is cut.
     */
    private agentRows(run: Run, width: number): string[] {
        const agent = run.customAgent;

        if (agent === undefined) {
            return [];
        }

        const label = `${this.theme.fg("muted", "Agent")} `;
        const separator = this.theme.fg("dim", " · ");
        const name = this.theme.fg("text", agent.name);
        const scope = agent.scope === "project" ? this.theme.fg("muted", "project") : undefined;
        const text = scope === undefined ? name : `${name}${separator}${scope}`;
        const row = [`${label}${text}`, text].find((candidate) => visibleWidth(candidate) <= width);

        if (row !== undefined) {
            return [row];
        }

        return [
            ...wrapTextWithAnsi(name, width),
            ...(scope === undefined ? [] : wrapTextWithAnsi(scope, width)),
        ];
    }

    /**
     * `Model provider/id · high · auto 82%`, from the live session when there is one. A narrow pane
     * drops the `Model` label, then gives the model its own rows; nothing is cut.
     */
    private modelRows(run: Run, width: number): string[] {
        const model = run.model;
        const thinking = run.thinkingLevel;

        // A run whose file cannot be read has neither.
        if (model === undefined || thinking === undefined) {
            return [];
        }

        const label = `${this.theme.fg("muted", "Model")} `;
        const separator = this.theme.fg("dim", " · ");
        const parts = [thinking, ...this.autoMarks(run)];
        const settings = parts.join(separator);
        const row = [
            `${label}${model}${separator}${settings}`,
            `${model}${separator}${settings}`,
        ].find((candidate) => visibleWidth(candidate) <= width);

        if (row !== undefined) {
            return [row];
        }

        // The settings go below the model, as many whole parts on a row as fit.
        const rows = [...wrapTextWithAnsi(model, width)];
        let current = "";

        for (const part of parts) {
            const joined = current === "" ? part : current + separator + part;

            if (visibleWidth(joined) <= width) {
                current = joined;
                continue;
            }

            if (current !== "") {
                rows.push(current);
            }

            current = part;
        }

        return [...rows, ...wrapTextWithAnsi(current, width)];
    }

    /**
     * `auto complex 71%`: `model: auto` rated the task complex with that share. An unsure rating
     * moved up a tier shows the tier alone, and a run without a rating shows `auto`. A task rated
     * high risk adds `high risk`.
     */
    private autoMarks(run: Run): string[] {
        const auto = run.snapshot?.autoModel;

        if (!auto) {
            return [];
        }

        if (auto.by === "classifier-failed") {
            return [this.theme.fg("warning", "auto failed")];
        }

        if (auto.by !== "rating") {
            return [this.theme.fg("muted", "auto")];
        }

        const { tier, risk } = auto;
        const share = tier.used === tier.rated ? tier.probabilities[tier.used] : undefined;

        return [
            this.theme.fg(
                "muted",
                `auto ${tier.used}${share === undefined ? "" : ` ${formatPercent(share)}`}`,
            ),
            ...(risk?.high ? [this.theme.fg("warning", "high risk")] : []),
        ];
    }

    private footer(width: number, row: Row | undefined, rows: readonly Row[]): string {
        const entry = row?.kind === "run" ? row : undefined;

        if (this.chat) {
            const targetWidth = Math.max(0, Math.floor((width - 2) / 2) - 5);
            const target = clipToWidth(entry?.run.title ?? "run", targetWidth);
            const prompt = this.theme.fg("text", `To ${target}: `);
            const input = this.chat.render(Math.max(1, width - 2 - visibleWidth(prompt)))[0] ?? "";

            return ` ${prompt}${input}`;
        }

        if (this.notice) {
            return cell(this.theme.fg(this.notice.color, this.notice.text), width);
        }

        // A narrow footer drops whole hints, the lowest rank first; the last of equals goes first.
        const settled = rows.some(
            (candidate) =>
                candidate.kind === "run" &&
                !candidate.archived &&
                candidate.run.state !== "running",
        );
        const hints: Array<KeyHint | undefined> =
            row?.kind === "fold"
                ? [
                      { key: "↑↓", action: "run", rank: 8 },
                      { key: "Enter", action: row.open ? "hide" : "show", rank: 7 },
                      settled ? { key: "A", action: "archive settled", rank: 3 } : undefined,
                      { key: "Esc", action: "close", rank: 9 },
                  ]
                : [
                      { key: "↑↓", action: "run", rank: 8 },
                      { key: "⇧↑↓", action: "scroll", rank: 2 },
                      { key: "Home/End", rank: 1 },
                      { key: "Enter", action: "chat", rank: 7 },
                      { key: "d", action: "details", rank: 4 },
                      { key: "x", action: "stop", rank: 5 },
                      entry?.archived
                          ? { key: "a", action: "restore", rank: 6 }
                          : entry && entry.run.state !== "running"
                            ? { key: "a", action: "archive", rank: 6 }
                            : undefined,
                      settled ? { key: "A", action: "archive settled", rank: 3 } : undefined,
                      entry?.elsewhere ? { key: "c", action: "copy report", rank: 5 } : undefined,
                      { key: "Esc", action: "close", rank: 9 },
                  ];
        const line = fitRanked(
            hints.filter((hint) => hint !== undefined).map((hint) => this.hintPart(hint)),
            Math.max(0, width - 2),
            (texts) => texts.join("  "),
        );

        return cell(line ?? "", width);
    }

    /** One hint: the key in body text with its muted action beside it, as in the Dock footer. */
    private hintPart(hint: KeyHint): RankedPart {
        return {
            text:
                this.theme.fg("text", hint.key) +
                (hint.action === undefined ? "" : " " + this.theme.fg("muted", hint.action)),
            rank: hint.rank,
        };
    }

    private moveSelection(step: number): void {
        const rows = this.rows();
        const index = this.settle(rows);
        const next = rows[Math.min(rows.length - 1, Math.max(0, index + step))];

        if (next) {
            this.select(rowId(next));
        }
    }

    private select(key: string): void {
        if (key === this.selectedId) {
            return;
        }

        this.selectedId = key;
        this.details = false;
        this.viewport.follow();
        this.requestRender();
    }

    private scroll(step: number): void {
        if (this.viewport.scrollBy(step)) {
            this.requestRender();
        }
    }

    private startChat(entry: Entry): void {
        const { run } = entry;

        if (entry.elsewhere) {
            this.showNotice(
                `${run.title} belongs to another branch; switch to it to write to the run.`,
                "warning",
            );
            return;
        }

        if (run.readOnly) {
            this.showNotice(
                `${run.title} is read-only: it came here through /fork or /clone.`,
                "warning",
            );
            return;
        }

        const input = new Input({ prompt: "" });

        input.focused = true;
        input.onSubmit = (value) => {
            this.chat = undefined;

            if (value.trim() === "") {
                this.requestRender();
                return;
            }

            this.send(run, value);
        };
        this.chat = input;
        this.requestRender();
    }

    private send(run: Run, text: string): void {
        this.showNotice(`Sending to ${run.title}…`, "muted");

        this.manager.send(run, text, "user").then(
            (outcome) => {
                this.showNotice(
                    outcome === "steered"
                        ? `Sent to ${run.title}; it steers the running turn.`
                        : outcome === "deferred"
                          ? `Sent to ${run.title}; it starts the next turn.`
                          : `Sent to ${run.title}; a new turn started.`,
                    "success",
                );
                this.viewport.follow();
            },
            (error: unknown) => this.showError(`Sending to ${run.title} failed`, error),
        );
    }

    private stop(run: Run): void {
        if (run.state !== "running") {
            this.showNotice(`${run.title} is not running.`, "muted");
            return;
        }

        if (run.readOnly || !this.manager.isOnBranch(run)) {
            this.showNotice(`${run.title} cannot be stopped from here.`, "warning");
            return;
        }

        this.showNotice(`Stopping ${run.title}…`, "muted");
        this.manager.stop(run, "user").then(
            () => this.showNotice(`Stopped ${run.title}.`, "success"),
            (error: unknown) => this.showError(`Stopping ${run.title} failed`, error),
        );
    }

    private toggleFold(): void {
        this.manager.inspectorArchiveOpen = !this.manager.inspectorArchiveOpen;
        this.requestRender();
    }

    /** `a`: archive a settled run, or restore an archived one. */
    private toggleArchived(entry: Entry, rows: readonly Row[]): void {
        const { run } = entry;

        if (!entry.archived && run.state === "running") {
            this.showNotice("A running run cannot be archived.", "warning");
            return;
        }

        const verb = entry.archived ? "Restor" : "Archiv";

        try {
            if (entry.archived) {
                this.manager.unarchive([run], "user");
            } else {
                this.manager.archive([run], "user");
            }
        } catch (error) {
            this.showError(`${verb}ing ${run.title} failed`, error);
            return;
        }

        this.settle(this.rows(), rows.map(rowId));
        this.showNotice(`${verb}ed ${run.title}.`, "success");

        if (!entry.archived) {
            this.releaseWorktrees([run], `Archived ${run.title}.`);
        }
    }

    /** Removing unchanged worktrees takes a moment, so the archive notice shows first. */
    private releaseWorktrees(runs: readonly Run[], archived: string): void {
        this.manager.releaseWorktrees(runs).then(
            (released) => {
                if (released.length > 0) {
                    this.showNotice(`${archived} ${releaseText(released)}`, "success");
                }
            },
            (error: unknown) => this.showError("Removing unchanged worktrees failed", error),
        );
    }

    /**
     * `A`: archive, in one entry, every unarchived run that is settled and whose last report has
     * reached the main agent. A report that still waits would vanish from the list unseen.
     */
    private archiveSettled(rows: readonly Row[]): void {
        const listed = rows.filter((row): row is Entry => row.kind === "run" && !row.archived);
        const ready = listed.filter(
            ({ run }) => run.state !== "running" && !this.manager.reportPending(run),
        );

        if (ready.length === 0) {
            this.showNotice("No settled runs with a delivered report to archive.", "muted");
            return;
        }

        try {
            this.manager.archive(
                ready.map(({ run }) => run),
                "user",
            );
        } catch (error) {
            this.showError("Archiving settled runs failed", error);
            return;
        }

        const kept = listed.length - ready.length;
        const archived = `Archived ${ready.length} ${ready.length === 1 ? "run" : "runs"}.`;

        const notice =
            kept > 0 ? `${archived} ${kept} kept: running or report not yet delivered.` : archived;

        this.settle(this.rows(), rows.map(rowId));
        this.showNotice(notice, "success");
        this.releaseWorktrees(
            ready.map(({ run }) => run),
            notice,
        );
    }

    private copy(entry: Entry): void {
        if (!entry.elsewhere) {
            this.showNotice("Only a run of another branch has a report to copy here.", "muted");
            return;
        }

        try {
            this.manager.copyReport(entry.run);
            this.showNotice(
                `Copied the last turn of ${entry.run.title} to this branch.`,
                "success",
            );
        } catch (error) {
            this.showError(`Copying ${entry.run.title} failed`, error);
        }
    }

    /** A failure shows in the footer and stays in Pi's notifications after the panel closes. */
    private showError(prefix: string, error: unknown): void {
        const message = `${prefix}: ${error instanceof Error ? error.message : String(error)}`;

        this.showNotice(message, "error", ERROR_NOTICE_MS);
        this.ctx.ui.notify(message, "error");
    }

    private showNotice(text: string, color: ThemeColor, durationMs = NOTICE_MS): void {
        if (this.disposed) {
            return;
        }

        this.notice = { text: truncateToWidth(displayLine(text), 400), color };
        clearTimeout(this.noticeTimer);
        this.noticeTimer = setTimeout(() => {
            this.notice = undefined;
            this.requestRender();
        }, durationMs);
        this.requestRender();
    }

    /** A running tool shows its elapsed time, so the panel redraws while the selected run has one. */
    private syncRefreshTimer(selected: Run | undefined): void {
        const running = !this.details && (selected?.runningTools.size ?? 0) > 0;

        if (running && !this.refreshTimer && !this.disposed) {
            this.refreshTimer = setInterval(() => this.requestRender(), REFRESH_INTERVAL_MS);
        } else if (!running && this.refreshTimer) {
            clearInterval(this.refreshTimer);
            this.refreshTimer = undefined;
        }
    }
}

/** What happened to the worktrees of runs that were just archived. */
function releaseText(released: readonly { release: WorktreeRelease }[]): string {
    const removed = released.filter(({ release }) => release.removed).length;
    const kept = released.flatMap(({ release }) => (release.removed ? [] : [release.kept]));
    const worktrees = (count: number): string => `${count} worktree${count === 1 ? "" : "s"}`;

    return [
        removed > 0 ? `Removed ${worktrees(removed)} without changes.` : undefined,
        kept.length === 1
            ? `Kept a worktree: ${kept[0]}.`
            : kept.length > 1
              ? `Kept ${worktrees(kept.length)} with changes or in use.`
              : undefined,
    ]
        .filter((part) => part !== undefined)
        .join(" ");
}

/** A run of another branch keeps `↪`: where it belongs matters more there than its state. */
function listMarker(run: Run, elsewhere: boolean): string {
    if (elsewhere) {
        return "↪";
    }

    if (run.state === "running") {
        return "◐";
    }

    if (run.state === "interrupted") {
        return "○";
    }

    return "●";
}

/** Both groups of unarchived runs keep start order, so a row moves only when its run starts or ends a turn. */
function runningFirst(runs: readonly Run[]): Run[] {
    return [
        ...runs.filter((run) => run.state === "running"),
        ...runs.filter((run) => run.state !== "running"),
    ];
}

interface Entry {
    kind: "run";
    run: Run;
    /** The run belongs to another branch: read it, copy its report, nothing else. */
    elsewhere: boolean;
    /** The active branch archives the run; it is listed only while the fold is open. */
    archived: boolean;
}

/** A footer hint: the key, the action it performs, and when a narrow footer gives it up. */
interface KeyHint {
    key: string;
    action?: string;
    rank: number;
}

/** The row that holds the archived runs back: `<n> archived`, with `show` or `hide`. */
interface Fold {
    kind: "fold";
    /** Archived runs, shown or not. */
    count: number;
    open: boolean;
}

type Row = Entry | Fold;

function runEntry(run: Run, elsewhere: boolean, archived: boolean): Entry {
    return { kind: "run", run, elsewhere, archived };
}

function rowId(row: Row): string {
    return row.kind === "fold" ? FOLD_ID : row.run.id;
}
