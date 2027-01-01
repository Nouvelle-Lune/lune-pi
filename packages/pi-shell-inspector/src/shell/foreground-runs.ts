/**
 * Foreground `bash` calls that are still running, and the move that turns one into a background shell.
 *
 * A foreground call runs through pi's built-in bash tool, which owns the transcript row and the
 * result; the registry only lends it the execution backend. That backend is pi's own local one,
 * with two differences the move needs: the process listens to an abort controller of the run instead
 * of the call's signal, so the call can end while the process keeps running, and its output is also
 * kept in a `JobOutput`, so the background shell starts with everything printed so far.
 *
 * Moving a run hands the process, its controller and that output to a new `ShellManager` job under
 * the call's id, and rejects the built-in tool's execution with `MovedToBackground`. The tool call
 * then answers at once, and the job is settled and reported like any background shell.
 */
import { TextDecoder } from "node:util";

import { createLocalBashOperations, type BashOperations } from "@earendil-works/pi-coding-agent";

import { settleWhenFinished } from "../tools/background-bash.ts";
import {
    appendRetainedOutput,
    discardSpill,
    emptyJobOutput,
    type JobOutput,
} from "./job-output.ts";
import type { ShellManager } from "./shell-manager.ts";

/** The rejection the built-in bash tool receives when its run moves to the background. */
export class MovedToBackground extends Error {
    readonly jobId: string;

    constructor(jobId: string) {
        super(`Moved to background shell ${jobId}`);
        this.name = "MovedToBackground";
        this.jobId = jobId;
    }
}

/** A running foreground call as the dock and `/shell` show it. */
export interface ForegroundRunView {
    readonly id: string;
    readonly command: string;
    readonly cwd: string;
    readonly startedAt: number;
    /** Ran longer than the hint delay, so the dock and `/shell` offer the move. */
    readonly longRunning: boolean;
}

/** One foreground call's hold on the registry, from `begin()` until the call returns. */
export interface ForegroundRunHandle {
    /** The execution backend to give pi's built-in bash tool. */
    readonly operations: BashOperations;
    readonly output: JobOutput;
    /** Release the run if it is still registered; a call ends it in its `finally`. */
    end(): void;
}

type RunExecution = ReturnType<BashOperations["exec"]>;

interface Run {
    readonly id: string;
    readonly command: string;
    readonly cwd: string;
    readonly anchorEntryId: string | undefined;
    readonly startedAt: number;
    readonly controller: AbortController;
    readonly output: JobOutput;
    /** One for the whole process, because a chunk can end in the middle of a character. */
    readonly decoder: TextDecoder;
    longRunning: boolean;
    hintTimer: ReturnType<typeof setTimeout> | undefined;
    unlinkSignal: () => void;
    /** The process, once the built-in tool started it. */
    execution: RunExecution | undefined;
    /** Rejects the promise the built-in tool awaits; set together with `execution`. */
    rejectForeground: ((error: unknown) => void) | undefined;
}

export interface ForegroundRunsOptions {
    manager: ShellManager;
    /** Pi key id of the move shortcut, as the dock and `/shell` name it. */
    moveKey: string;
    /** How long a run goes before it counts as long-running. */
    hintDelayMs: number;
    /** The backend that runs the processes; pi's local one unless a host supplies another. */
    operations?: BashOperations;
}

export class ForegroundRuns {
    readonly moveKey: string;

    private readonly manager: ShellManager;
    private readonly hintDelayMs: number;
    private readonly operations: BashOperations;
    private readonly runs = new Map<string, Run>();
    private readonly nested = new Set<string>();
    private readonly listeners = new Set<() => void>();

    constructor(options: ForegroundRunsOptions) {
        this.manager = options.manager;
        this.moveKey = options.moveKey;
        this.hintDelayMs = options.hintDelayMs;
        this.operations = options.operations ?? createLocalBashOperations();
    }

    /**
     * Mark `id` as a call another tool makes, such as one from a codemode script.
     *
     * Such a call answers its caller rather than the transcript, and the caller waits for the
     * command's output, so it is never offered for a move.
     */
    markNested(id: string): void {
        this.nested.add(id);
    }

    forgetNested(id: string): void {
        this.nested.delete(id);
    }

    isNested(id: string): boolean {
        return this.nested.has(id);
    }

    /** Register a foreground call that is about to run; `signal` is the call's own abort signal. */
    begin(input: {
        id: string;
        command: string;
        cwd: string;
        anchorEntryId?: string;
        signal?: AbortSignal;
    }): ForegroundRunHandle {
        const controller = new AbortController();
        const run: Run = {
            id: input.id,
            command: input.command,
            cwd: input.cwd,
            anchorEntryId: input.anchorEntryId,
            startedAt: Date.now(),
            controller,
            output: emptyJobOutput(),
            decoder: new TextDecoder(),
            longRunning: false,
            hintTimer: undefined,
            unlinkSignal: linkAbort(input.signal, controller),
            execution: undefined,
            rejectForeground: undefined,
        };

        this.runs.set(run.id, run);
        run.hintTimer = setTimeout(() => {
            run.hintTimer = undefined;
            run.longRunning = true;
            this.notify();
        }, this.hintDelayMs);

        return {
            operations: { exec: (command, cwd, options) => this.exec(run, command, cwd, options) },
            output: run.output,
            end: () => this.finish(run),
        };
    }

    /** Whether the still-running call has crossed the hint delay. */
    isLongRunning(id: string): boolean {
        return this.runs.get(id)?.longRunning ?? false;
    }

    /** The registered runs, oldest first. */
    list(): ForegroundRunView[] {
        return [...this.runs.values()].map((run) => ({
            id: run.id,
            command: run.command,
            cwd: run.cwd,
            startedAt: run.startedAt,
            longRunning: run.longRunning,
        }));
    }

    /** The runs the dock and `/shell` offer to move. */
    listLong(): ForegroundRunView[] {
        return this.list().filter((run) => run.longRunning);
    }

    /** Move run `id` to a background shell; false when there is no such run with a live process. */
    move(id: string): boolean {
        const run = this.runs.get(id);

        if (!run?.execution || !run.rejectForeground || this.manager.getJob(id)) {
            return false;
        }

        this.release(run);
        // The job owns the controller and the output from here: a kill aborts the process tree, and
        // the spill file, if any, is the job's full output.
        this.manager.startJob({
            id: run.id,
            command: run.command,
            cwd: run.cwd,
            anchorEntryId: run.anchorEntryId,
            controller: run.controller,
            startedAt: run.startedAt,
            output: run.output,
        });
        settleWhenFinished(this.manager, run.id, run.controller, run.execution);
        run.rejectForeground(new MovedToBackground(run.id));
        this.notify();

        return true;
    }

    /** Move every run that can move; the count of runs moved. */
    moveAll(): number {
        let moved = 0;

        for (const id of [...this.runs.keys()]) {
            if (this.move(id)) {
                moved++;
            }
        }

        return moved;
    }

    subscribe(listener: () => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /**
     * Stop the hint timers and forget the nested marks at session teardown. Each run stays tied to
     * its call, so the call still answers and its abort still stops the process.
     */
    clear(): void {
        for (const run of this.runs.values()) {
            clearTimeout(run.hintTimer);
            run.hintTimer = undefined;
        }
        this.nested.clear();
    }

    private exec(
        run: Run,
        command: string,
        cwd: string,
        options: Parameters<BashOperations["exec"]>[2],
    ): RunExecution {
        const forward = options.onData;
        const execution = this.operations
            .exec(command, cwd, {
                ...options,
                signal: run.controller.signal,
                onData: (data) => this.receive(run, data, forward),
            })
            .finally(() => {
                const last = run.decoder.decode();
                if (!last) return;
                if (this.runs.get(run.id) === run) appendRetainedOutput(run.output, last);
                else this.appendToJob(run, last);
            });

        return new Promise((resolve, reject) => {
            run.execution = execution;
            run.rejectForeground = reject;

            // Only a run still in the foreground answers the built-in tool; after a move the
            // job settles from the same execution instead.
            execution.then(
                (result) => {
                    if (this.runs.get(run.id) === run) {
                        this.finish(run);
                        resolve(result);
                    }
                },
                (error: unknown) => {
                    if (this.runs.get(run.id) === run) {
                        this.finish(run);
                        reject(error);
                    }
                },
            );
        });
    }

    private receive(run: Run, data: Buffer, forward: (data: Buffer) => void): void {
        const text = run.decoder.decode(data, { stream: true });

        if (this.runs.get(run.id) === run) {
            appendRetainedOutput(run.output, text);
            forward(data);
            return;
        }

        this.appendToJob(run, text);
    }

    /** After a move the job is the reader, and it stops reading once it is no longer running. */
    private appendToJob(run: Run, text: string): void {
        const moved = this.runs.get(run.id) !== run;

        if (text && moved && this.manager.getJob(run.id)?.status === "running") {
            this.manager.appendOutput(run.id, text);
        }
    }

    /** End a run that is still registered: nothing reads its retained output any more. */
    private finish(run: Run): void {
        if (this.runs.get(run.id) !== run) {
            return;
        }

        this.release(run);
        discardSpill(run.output);

        // Only a long run was ever shown, so a short one ends without a redraw.
        if (run.longRunning) {
            this.notify();
        }
    }

    private release(run: Run): void {
        this.runs.delete(run.id);
        clearTimeout(run.hintTimer);
        run.hintTimer = undefined;
        run.unlinkSignal();
    }

    private notify(): void {
        for (const listener of this.listeners) {
            listener();
        }
    }
}

/** Abort `controller` when `signal` aborts, until the returned function unlinks them. */
function linkAbort(signal: AbortSignal | undefined, controller: AbortController): () => void {
    if (!signal) {
        return () => {};
    }

    if (signal.aborted) {
        controller.abort(signal.reason);
        return () => {};
    }

    const abort = () => controller.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });

    return () => signal.removeEventListener("abort", abort);
}
