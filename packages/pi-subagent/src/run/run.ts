import { createHash } from "node:crypto";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type {
    AgentSession,
    AgentSessionEvent,
    ModelRuntime,
    Theme,
} from "@earendil-works/pi-coding-agent";

import { definitionScope, type DefinitionScope } from "../definitions.ts";
import type { ExtensionTool } from "../extension-tools.ts";
import { formatModelRef, parseModelRef } from "../models.ts";
import { formatDuration } from "../tools/format.ts";
import { markUserMessage, requestLimitMessage } from "./guide.ts";
import { REPORT_TOOL_NAME } from "./report-tool.ts";
import { openRunFile, readRunEntries, transcriptMessages, usageFromEntries } from "./run-file.ts";
import { errorDiagnostic, type Diagnostic, type LiveSession } from "./run-session.ts";
import { SessionSink, startRunSession, type RunEventTarget } from "./session-start.ts";
import { runPrompt } from "./skills.ts";
import {
    TURN_ENTRY_TYPE,
    WORKTREE_ENTRY_TYPE,
    type RunReport,
    type RunSnapshot,
    type RunState,
    type RunUsage,
    type SettledState,
    type StopSource,
    type TurnRecord,
    type WorktreeEntryData,
} from "./types.ts";
import {
    assertWorktreeUsable,
    describeWorktreeChanges,
    isWorktreeUnchanged,
    readWorktreeChanges,
    recreateWorktree,
    removeUnchangedWorktree,
} from "./worktree.ts";

/** The longest last message a turn without a report hands to the main agent. */
const MAX_UNREPORTED_CHARS = 20_000;
/** The longest user message a turn record keeps; the run's transcript keeps the whole message. */
const MAX_USER_MESSAGE_CHARS = 20_000;
const MAX_DIAGNOSTICS = 50;
/**
 * Requests a turn may still make after it was told to wrap up: the message can arrive in the middle
 * of a step, so there is room to finish it, check it and report.
 */
const WRAP_UP_REQUESTS = 3;
const LIMIT_MESSAGE_TYPE = "lune-subagent-limit";

export type RunChange = "state" | "transcript";

/** What a run needs from the session that owns it. */
export interface RunHost {
    readonly agentDir: string;
    readonly modelRuntime?: ModelRuntime;
    projectTrusted(): boolean;
    theme(): Theme;
    /** The parent's current extension tools; a resumed run loads the extensions of its own again. */
    extensionTools(): readonly ExtensionTool[];
    /** How long a settled run keeps its live session; undefined keeps it until the parent ends. */
    idleUnloadMs(): number | undefined;
    onChange(run: Run, change: RunChange): void;
    onTurnEnd(run: Run, record: TurnRecord): void;
}

export interface RunIdentity {
    id: string;
    file: string;
    spawnEntryId: string;
    /** The session that started the run; a different one inherited it through /fork or /clone. */
    parentSessionId: string;
    readOnly: boolean;
}

export interface RunningTool {
    toolCallId: string;
    name: string;
    args: unknown;
    partialResult?: unknown;
    startedAt: number;
}

interface ActiveTurn {
    startedAt: string;
    /** Every report of the turn, oldest first; the last one is the turn's report. */
    reports: RunReport[];
    /** What the user wrote from the inspector during the turn, oldest first, already cut. */
    userMessages: string[];
    stoppedBy?: StopSource;
    error?: string;
    /** The turn's last assistant reply, which the session may no longer hold. */
    lastReply?: AssistantMessage;
    toolCalls: number;
    /** Model requests that got a reply; failed ones that Pi retries do not count. */
    requests: number;
    /** The value of `requests` when the turn was told to wrap up. */
    limitReachedAt?: number;
    /** Resolves once the turn's end is recorded. */
    ended: Promise<void>;
    end: () => void;
}

export type SendOutcome = "started" | "steered" | "deferred";

/** What `releaseWorktree` did; `kept` says why the worktree stays. */
export type WorktreeRelease = { removed: true } | { removed: false; kept: string };

/**
 * One subagent run: its snapshot, its state, and its session while it is live.
 *
 * A turn is everything between accepting a message and the session's `agent_settled`; that event is
 * the only end of a turn, so steering messages and retries stay inside the turn they joined.
 */
export class Run implements RunEventTarget {
    readonly id: string;
    readonly file: string;
    readonly spawnEntryId: string;
    readonly parentSessionId: string;
    readonly readOnly: boolean;

    snapshot: RunSnapshot | undefined;
    /** Set when the run file could not be read; such a run shows as failed and cannot continue. */
    loadError: string | undefined;
    state: RunState = "idle";
    lastTurn: TurnRecord | undefined;
    turns = 0;
    usage: RunUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0 };
    readonly diagnostics: Diagnostic[] = [];
    /** The assistant message being streamed, until its message_end. */
    streaming: AgentMessage | undefined;
    readonly runningTools = new Map<string, RunningTool>();
    /** A retry or compaction in progress. */
    activity: string | undefined;
    /** Bumped on every change, so views can cache what they derive from the run. */
    revision = 0;
    /** The unchanged worktree was removed; the next turn recreates it at the base commit. */
    worktreeRemoved = false;

    private readonly host: RunHost;
    private live: LiveSession | undefined;
    private opening: Promise<LiveSession> | undefined;
    private closing: Promise<void> | undefined;
    private idleTimer: ReturnType<typeof setTimeout> | undefined;
    /** The last operation in the queue of `exclusive`. */
    private queue: Promise<void> = Promise.resolve();
    private turn: ActiveTurn | undefined;
    /** Pi holds a message back until a settle ends, so a turn is about to begin. */
    private turnDeferred = false;
    /** User messages that Pi deferred to the next turn, which has not begun yet. */
    private deferredUserMessages: string[] = [];
    private fileCache: { mtimeMs: number; messages: AgentMessage[] } | undefined;

    constructor(identity: RunIdentity, host: RunHost) {
        this.id = identity.id;
        this.file = identity.file;
        this.spawnEntryId = identity.spawnEntryId;
        this.parentSessionId = identity.parentSessionId;
        this.readOnly = identity.readOnly;
        this.host = host;
    }

    /** A run from an earlier start of the parent session, read from its file. */
    static restore(identity: RunIdentity, host: RunHost): Run {
        const run = new Run(identity, host);

        try {
            const state = readRunEntries(openRunFile(identity.file).getEntries(), identity.file);

            run.snapshot = state.snapshot;
            run.lastTurn = state.lastTurn;
            run.turns = state.turns;
            run.usage = state.usage;
            run.worktreeRemoved = state.worktreeRemoved;
            // A turn that never recorded its end was cut off when the parent stopped.
            run.state = state.unfinishedTurn ? "interrupted" : (state.lastTurn?.state ?? "idle");
        } catch (error) {
            run.loadError = error instanceof Error ? error.message : String(error);
            run.state = "failed";
        }

        return run;
    }

    /** A new run whose session the manager already started and checked. */
    static started(
        identity: RunIdentity,
        snapshot: RunSnapshot,
        live: LiveSession,
        sink: SessionSink,
        host: RunHost,
    ): Run {
        const run = new Run(identity, host);

        run.snapshot = snapshot;
        run.live = live;
        sink.attach(run);

        return run;
    }

    get name(): string {
        return this.snapshot?.name ?? this.id;
    }

    get title(): string {
        return this.snapshot?.title ?? this.name;
    }

    /**
     * The agent whose definition the run started from. Undefined for an inline run and for a run
     * without a readable snapshot, which the inspector treats alike.
     */
    get customAgent(): { name: string; scope: DefinitionScope } | undefined {
        const definition = this.snapshot?.definition;

        return (
            definition && {
                name: definition.name,
                scope: definitionScope(definition.file, this.host.agentDir),
            }
        );
    }

    get isLive(): boolean {
        return this.live !== undefined;
    }

    /** `provider/id` of the model the run's requests go to; the start value while it is not live. */
    get model(): string | undefined {
        const model = this.live?.session.model;

        return model ? formatModelRef(model) : this.snapshot?.model;
    }

    /** The live session's level, which Pi limits to what the model supports; else the start value. */
    get thinkingLevel(): ThinkingLevel | undefined {
        return this.live ? this.live.session.thinkingLevel : this.snapshot?.thinking;
    }

    /** Whether the user still has to see the outcome: a failure or a blocked task. */
    get needsAttention(): boolean {
        return this.state === "failed" || this.lastTurn?.report?.status === "blocked";
    }

    get needsInput(): boolean {
        return this.state !== "running" && this.lastTurn?.report?.status === "needs_input";
    }

    /** Start time of the turn in progress. */
    get turnStartedAt(): string | undefined {
        return this.turn?.startedAt;
    }

    /** Tool calls of the turn in progress, the running ones included. */
    get turnToolCalls(): number {
        return this.turn?.toolCalls ?? 0;
    }

    /** What the user wrote during the turn in progress, oldest first. */
    get turnUserMessages(): readonly string[] {
        return this.turn?.userMessages ?? [];
    }

    /** The first turn: the task goes in unchanged, as the run's first user message. */
    async startTask(task: string): Promise<void> {
        await this.send(task, "main-agent");
    }

    /**
     * Steer a running run, or start a new turn. Resolves once the session accepted the message;
     * a session that is not live is reopened from the run file first.
     */
    async send(
        text: string,
        from: "main-agent" | "user",
        options: { signal?: AbortSignal; onProgress?: (text: string) => void } = {},
    ): Promise<SendOutcome> {
        this.assertWritable();

        return this.exclusive(() => this.sendNow(text, from, options));
    }

    /**
     * Run one operation at a time, in call order.
     *
     * Pi marks a session busy only once a prompt reaches its run, after awaiting input handlers and
     * auth; a second prompt before that would start a second run instead of steering. A session must
     * also not close, or lose its worktree, while a message is on its way to it.
     */
    private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
        const previous = this.queue;
        let release!: () => void;

        this.queue = new Promise<void>((resolve) => {
            release = resolve;
        });

        try {
            await previous;

            return await operation();
        } finally {
            release();
        }
    }

    private async sendNow(
        text: string,
        from: "main-agent" | "user",
        options: { signal?: AbortSignal; onProgress?: (text: string) => void },
    ): Promise<SendOutcome> {
        const session = await this.ensureLive(options);
        const message = from === "user" ? markUserMessage(text) : text;
        const userText = from === "user" ? cutUserMessage(text) : undefined;

        if (this.state === "running") {
            // A message that starts a turn is recorded when that turn begins.
            const result = await this.submit(session, message, userText);

            if (userText !== undefined) {
                if (result === "deferred") {
                    this.deferredUserMessages.push(userText);
                } else if (result === "queued") {
                    this.turn?.userMessages.push(userText);
                }
            }

            return outcome(result);
        }

        this.beginTurn(userText);

        try {
            return outcome(await this.submit(session, message, undefined));
        } catch (error) {
            // The session rejected the message before its run began, so no agent_settled follows.
            // The caller gets the error, so the main agent is not notified as well.
            if (this.turn) {
                this.turn.error = error instanceof Error ? error.message : String(error);
                this.finishTurn(false, false);
            }

            throw error;
        }
    }

    /**
     * Abort the turn in progress and wait until its end is recorded; the session, the file and the
     * worktree stay.
     */
    async stop(by: StopSource): Promise<boolean> {
        const turn = this.turn;

        if (this.state !== "running" || !this.live || !turn) {
            return false;
        }

        turn.stoppedBy = by;
        await this.live.session.abort();
        // agent_settled comes before abort() resolves, except for a run that failed while it was
        // starting; that turn ends when its prompt rejects.
        await turn.ended;

        return true;
    }

    /** Close the live session; the run can be reopened from its file. */
    async close(): Promise<void> {
        const opening = this.opening;

        if (opening) {
            await opening.catch(() => undefined);
        }

        clearTimeout(this.idleTimer);

        const live = this.live;

        if (live) {
            this.live = undefined;
            this.closing = live.close().finally(() => {
                this.closing = undefined;
            });
        }

        await this.closing;
    }

    /**
     * Close the live session of a settled run to free its memory and connections. The next message
     * reopens it from the run file, so the run keeps its conversation.
     */
    private async unload(idleMs: number): Promise<void> {
        await this.exclusive(async () => {
            if (!this.canCloseLive() || this.live?.hasExtensionWork) {
                return;
            }

            await this.close();
            this.addDiagnostic({
                level: "info",
                message: `Unloaded after ${formatDuration(idleMs)} idle; the next message reopens the run.`,
                at: Date.now(),
            });
        });
    }

    /** Whether the live session, if there is one, has no turn in progress or about to begin. */
    private canCloseLive(): boolean {
        return (
            this.state !== "running" &&
            !this.turnDeferred &&
            (this.live === undefined || this.live.session.isIdle)
        );
    }

    private scheduleUnload(): void {
        clearTimeout(this.idleTimer);

        const delay = this.host.idleUnloadMs();

        if (delay === undefined || !this.live) {
            return;
        }

        this.idleTimer = setTimeout(() => {
            this.unload(delay).catch((error: unknown) =>
                this.addDiagnostic(errorDiagnostic("Unloading the idle run failed", error)),
            );
        }, delay);
        this.idleTimer.unref();
    }

    /**
     * Remove the run's worktree when it holds nothing beyond its base commit. The next message
     * checks that commit out again. Undefined when there is no worktree here to remove.
     */
    async releaseWorktree(): Promise<WorktreeRelease | undefined> {
        const worktree = this.snapshot?.worktree;

        // A run inherited through /fork or /clone shares its worktree with the session that owns it.
        if (!worktree || this.readOnly) {
            return undefined;
        }

        return this.exclusive(async () => {
            if (this.worktreeRemoved || !existsSync(worktree.path)) {
                return undefined;
            }

            if (!this.canCloseLive()) {
                return { removed: false, kept: "the run is working in it" };
            }

            const changes = await readWorktreeChanges(worktree);

            if (!isWorktreeUnchanged(changes)) {
                return { removed: false, kept: describeWorktreeChanges(changes) };
            }

            if (this.live?.hasExtensionWork) {
                return { removed: false, kept: "an extension of the run may still use it" };
            }

            await this.close();
            // Recorded first: reopening looks at the folder before it trusts the record, so a failed
            // removal does no harm, while an unrecorded one would leave the run unable to continue.
            this.recordWorktree(true);
            await removeUnchangedWorktree(worktree);

            return { removed: true };
        });
    }

    private recordWorktree(removed: boolean): void {
        openRunFile(this.file).appendCustomEntry(WORKTREE_ENTRY_TYPE, {
            removed,
        } satisfies WorktreeEntryData);
        this.worktreeRemoved = removed;
        this.changed("state");
    }

    /** The run's messages, from the live session or from its file. */
    transcript(): AgentMessage[] {
        if (this.live) {
            return transcriptMessages(this.live.session.sessionManager.getEntries());
        }

        if (this.loadError) {
            return [];
        }

        const mtimeMs = statSync(this.file).mtimeMs;

        if (this.fileCache?.mtimeMs !== mtimeMs) {
            this.fileCache = {
                mtimeMs,
                messages: transcriptMessages(openRunFile(this.file).getEntries()),
            };
        }

        return this.fileCache.messages;
    }

    handleEvent(event: AgentSessionEvent): void {
        switch (event.type) {
            case "agent_start":
                // A run can also start without a message from here, such as a built-in's triggerTurn.
                this.beginTurn(undefined);
                return;
            case "message_start":
            case "message_update":
                if (event.message.role === "assistant") {
                    this.streaming = event.message;
                    this.changed("transcript");
                }
                return;
            case "message_end":
                this.streaming = undefined;

                if (this.turn && event.message.role === "assistant") {
                    this.turn.lastReply = event.message;
                    this.countRequest(this.turn, event.message);
                }

                this.changed("transcript");
                return;
            case "tool_execution_start":
                if (this.turn) {
                    this.turn.toolCalls += 1;
                }

                this.runningTools.set(event.toolCallId, {
                    toolCallId: event.toolCallId,
                    name: event.toolName,
                    args: event.args,
                    startedAt: Date.now(),
                });
                this.changed("transcript");
                return;
            case "tool_execution_update": {
                const tool = this.runningTools.get(event.toolCallId);

                if (tool) {
                    tool.partialResult = event.partialResult;
                    this.changed("transcript");
                }
                return;
            }
            case "tool_execution_end":
                this.runningTools.delete(event.toolCallId);
                this.changed("transcript");
                return;
            case "auto_retry_start":
                this.activity = `Retrying ${event.attempt}/${event.maxAttempts}: ${event.errorMessage}`;
                this.changed("state");
                return;
            case "auto_retry_end":
            case "compaction_end":
                if (event.type === "compaction_end" && event.errorMessage) {
                    this.addDiagnostic({
                        level: "error",
                        message: `Compaction failed: ${event.errorMessage}`,
                        at: Date.now(),
                    });
                }
                this.activity = undefined;
                this.changed("state");
                return;
            case "compaction_start":
                this.activity = "Compacting the context";
                this.changed("state");
                return;
            case "agent_settled":
                this.finishTurn(event.aborted);
                return;
            default:
                return;
        }
    }

    addDiagnostic(diagnostic: Diagnostic): void {
        this.diagnostics.push(diagnostic);

        if (this.diagnostics.length > MAX_DIAGNOSTICS) {
            this.diagnostics.splice(0, this.diagnostics.length - MAX_DIAGNOSTICS);
        }

        this.changed("state");
    }

    recordReport(report: RunReport): void {
        // The tool only runs inside a turn. A message that reaches the run after its report keeps
        // the turn going, and the main agent must still get the report it replaces.
        this.turn?.reports.push(report);
    }

    /** At the request limit the turn is told to report; one that keeps working is stopped. */
    private countRequest(turn: ActiveTurn, reply: AssistantMessage): void {
        const limit = this.snapshot?.maxRequests;

        if (turn.stoppedBy || reply.stopReason === "error" || reply.stopReason === "aborted") {
            return;
        }

        turn.requests += 1;

        // A reply without task tool calls ends the turn by itself.
        const working = reply.content.some(
            (part) => part.type === "toolCall" && part.name !== REPORT_TOOL_NAME,
        );
        const live = this.live;

        if (limit === undefined || !working || !live) {
            return;
        }

        if (turn.limitReachedAt === undefined) {
            if (turn.requests < limit) {
                return;
            }

            turn.limitReachedAt = turn.requests;
            this.addDiagnostic({
                level: "warning",
                message: `The turn reached its limit of ${limit} model requests and was told to report.`,
                at: Date.now(),
            });
            live.session
                .sendCustomMessage(
                    {
                        customType: LIMIT_MESSAGE_TYPE,
                        content: requestLimitMessage(limit),
                        display: true,
                        details: undefined,
                    },
                    { deliverAs: "steer" },
                )
                .catch((error: unknown) =>
                    this.addDiagnostic(errorDiagnostic("Telling the run to report failed", error)),
                );
        } else if (turn.requests >= turn.limitReachedAt + WRAP_UP_REQUESTS) {
            this.stop("limit").catch((error: unknown) =>
                this.addDiagnostic(
                    errorDiagnostic("Stopping the run at its request limit failed", error),
                ),
            );
        }
    }

    private assertWritable(): void {
        if (this.readOnly) {
            throw new Error(
                `Run ${this.id} belongs to session ${this.parentSessionId} and came ` +
                    "here through /fork or /clone, so it is read-only. Start a new run to continue " +
                    "that work.",
            );
        }

        if (this.loadError || !this.snapshot) {
            throw new Error(`Run ${this.id} cannot continue: ${this.loadError ?? "no snapshot"}`);
        }
    }

    private async ensureLive(options: {
        signal?: AbortSignal;
        onProgress?: (text: string) => void;
    }): Promise<AgentSession> {
        if (this.live) {
            return this.live.session;
        }

        this.opening ??= this.reopen(options).finally(() => {
            this.opening = undefined;
        });

        return (await this.opening).session;
    }

    /** Recreate the session from the snapshot, in the same working directory. */
    private async reopen(options: {
        signal?: AbortSignal;
        onProgress?: (text: string) => void;
    }): Promise<LiveSession> {
        const snapshot = this.snapshot!;

        // Two sessions must never write to one run file.
        await this.closing;

        if (snapshot.worktree) {
            if (this.worktreeRemoved) {
                if (!existsSync(snapshot.worktree.path)) {
                    options.onProgress?.("Creating the worktree again");
                    await recreateWorktree(snapshot.worktree);
                }

                this.recordWorktree(false);
            }

            await assertWorktreeUsable(snapshot.worktree, snapshot.cwd);
        } else if (!isDirectory(snapshot.cwd)) {
            throw new Error(`The run's working directory is missing: ${snapshot.cwd}`);
        }

        const model = parseModelRef(snapshot.model);

        if (!model) {
            throw new Error(`The run snapshot has an invalid model: ${snapshot.model}`);
        }

        const sink = new SessionSink();

        sink.attach(this);

        const live = await startRunSession({
            cwd: snapshot.cwd,
            agentDir: this.host.agentDir,
            projectTrusted: this.host.projectTrusted(),
            modelRuntime: this.host.modelRuntime,
            appendSystemPrompt: () => runPrompt(snapshot.definition?.body, snapshot.skills ?? []),
            model,
            thinkingLevel: snapshot.thinking,
            // The snapshot's list is the allowlist from now on, the default selection included.
            tools: snapshot.tools,
            check: snapshot.tools,
            extensionTools: this.host.extensionTools(),
            reason: "resume",
            theme: this.host.theme(),
            openSessionManager: () => openRunFile(this.file),
            sink,
            signal: options.signal,
            onProgress: options.onProgress,
        });

        this.live = live;
        this.usage = usageFromEntries(live.session.sessionManager.getEntries());
        this.changed("state");

        return live;
    }

    /**
     * Hand a message to the session and wait until it is accepted.
     *
     * A prompt that arrives while the session emits agent_settled is deferred by Pi and returns
     * before any preflight; it runs, and starts its own turn, once the settle finishes.
     * `userText` goes to the turn that the message starts, if it starts one.
     */
    private submit(
        session: AgentSession,
        message: string,
        userText: string | undefined,
    ): Promise<"started" | "queued" | "deferred"> {
        return new Promise((resolve, reject) => {
            let answered = false;

            session
                .prompt(message, {
                    expandPromptTemplates: false,
                    source: "extension",
                    streamingBehavior: "steer",
                    preflightResult: (disposition) => {
                        if (disposition === "started") {
                            this.beginTurn(userText);
                        }

                        if (answered) {
                            return;
                        }

                        answered = true;

                        if (disposition === "handled") {
                            reject(
                                new Error("The run session consumed the message without a turn."),
                            );
                        } else {
                            resolve(disposition);
                        }
                    },
                })
                .then(
                    () => {
                        if (!answered) {
                            answered = true;
                            this.turnDeferred = true;
                            resolve("deferred");
                        }
                    },
                    (error: unknown) => {
                        if (!answered) {
                            answered = true;
                            reject(error);
                            return;
                        }

                        this.turnDeferred = false;
                        // The turn's own end reports its outcome; this error must still stay visible.
                        this.addDiagnostic(errorDiagnostic("The run's turn failed", error));
                    },
                );
        });
    }

    /** Begin a turn, or join the turn in progress; `userText` is what the user wrote, if anything. */
    private beginTurn(userText: string | undefined): void {
        clearTimeout(this.idleTimer);
        this.turnDeferred = false;

        if (this.turn) {
            if (userText !== undefined) {
                this.turn.userMessages.push(userText);
            }
            return;
        }

        let end!: () => void;
        const ended = new Promise<void>((resolve) => {
            end = resolve;
        });

        this.turn = {
            startedAt: new Date().toISOString(),
            reports: [],
            // Deferred messages were written first.
            userMessages: [
                ...this.deferredUserMessages,
                ...(userText === undefined ? [] : [userText]),
            ],
            toolCalls: 0,
            requests: 0,
            ended,
            end,
        };
        this.deferredUserMessages = [];
        this.state = "running";
        this.changed("state");
    }

    private finishTurn(aborted: boolean, notify = true): void {
        const turn: Omit<ActiveTurn, "ended" | "end"> = this.turn ?? {
            startedAt: new Date().toISOString(),
            reports: [],
            userMessages: [],
            toolCalls: 0,
            requests: 0,
        };
        const session = this.live?.session;
        // Pi drops a failed or cut reply from the session to recover, and may then not retry, so the
        // session's last reply can be an older one. A tracked turn goes by its own last reply.
        const reply = this.turn
            ? this.turn.lastReply
            : session?.messages.findLast(
                  (message): message is AssistantMessage => message.role === "assistant",
              );
        let state: SettledState = "idle";
        let error = turn.error;

        if (aborted) {
            state = "interrupted";
        } else if (error) {
            state = "failed";
        } else if (reply?.stopReason === "error") {
            state = "failed";
            error = reply.errorMessage ?? "The model request failed.";
        }

        const record: TurnRecord = {
            state,
            userWrote: turn.userMessages.length > 0,
            startedAt: turn.startedAt,
            endedAt: new Date().toISOString(),
        };

        if (turn.userMessages.length > 0) {
            record.userMessages = turn.userMessages;
        }

        const report = turn.reports.at(-1);

        if (report) {
            record.report = report;

            if (turn.reports.length > 1) {
                record.earlierReports = turn.reports.slice(0, -1);
            }
        } else {
            let text = reply ? replyText(reply) : "";

            // An interrupted reply can be empty and a rejected message leaves none, so the text
            // before them is the run's last message.
            if (text === "" && (aborted || !reply)) {
                text = session?.getLastAssistantText() ?? "";
            }

            record.unreportedMessage = this.unreportedMessage(text);

            if (state === "idle" && (reply?.stopReason === "length" || text === "")) {
                record.cutShort = true;
            }
        }

        if (error) {
            record.error = error;
        }

        if (turn.stoppedBy) {
            record.stoppedBy = turn.stoppedBy;
        }

        if (turn.limitReachedAt !== undefined) {
            record.requestLimit = this.snapshot?.maxRequests;
        }

        if (session) {
            try {
                session.sessionManager.appendCustomEntry(TURN_ENTRY_TYPE, record);
            } catch (appendError) {
                this.addDiagnostic(
                    errorDiagnostic("Recording the turn in the run file failed", appendError),
                );
            }

            this.usage = usageFromEntries(session.sessionManager.getEntries());
        }

        const active = this.turn;

        this.turn = undefined;
        this.lastTurn = record;
        this.state = state;
        this.turns += 1;
        this.streaming = undefined;
        this.runningTools.clear();
        this.activity = undefined;
        this.changed("state");
        active?.end();
        this.scheduleUnload();

        if (notify) {
            this.host.onTurnEnd(this, record);
        }
    }

    private unreportedMessage(text: string): string {
        if (text.length <= MAX_UNREPORTED_CHARS) {
            return text;
        }

        const preview = text.slice(0, MAX_UNREPORTED_CHARS);
        const omitted = text.length - MAX_UNREPORTED_CHARS;
        let location: string;

        try {
            const directory = join(tmpdir(), "pi-lune-subagent-responses");

            mkdirSync(directory, { recursive: true, mode: 0o700 });

            // Content hashes keep a later turn from overwriting an earlier reply's copy.
            const hash = createHash("sha256").update(text).digest("hex");
            const file = join(directory, `${this.id}.${hash}.md`);

            writeFileSync(file, text, { encoding: "utf8", mode: 0o600 });
            location = `full response: ${JSON.stringify(file)}`;
        } catch (error) {
            const diagnostic = errorDiagnostic("Writing the full response file failed", error);

            this.addDiagnostic(diagnostic);
            location = `full response file unavailable: ${diagnostic.message}`;
        }

        return `${preview}\n[${omitted} more characters in the run transcript; ${location}]`;
    }

    private changed(change: RunChange): void {
        this.revision += 1;
        this.host.onChange(this, change);
    }
}

/** A long user message keeps its start and its end; the run's transcript has all of it. */
function cutUserMessage(text: string): string {
    if (text.length <= MAX_USER_MESSAGE_CHARS) {
        return text;
    }

    const half = MAX_USER_MESSAGE_CHARS / 2;
    const omitted = text.length - MAX_USER_MESSAGE_CHARS;

    return (
        `${text.slice(0, half)}\n[${omitted} characters cut from the middle]\n` +
        text.slice(text.length - half)
    );
}

/** A message queued into a busy session steers the turn in progress. */
function outcome(disposition: "started" | "queued" | "deferred"): SendOutcome {
    return disposition === "queued" ? "steered" : disposition;
}

function replyText(reply: AssistantMessage): string {
    return reply.content
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("")
        .trim();
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}
