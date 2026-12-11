import {
    DEFAULT_MAX_LINES,
    truncateTail,
    type CustomEntry,
    type ExtensionAPI,
    type ExtensionContext,
    type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import xterm, { type Terminal as XtermTerminal } from "@xterm/headless";

// @xterm/headless ships CommonJS, and its UMD factory hides the exports from Node's
// named-export detection, so the class has to come off the default import.
const { Terminal } = xterm;

import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

import { ScreenFeed } from "./screen-feed.ts";

/**
 * Geometry of the per-job VT emulator.
 *
 * Progress bars, spinners, clear-line and cursor moves only mean something on a screen, so the
 * raw stream is replayed into a headless terminal and readers get the resulting screen. The
 * geometry is fixed because the stream comes from a pipe: no program ever saw a window size.
 */
const SCREEN_COLS = 120;
const SCREEN_ROWS = 30;

const SCREEN_SCROLLBACK = DEFAULT_MAX_LINES;

// One counter for every emulator, so a revision also tells jobs apart: a reader's cache keyed by
// revision can never serve the screen of a cleared job to a new job that reuses its id.
let lastScreenRevision = 0;
const screenRevisions = new WeakMap<XtermTerminal, number>();

// Beside the terminal instead of on ShellJob: the job record is what tests and the snapshot see.
const screenFeeds = new WeakMap<XtermTerminal, ScreenFeed>();

export type ShellJobStatus = "running" | "completed" | "failed" | "killed";

export interface ShellJob {
    id: string;
    label?: string;
    command: string;
    cwd: string;

    /**
     * Session entry that was the leaf when the job started, so `/tree` can tell whether the job
     * belongs to the branch it moves to. The tool call id cannot do this: a tool that codemode calls
     * gets a fresh id that no session entry holds. Absent in snapshots older than this field.
     */
    anchorEntryId?: string;

    status: ShellJobStatus;

    startedAt: number;
    finishedAt?: number;
    lastActivityAt: number;

    output: JobOutput;

    /** VT emulator that has executed `output`; read it through `getScreenLines()`. */
    terminal: XtermTerminal;

    exitCode?: number;
    error?: string;

    controller: AbortController;
}

export interface JobsStatusStat {
    runningCount: number;
    completedCount: number;
    failedCount: number;
    killedCount: number;
}

/**
 * Bounded copy of a job's output plus the totals of everything appended so far.
 *
 * `content` carries the whole text until it crosses pi's tail limits (2000 lines / 50KB); after
 * that it keeps the tail only while the complete stream is spilled to `fullOutputPath`.
 */
export interface JobOutput {
    content: string;
    truncated: boolean;

    /** Newlines appended so far: a final line without a trailing newline is not counted. */
    totalLines: number;
    totalBytes: number;

    fullOutputPath?: string;
}

export type ShellManagerEvent =
    | { type: "job-started"; id: string }
    | { type: "job-completed"; id: string }
    | { type: "job-failed"; id: string }
    /** `byAgent` marks a kill the agent asked for; it is absent on every other kill. */
    | { type: "job-killed"; id: string; byAgent?: true }
    | { type: "job-cleared"; id: string }
    | { type: "output-updated"; id: string }
    | { type: "jobs-cleared" };

export type ShellJobOutcome =
    | {
          type: "completed";
          exitCode?: number;
      }
    | {
          type: "failed";
          error: string;
          exitCode?: number;
      }
    | {
          type: "killed";
          error?: string;
          /** The agent asked for the kill, so its own tool result already reports it. */
          byAgent?: true;
      };

export type ShellManagerListener = (event: ShellManagerEvent) => void;

const SNAPSHOT_ENTRY_TYPE = "pi-shell-inspector-view-status";

/** Why a job stopped because the session moved to a branch it does not belong to. */
const BRANCH_LEFT_REASON = "pi session moved to another branch";

/** Why a restored job that was last recorded as running is shown as killed. */
const UNTRACKED_REASON = "shell stopped while its branch was inactive";

type JobSnapshot = Omit<ShellJob, "terminal" | "controller">;

interface ShellSnapshot {
    jobs: JobSnapshot[];
    stats: JobsStatusStat;
}

/** A snapshot entry; `persistSnapshot()` is its only writer and always sets `data`. */
type ShellSnapshotEntry = CustomEntry<ShellSnapshot> & { data: ShellSnapshot };

function isSnapshotEntry(entry: SessionEntry): entry is ShellSnapshotEntry {
    return entry.type === "custom" && entry.customType === SNAPSHOT_ENTRY_TYPE;
}

export class ShellManager {
    private readonly jobs = new Map<string, ShellJob>();
    private readonly listeners = new Set<ShellManagerListener>();
    readonly jobsStatusStat: JobsStatusStat;

    /**
     * ID of the shell the inspector last showed.
     *
     * Memory-only view state: it stays out of the session snapshot, so a reloaded or resumed
     * session opens the inspector on the first shell again, as does a tree move that drops it.
     */
    private inspectorJobId: string | undefined;

    constructor() {
        this.jobsStatusStat = {
            runningCount: 0,
            completedCount: 0,
            failedCount: 0,
            killedCount: 0,
        };
    }

    startJob(input: {
        id: string;
        command: string;
        label?: string;
        cwd: string;
        anchorEntryId?: string;
        controller: AbortController;
    }): void {
        // Ids come from tool call ids; a duplicate means a caller bug, and
        // overwriting would discard a live job's output mid-stream.
        if (this.jobs.has(input.id)) {
            throw new Error(`Shell job already exists: ${input.id}`);
        }

        const now = Date.now();

        this.jobs.set(input.id, {
            id: input.id,
            command: input.command,
            label: input.label,
            cwd: input.cwd,
            anchorEntryId: input.anchorEntryId,
            status: "running",
            startedAt: now,
            lastActivityAt: now,
            output: {
                content: "",
                truncated: false,
                totalLines: 0,
                totalBytes: 0,
            },
            terminal: createScreen(),
            controller: input.controller,
        });

        this.jobsStatusStat.runningCount++;

        this.emit({
            type: "job-started",
            id: input.id,
        });
    }

    /**
     *
     * @param pi The extension API instance, used to persist the current state of all jobs and their statistics to the pi session log.
     */
    clearAllJobs(pi?: ExtensionAPI): void {
        // Session teardown must not leave processes running behind the cleared job list.
        const runningJobs = this.getRunningJobsList();
        for (const job of runningJobs) {
            this.killJob(job.id, "pi session shutdown");
        }

        if (pi) {
            this.persistSnapshot(pi);
        }

        // Dropping the map alone would leave every emulator and its emitters alive.
        for (const job of this.jobs.values()) {
            disposeScreen(job.terminal);
        }

        // clear the manager status before emitting the jobs-cleared event
        this.jobs.clear();
        this.clearManagerstatus();
        this.inspectorJobId = undefined;
        this.emit({
            type: "jobs-cleared",
        });
    }

    /**
     * Record every job, as it is now, on the session's current leaf.
     *
     * A job that still runs is recorded as running; `restoreShellManager()` settles that record
     * when it finds no live job for it.
     */
    persistSnapshot(pi: ExtensionAPI): void {
        const snapshot: ShellSnapshot = {
            jobs: this.getAllJobsList().map((job) => this.getJobSnapshot(job)),
            stats: this.getAllJobsStatusStat(),
        };
        pi.appendEntry(SNAPSHOT_ENTRY_TYPE, snapshot);
    }

    /**
     * Keep the jobs that started on the session branch `branchEntryIds`, and kill and drop the rest.
     *
     * A job without an anchor cannot be placed on a branch, so it is dropped too.
     */
    keepBranchJobs(branchEntryIds: ReadonlySet<string>): void {
        const dropped = this.getAllJobsList().filter(
            (job) => job.anchorEntryId === undefined || !branchEntryIds.has(job.anchorEntryId),
        );

        for (const job of dropped) {
            if (job.status === "running") {
                this.killJob(job.id, BRANCH_LEFT_REASON);
            }
        }

        for (const job of dropped) {
            this.jobs.delete(job.id);
            disposeScreen(job.terminal);
            if (this.inspectorJobId === job.id) {
                this.inspectorJobId = undefined;
            }
        }

        this.recountStats();

        for (const job of dropped) {
            this.emit({ type: "job-cleared", id: job.id });
        }
    }

    appendOutput(id: string, chunk: string): void {
        const job = this.getRunningJob(id);
        const next = job.output.content + chunk;
        job.output.totalBytes += Buffer.byteLength(chunk);
        job.output.totalLines += (chunk.match(/\n/g) ?? []).length;

        if (job.output.fullOutputPath !== undefined) {
            appendFileSync(job.output.fullOutputPath, chunk, "utf8");

            job.output.content = truncateTail(next).content;
        } else {
            const truncation = truncateTail(next);
            if (!truncation.truncated) {
                job.output.content = next;
            } else {
                const path = join(tmpdir(), `pi-shell-inspector-bash-${randomUUID()}.log`);
                writeFileSync(path, next, "utf8");

                job.output.fullOutputPath = path;
                job.output.truncated = true;
                job.output.content = truncation.content;
            }
        }

        job.lastActivityAt = Date.now();

        // xterm parses queued writes on a later tick. Readers render after it: the TUI schedules
        // its frame through nextTick + setTimeout, while this write is parsed by the first timer.
        screenFeeds.get(job.terminal)?.write(chunk);

        this.emit({
            type: "output-updated",
            id: id,
        });
    }

    getJobOutput(id: string): string {
        const job = this.requireJob(id);

        if (!job.output.truncated) {
            return job.output.content;
        }

        return `[Output truncated. Full output: ${job.output.fullOutputPath ?? "N/A"}]\n${job.output.content}`;
    }

    /**
     * The job's screen as logical lines: the raw output after a terminal executed it.
     *
     * A line is only as wide as the program wrote it - continuation rows of a wrapped line are
     * joined back together - so callers can re-wrap or truncate to their own width.
     */
    getScreenLines(id: string): string[] {
        const buffer = this.requireJob(id).terminal.buffer.active;
        const lines: string[] = [];

        for (let y = 0; y < buffer.length; y++) {
            const line = buffer.getLine(y);

            if (!line) {
                continue;
            }

            const text = line.translateToString(true);

            // `isWrapped` marks the row the emulator wrapped the previous line onto.
            if (line.isWrapped) {
                lines[lines.length - 1] = (lines.at(-1) ?? "") + text;
            } else {
                lines.push(text);
            }
        }

        // The screen is padded to its full height, so its trailing blank rows are not output.
        while (lines.length > 0 && (lines.at(-1) ?? "").trim() === "") {
            lines.pop();
        }

        return lines;
    }

    /**
     * Identifies the current content of the job's screen: it changes whenever the emulator has
     * parsed new data, so a reader can reuse whatever it derived from the screen while it is equal.
     *
     * Appended bytes cannot stand in for it - xterm parses them on a later tick, and a reader that
     * cached between the append and the parse would keep a stale screen forever.
     */
    getScreenRevision(id: string): number {
        return screenRevisions.get(this.requireJob(id).terminal) ?? 0;
    }

    getJob(id: string): Readonly<ShellJob> | undefined {
        // Readonly is compile-time only: callers get the live internal job.
        return this.jobs.get(id);
    }

    getAllJobsList(): readonly Readonly<ShellJob>[] {
        return Array.from(this.jobs.values());
    }

    getInspectorJobId(): string | undefined {
        return this.inspectorJobId;
    }

    setInspectorJobId(id: string | undefined): void {
        this.inspectorJobId = id;
    }

    getRunningJobsList(): readonly Readonly<ShellJob>[] {
        return Array.from(this.jobs.values()).filter((job) => job.status === "running");
    }

    getCompletedJobsList(): readonly Readonly<ShellJob>[] {
        return Array.from(this.jobs.values()).filter((job) => job.status === "completed");
    }

    getAllJobsStatusStat(): JobsStatusStat {
        return {
            runningCount: this.jobsStatusStat.runningCount,
            completedCount: this.jobsStatusStat.completedCount,
            failedCount: this.jobsStatusStat.failedCount,
            killedCount: this.jobsStatusStat.killedCount,
        };
    }

    subscribe(listener: ShellManagerListener): () => void {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    }

    settleJob(id: string, outcome: ShellJobOutcome): boolean {
        // Settling is idempotent: the detached execution can race session teardown, and a job that
        // is unknown or no longer running must not be settled again (or counted twice).
        if (this.getJob(id)?.status !== "running") {
            return false;
        }

        if (outcome.type === "completed") {
            this.completeJob(id, outcome.exitCode);
        } else if (outcome.type === "failed") {
            this.failJob(id, outcome.error, outcome.exitCode);
        } else if (outcome.type === "killed") {
            this.killJob(id, outcome.error ?? "killed", outcome.byAgent === true);
        }

        return true;
    }

    /**
     * Add the jobs of the newest snapshot on the current branch that the manager does not hold.
     *
     * A held job is live, so it is newer than any record of it. The snapshot decides which jobs the
     * branch lists, but a job is one process whatever the branch: its state comes from its newest
     * record in the whole session. A record that still says running has no process behind it any
     * more, because every way a live job leaves the manager stops it first.
     */
    restoreShellManager(ctx: ExtensionContext): void {
        const branch = ctx.sessionManager.getBranch();
        const branchEntryIds = new Set(branch.map((entry) => entry.id));
        const branchSnapshot = branch.findLast(isSnapshotEntry);

        if (!branchSnapshot) return;

        const newestRecords = new Map<string, { record: JobSnapshot; recordedAt: number }>();
        for (const entry of ctx.sessionManager.getEntries()) {
            if (isSnapshotEntry(entry)) {
                const recordedAt = Date.parse(entry.timestamp);
                for (const record of entry.data.jobs) {
                    newestRecords.set(record.id, { record, recordedAt });
                }
            }
        }

        for (const listed of branchSnapshot.data.jobs) {
            if (this.jobs.has(listed.id)) continue;
            if (listed.anchorEntryId !== undefined && !branchEntryIds.has(listed.anchorEntryId)) {
                continue;
            }

            const { record: saved, recordedAt } = newestRecords.get(listed.id)!;
            const terminal = createScreen();
            terminal.write(saved.output.content);

            this.jobs.set(saved.id, {
                ...saved,
                ...(saved.status === "running"
                    ? { status: "killed", error: UNTRACKED_REASON, finishedAt: recordedAt }
                    : {}),
                output: { ...saved.output },
                terminal,
                controller: new AbortController(),
            });
        }

        this.recountStats();
    }

    private requireJob(id: string): ShellJob {
        const job = this.jobs.get(id);

        if (!job) {
            throw new Error(`Unknown shell job: ${id}`);
        }

        return job;
    }

    private getRunningJob(id: string): ShellJob {
        const job = this.requireJob(id);

        if (job.status !== "running") {
            throw new Error(`Shell job "${id}" is not running: ${job.status}`);
        }

        return job;
    }

    private emit(event: ShellManagerEvent): void {
        for (const listener of this.listeners) {
            try {
                listener(event);
            } catch {
                // Ignore errors thrown by listeners to prevent one failing listener from affecting others.
            }
        }
    }

    private completeJob(id: string, exitCode?: number): void {
        const job = this.getRunningJob(id);
        const now = Date.now();

        job.status = "completed";
        job.exitCode = exitCode;
        job.finishedAt = now;
        job.lastActivityAt = now;

        this.jobsStatusStat.runningCount--;
        this.jobsStatusStat.completedCount++;

        this.emit({
            type: "job-completed",
            id: id,
        });
    }

    private failJob(id: string, error: string, exitCode?: number): void {
        const job = this.getRunningJob(id);
        const now = Date.now();

        job.status = "failed";
        job.error = error;
        job.exitCode = exitCode;
        job.finishedAt = now;
        job.lastActivityAt = now;

        this.jobsStatusStat.runningCount--;
        this.jobsStatusStat.failedCount++;

        this.emit({
            type: "job-failed",
            id: id,
        });
    }

    private killJob(id: string, error: string, byAgent = false): void {
        const job = this.getRunningJob(id);
        const now = Date.now();

        // Aborting is what stops the process tree; a killed job has no exit code of its own.
        job.controller.abort();
        job.status = "killed";
        job.error = error;
        job.finishedAt = now;
        job.lastActivityAt = now;

        this.jobsStatusStat.runningCount--;
        this.jobsStatusStat.killedCount++;

        this.emit(byAgent ? { type: "job-killed", id, byAgent: true } : { type: "job-killed", id });
    }

    clearJob(id: string): boolean {
        const job = this.getJob(id);
        if (!job) {
            return false;
        }

        if (job.status === "running") {
            return false;
        }

        switch (job.status) {
            case "completed":
                this.jobsStatusStat.completedCount--;
                break;
            case "failed":
                this.jobsStatusStat.failedCount--;
                break;
            case "killed":
                this.jobsStatusStat.killedCount--;
                break;
        }
        this.jobs.delete(id);

        disposeScreen(job.terminal);

        this.emit({
            type: "job-cleared",
            id: id,
        });
        return true;
    }

    private clearManagerstatus() {
        this.jobsStatusStat.runningCount = 0;
        this.jobsStatusStat.completedCount = 0;
        this.jobsStatusStat.failedCount = 0;
        this.jobsStatusStat.killedCount = 0;
    }

    /** Count the held jobs again, after a change that touches many of them at once. */
    private recountStats(): void {
        this.clearManagerstatus();
        for (const job of this.jobs.values()) {
            switch (job.status) {
                case "running":
                    this.jobsStatusStat.runningCount++;
                    break;
                case "completed":
                    this.jobsStatusStat.completedCount++;
                    break;
                case "failed":
                    this.jobsStatusStat.failedCount++;
                    break;
                case "killed":
                    this.jobsStatusStat.killedCount++;
                    break;
            }
        }
    }

    private getJobSnapshot(job: Readonly<ShellJob>): JobSnapshot {
        return {
            id: job.id,
            label: job.label,
            command: job.command,
            cwd: job.cwd,
            anchorEntryId: job.anchorEntryId,
            status: job.status,
            startedAt: job.startedAt,
            finishedAt: job.finishedAt,
            lastActivityAt: job.lastActivityAt,
            exitCode: job.exitCode,
            error: job.error,
            output: {
                content: job.output.content,
                truncated: job.output.truncated,
                totalLines: job.output.totalLines,
                totalBytes: job.output.totalBytes,
                fullOutputPath: job.output.fullOutputPath,
            },
        };
    }
}

function createScreen(): XtermTerminal {
    const terminal = new Terminal({
        cols: SCREEN_COLS,
        rows: SCREEN_ROWS,
        scrollback: SCREEN_SCROLLBACK,
        // The stream comes from a pipe, so unlike a PTY nothing turns a bare LF into CRLF.
        convertEol: true,
        // Reading the framebuffer is still gated behind xterm's proposed API.
        allowProposedApi: true,
    });

    screenRevisions.set(terminal, ++lastScreenRevision);
    terminal.onWriteParsed(() => screenRevisions.set(terminal, ++lastScreenRevision));
    screenFeeds.set(terminal, new ScreenFeed(terminal));

    return terminal;
}

function disposeScreen(terminal: XtermTerminal): void {
    screenFeeds.get(terminal)?.dispose();
    terminal.dispose();
}
