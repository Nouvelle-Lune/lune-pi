import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type {
    ExtensionAPI,
    ExtensionContext,
    ModelRuntime,
    SessionBeforeTreeEvent,
    SessionBeforeTreeResult,
    Theme,
} from "@earendil-works/pi-coding-agent";
import {
    chooseAutoModel,
    DEFAULT_AUTO_MODEL_SETTINGS,
    type AutoModelSettings,
} from "../auto-model.ts";
import type { AgentDefinition } from "../definitions.ts";
import type { ExtensionTool } from "../extension-tools.ts";
import {
    AUTO_MODEL,
    allowedModelRefs,
    allowedModels,
    formatModelRef,
    parseModelRef,
    type ModelRef,
} from "../models.ts";
import {
    RUN_NOTIFICATION_TYPE,
    RunNotifier,
    buildRunNotification,
    deliveredTurns,
    type RunNotice,
    type WorktreeNote,
} from "../notify/notifier.ts";
import { runSessionFile, runWorktreePath } from "../paths.ts";
import { displayLine } from "../render/text.ts";
import { REPORT_TOOL_NAME } from "./report-tool.ts";
import { createRunFile } from "./run-file.ts";
import {
    Run,
    type RunChange,
    type RunHost,
    type SendOutcome,
    type WorktreeRelease,
} from "./run.ts";
import type { LiveSession } from "./run-session.ts";
import { SessionSink, startRunSession } from "./session-start.ts";
import { readSkills, runPrompt } from "./skills.ts";
import {
    ARCHIVE_ENTRY_TYPE,
    RUN_ENTRY_TYPE,
    type ArchiveActor,
    type ArchiveEntryData,
    type AutoModelChoice,
    type Isolation,
    type RunSkill,
    type RunSnapshot,
    type RunWorktree,
    type SpawnEntryData,
    type StopSource,
    type TurnRecord,
    type ValueSource,
} from "./types.ts";
import {
    createRunWorktree,
    describeWorktreeChanges,
    readWorktreeChanges,
    removeRunWorktree,
    type CreatedWorktree,
} from "./worktree.ts";

export interface StartParams {
    task: string;
    title?: string;
    agent?: string;
    model?: string;
    thinking?: ThinkingLevel;
    tools?: string[];
    isolation?: Isolation;
}

/** The run settings that only an inline start takes; a named agent runs with its definition's. */
export const INLINE_SETTINGS = ["model", "thinking", "tools", "isolation"] as const;

/**
 * Why a start may not go ahead because it names an agent and sets its settings too, or
 * `undefined`. The definition is the user's, so the main agent gives only the task and a title.
 */
export function agentSettingsProblem(params: Omit<StartParams, "task">): string | undefined {
    if (params.agent === undefined) {
        return undefined;
    }

    const set = INLINE_SETTINGS.filter((field) => params[field] !== undefined);

    return set.length > 0
        ? `The agent "${params.agent}" runs with the model, thinking, tools and isolation of ` +
              `its definition; give only task and title with agent, and leave out ${set.join(", ")}.`
        : undefined;
}

/**
 * Why an inline start may not go ahead because it names a model while Auto mode only is on, or
 * `undefined`. Agent runs keep their definition's model.
 */
export function autoOnlyProblem(
    params: Omit<StartParams, "task">,
    autoOnly: boolean,
): string | undefined {
    return autoOnly &&
        params.agent === undefined &&
        params.model !== undefined &&
        params.model !== AUTO_MODEL
        ? `Auto mode only is on, so an inline run uses model ${AUTO_MODEL}; leave out ` +
              `model "${String(params.model)}".`
        : undefined;
}

export interface ProgressOptions {
    signal?: AbortSignal;
    onProgress?: (text: string) => void;
}

export type ManagerListener = (change: RunChange, run: Run | undefined) => void;

/** The runs of one session split by the active branch, and which of them the branch archives. */
export interface BranchRuns {
    /** Runs started on the active branch, archived ones included, in start order. */
    here: Run[];
    /** Runs started on other branches, archived ones included, in start order. */
    elsewhere: Run[];
    /** Who archived each run that the active branch archives. A restored run has no entry. */
    archive: ReadonlyMap<string, ArchiveActor>;
    /** The runs of `archive`, from both lists, in start order. */
    archived: Run[];
}

/**
 * All runs of one parent session, on every branch, and their lifecycle.
 *
 * Created at the parent's `session_start` and shut down with it: Pi replaces the extension runtime
 * on /new, /resume, /fork and /reload, and runs never outlive the session that owns them.
 */
export class RunManager implements RunHost {
    readonly agentDir: string;
    readonly modelRuntime: ModelRuntime | undefined;
    readonly sessionId: string;
    /** The run, or the fold row, the inspector showed when it closed. Memory only, so it ends with the session. */
    inspectorRunId: string | undefined;
    /** Whether the inspector shows the archived runs. Memory only, closed at the start. */
    inspectorArchiveOpen = false;

    private readonly pi: ExtensionAPI;
    private readonly ctx: ExtensionContext;
    /** Start values follow edits from the settings panel; names stay as the roster lists them. */
    private readonly definitions: AgentDefinition[];
    private readonly listExtensionTools: () => readonly ExtensionTool[];
    private readonly autoModelSettings: (ctx: ExtensionContext) => Promise<AutoModelSettings>;
    private readonly modelSelection: (ctx: ExtensionContext) => Promise<readonly ModelRef[]>;
    private readonly autoOnly: (ctx: ExtensionContext) => Promise<boolean>;
    private readonly requestLimit: (ctx: ExtensionContext) => Promise<number | undefined>;
    private readonly unloadAfterMs: () => number | undefined;
    private readonly runs = new Map<string, Run>();
    /** Ended turns of runs on another branch; sent when their branch is active again. */
    private readonly deferred = new Map<string, RunNotice[]>();
    /** Notices of worktree runs that wait for Git to read the changes, by run ID. */
    private readonly describing = new Map<string, Promise<void>>();
    /** Aborted at the shutdown, so no Git command outlives the session. */
    private readonly lifetime = new AbortController();
    private readonly notifier: RunNotifier;
    private readonly listeners = new Set<ManagerListener>();
    private readonly reservedIds = new Set<string>();
    private inlineCount = 0;
    private shuttingDown = false;

    constructor(options: {
        pi: ExtensionAPI;
        ctx: ExtensionContext;
        agentDir: string;
        definitions: readonly AgentDefinition[];
        /** The parent's extension tools at the time of a start or resume; none when left out. */
        extensionTools?: () => readonly ExtensionTool[];
        /** Read at each `model: auto` start; the defaults when left out. */
        autoModelSettings?: (ctx: ExtensionContext) => Promise<AutoModelSettings>;
        /** A nonempty selection replaces the parent's scope for new runs. */
        modelSelection?: (ctx: ExtensionContext) => Promise<readonly ModelRef[]>;
        /** Read at each start; when true, inline runs use `model: auto`. Off when left out. */
        autoOnly?: (ctx: ExtensionContext) => Promise<boolean>;
        /** The request limit of runs whose definition sets none; no limit when left out. */
        requestLimit?: (ctx: ExtensionContext) => Promise<number | undefined>;
        /** Read when a turn ends; undefined, or left out, keeps idle runs loaded. */
        unloadAfterMs?: () => number | undefined;
        /** Tests only: a runtime with an offline provider. Runs otherwise create their own. */
        modelRuntime?: ModelRuntime;
    }) {
        this.pi = options.pi;
        this.ctx = options.ctx;
        this.agentDir = options.agentDir;
        this.modelRuntime = options.modelRuntime;
        this.definitions = [...options.definitions];
        this.listExtensionTools = options.extensionTools ?? (() => []);
        this.autoModelSettings =
            options.autoModelSettings ?? (async () => DEFAULT_AUTO_MODEL_SETTINGS);
        this.modelSelection = options.modelSelection ?? (async () => []);
        this.autoOnly = options.autoOnly ?? (async () => false);
        this.requestLimit = options.requestLimit ?? (async () => undefined);
        this.unloadAfterMs = options.unloadAfterMs ?? (() => undefined);
        this.sessionId = options.ctx.sessionManager.getSessionId();
        this.notifier = new RunNotifier(
            options.pi,
            options.ctx.hasUI ? options.ctx.ui : undefined,
            {
                deliverable: (notice) => {
                    const run = this.runs.get(notice.runId);

                    return run !== undefined && this.isOnBranch(run);
                },
                hold: (notice) => this.defer(notice),
            },
            {
                busy: () => !this.ctx.isIdle(),
                aborting: () => this.ctx.signal?.aborted === true,
                abortClearsQueues: () => this.ctx.mode === "tui",
                // The whole file: a notice that reached another branch must not be sent again.
                deliveredTurns: () => deliveredTurns(this.ctx.sessionManager.getEntries()),
            },
        );
    }

    // RunHost

    projectTrusted(): boolean {
        return this.ctx.isProjectTrusted();
    }

    theme(): Theme {
        return this.ctx.ui.theme;
    }

    extensionTools(): readonly ExtensionTool[] {
        return this.listExtensionTools();
    }

    idleUnloadMs(): number | undefined {
        return this.unloadAfterMs();
    }

    onChange(run: Run, change: RunChange): void {
        this.emit(change, run);
    }

    onTurnEnd(run: Run, record: TurnRecord): void {
        // The main agent asked for the stop itself; a shutdown has nobody left to tell.
        if (
            this.shuttingDown ||
            record.stoppedBy === "main-agent" ||
            record.stoppedBy === "shutdown"
        ) {
            return;
        }

        const notice: RunNotice = {
            runId: run.id,
            name: run.name,
            title: run.snapshot?.title,
            record,
        };

        const worktree = run.snapshot?.worktree;

        if (worktree) {
            this.notifyWithChanges(run, notice, worktree);
        } else {
            this.notify(run, notice);
        }
    }

    private notify(run: Run, notice: RunNotice): void {
        // The notifier checks the branch again when the batch goes out.
        if (this.isOnBranch(run)) {
            this.notifier.push(notice);
        } else {
            this.defer(notice);
        }
    }

    /** Tell the main agent what the turn left in the worktree. A run's notices stay in turn order. */
    private notifyWithChanges(run: Run, notice: RunNotice, worktree: RunWorktree): void {
        const signal = this.lifetime.signal;
        const read = async (): Promise<WorktreeNote> => {
            const { path, baseCommit } = worktree;

            try {
                const changes = await readWorktreeChanges(worktree, signal);

                return { path, baseCommit, changes: describeWorktreeChanges(changes) };
            } catch (error) {
                return { path, baseCommit, error: message(error) };
            }
        };
        const previous = this.describing.get(run.id) ?? Promise.resolve();
        const described = Promise.all([read(), previous]).then(([note]) => {
            if (this.describing.get(run.id) === described) {
                this.describing.delete(run.id);
            }

            if (!this.shuttingDown) {
                this.notify(run, { ...notice, worktree: note });
            }
        });

        this.describing.set(run.id, described);
    }

    // Queries

    subscribe(listener: ManagerListener): () => void {
        this.listeners.add(listener);

        return () => {
            this.listeners.delete(listener);
        };
    }

    /** Read every run of this session tree from its file; restored runs are not live. */
    restore(): void {
        for (const entry of this.ctx.sessionManager.getEntries()) {
            if (entry.type !== "custom" || entry.customType !== RUN_ENTRY_TYPE) {
                continue;
            }

            const data = entry.data as Partial<SpawnEntryData> | undefined;

            if (
                typeof data?.runId !== "string" ||
                typeof data.sessionFile !== "string" ||
                typeof data.parentSessionId !== "string" ||
                this.runs.has(data.runId)
            ) {
                continue;
            }

            const run = Run.restore(
                {
                    id: data.runId,
                    file: data.sessionFile,
                    spawnEntryId: entry.id,
                    parentSessionId: data.parentSessionId,
                    readOnly: data.parentSessionId !== this.sessionId,
                },
                this,
            );

            this.runs.set(run.id, run);
            this.countInlineName(run);
        }
    }

    /** Runs whose `subagent_start` is on the active branch, in start order. */
    branchRuns(): Run[] {
        return this.runsByBranch().here;
    }

    /** Runs started on other branches; the inspector lists them so a report can be copied over. */
    otherBranchRuns(): Run[] {
        return this.runsByBranch().elsewhere;
    }

    /**
     * Both lists and the archive state from one walk of the active branch, for views that redraw on
     * every frame. Archived runs stay in the lists; the views leave them out or fold them.
     */
    runsByBranch(): BranchRuns {
        const { ids, archive } = this.readBranch();
        const here: Run[] = [];
        const elsewhere: Run[] = [];
        const archived: Run[] = [];

        for (const run of this.runs.values()) {
            (ids.has(run.spawnEntryId) ? here : elsewhere).push(run);

            if (archive.has(run.id)) {
                archived.push(run);
            }
        }

        return { here, elsewhere, archive, archived };
    }

    isOnBranch(run: Run): boolean {
        return this.ctx.sessionManager.getBranch().some((entry) => entry.id === run.spawnEntryId);
    }

    /** Who archived the run on the active branch, or `undefined` when it is not archived. */
    archivedBy(run: Run): ArchiveActor | undefined {
        return this.readBranch().archive.get(run.id);
    }

    /**
     * Whether the notice of the run's last ended turn still waits: for Git, in the queue, sent but
     * not yet in the session, or for its branch. A turn that owes no notice never waits.
     */
    reportPending(run: Run): boolean {
        const endedAt = run.lastTurn?.endedAt;

        return (
            this.describing.has(run.id) ||
            this.hasDeferred(run) ||
            (endedAt !== undefined && this.notifier.holds(run.id, endedAt))
        );
    }

    /** Whether an ended turn of this run waits for its branch to become active. */
    hasDeferred(run: Run): boolean {
        return this.deferred.has(run.id);
    }

    /** The run with this ID on the active branch; the tools never reach runs on other branches. */
    branchRun(runId: string): Run {
        const run = this.runs.get(runId);

        if (run && this.isOnBranch(run)) {
            return run;
        }

        const known = this.branchRuns();
        // A model that read a name or title as the handle gets that run's ID spelled out, never aliased.
        const matches = known.filter(
            (other) => other.name === runId || other.snapshot?.title === runId,
        );
        const hint =
            matches.length === 1
                ? ` "${runId}" is a run ${matches[0]!.name === runId ? "name" : "title"}, not an ID; pass ${matches[0]!.id}.`
                : "";

        throw new Error(
            `No subagent run "${runId}" on the current branch.${hint}` +
                (known.length > 0
                    ? ` Runs here: ${known.map((other) => other.id).join(", ")}.`
                    : " There are no runs here."),
        );
    }

    // Operations

    async start(
        params: StartParams,
        ctx: ExtensionContext,
        options: ProgressOptions = {},
    ): Promise<Run> {
        this.assertActive();

        const defaultLimit = await this.requestLimit(ctx);
        const autoOnly = params.agent === undefined && (await this.autoOnly(ctx));
        const problem = agentSettingsProblem(params) ?? autoOnlyProblem(params, autoOnly);

        if (problem) {
            throw new Error(problem);
        }

        const definition = this.resolveDefinition(params.agent);
        const taskTools = params.tools ?? definition?.tools;
        const toolsSource: ValueSource =
            params.tools !== undefined
                ? "call"
                : definition?.tools !== undefined
                  ? "definition"
                  : "settings";
        const maxRequests = definition?.maxRequests ?? defaultLimit;
        const isolation = params.isolation ?? definition?.isolation ?? "shared";
        const isolationSource: ValueSource =
            params.isolation !== undefined
                ? "call"
                : definition?.isolation !== undefined
                  ? "definition"
                  : "default";
        const explicitThinking = params.thinking ?? definition?.thinking;
        const model = await this.resolveModel(params, definition, ctx, {
            tools: taskTools,
            isolation,
            autoOnly,
            options,
        });
        const thinking = model.thinking ?? explicitThinking ?? ctx.thinkingLevel;
        const thinkingSource: ValueSource =
            params.thinking !== undefined
                ? "call"
                : definition?.thinking !== undefined
                  ? "definition"
                  : model.thinking !== undefined
                    ? "auto"
                    : ctx.thinkingLevel !== undefined
                      ? "parent"
                      : "settings";

        this.assertActive();

        const runId = this.reserveRunId();
        const name = definition?.name ?? `run-${++this.inlineCount}`;
        const title = typeof params.title === "string" ? displayLine(params.title) : undefined;
        const file = runSessionFile(this.sessionId, runId, this.agentDir);
        let worktree: CreatedWorktree | undefined;
        let fileCreated = false;
        let live: LiveSession | undefined;

        // Everything before the spawn entry is undone on failure; nothing refers to it yet.
        const undo = async (error: unknown): Promise<never> => {
            const problems: string[] = [];

            if (live) {
                await live.close();
            }

            if (fileCreated) {
                try {
                    rmSync(file, { force: true });
                } catch (removeError) {
                    problems.push(
                        `The run file ${file} could not be removed: ${message(removeError)}`,
                    );
                }
            }

            if (worktree) {
                try {
                    await removeRunWorktree(worktree.repoRoot, worktree.path);
                } catch (removeError) {
                    problems.push(
                        `The worktree ${worktree.path} could not be removed: ${message(removeError)}`,
                    );
                }
            }

            this.reservedIds.delete(runId);

            throw new Error([message(error), ...problems].join("\n"), { cause: error });
        };

        let cwd = ctx.cwd;
        let spawnEntryId: string;
        const sink = new SessionSink();
        let skills: RunSkill[] = [];

        try {
            if (isolation === "worktree") {
                options.onProgress?.("Creating the worktree");
                worktree = await createRunWorktree(
                    ctx.cwd,
                    runWorktreePath(this.sessionId, runId, this.agentDir),
                    options.signal,
                );
                cwd = worktree.cwd;
            }

            live = await startRunSession({
                cwd,
                agentDir: this.agentDir,
                projectTrusted: ctx.isProjectTrusted(),
                modelRuntime: this.modelRuntime,
                appendSystemPrompt: (available) => {
                    skills = readSkills(definition?.skills ?? [], available);

                    return runPrompt(definition?.body, skills);
                },
                model: model.ref,
                thinkingLevel: thinking,
                // An explicit selection is the allowlist; otherwise `+report` keeps the run's own
                // defaultTools selection and adds the protocol tool to it.
                tools: taskTools
                    ? [...new Set([...taskTools, REPORT_TOOL_NAME])]
                    : [`+${REPORT_TOOL_NAME}`],
                check: taskTools ?? "default",
                extensionTools: this.extensionTools(),
                reason: "startup",
                theme: ctx.ui.theme,
                openSessionManager: () => {
                    const manager = createRunFile(file, {
                        runId,
                        cwd,
                        parentSessionFile: this.ctx.sessionManager.getSessionFile(),
                    });

                    fileCreated = true;

                    return manager;
                },
                sink,
                signal: options.signal,
                onProgress: options.onProgress,
            });

            this.assertActive();
            this.pi.appendEntry<SpawnEntryData>(RUN_ENTRY_TYPE, {
                runId,
                sessionFile: file,
                parentSessionId: this.sessionId,
            });
            spawnEntryId = this.findSpawnEntryId(runId);
        } catch (error) {
            return undo(error);
        }

        const session = live.session;
        const snapshot: RunSnapshot = {
            runId,
            name,
            ...(title ? { title } : {}),
            ...(definition
                ? {
                      definition: {
                          name: definition.name,
                          body: definition.body,
                          file: definition.file,
                      },
                  }
                : {}),
            ...(skills.length > 0 ? { skills } : {}),
            task: params.task,
            model: formatModelRef(session.model ?? model.ref),
            ...(model.auto ? { autoModel: model.auto } : {}),
            thinking: session.thinkingLevel,
            // An MCP name in an allowlist would hide the run's other MCP tools when it reopens,
            // and the default selection never names one.
            tools: taskTools
                ? [...new Set([...taskTools, REPORT_TOOL_NAME])]
                : session.getActiveToolNames().filter((tool) => !tool.startsWith("mcp__")),
            sources: {
                model: model.source,
                thinking: thinkingSource,
                tools: toolsSource,
                isolation: isolationSource,
            },
            ...(maxRequests === undefined ? {} : { maxRequests }),
            isolation,
            cwd,
            ...(worktree
                ? {
                      worktree: {
                          repoRoot: worktree.repoRoot,
                          path: worktree.path,
                          baseCommit: worktree.baseCommit,
                      },
                  }
                : {}),
            parentSessionId: this.sessionId,
            parentSessionFile: this.ctx.sessionManager.getSessionFile(),
            spawnEntryId,
            createdAt: new Date().toISOString(),
        };

        const identity = {
            id: runId,
            file,
            spawnEntryId: snapshot.spawnEntryId,
            parentSessionId: this.sessionId,
            readOnly: false,
        };

        try {
            session.sessionManager.appendCustomEntry(RUN_ENTRY_TYPE, snapshot);
        } catch (error) {
            // The spawn entry exists already, so the run stays listed, as failed, with this error.
            await live.close();
            this.runs.set(runId, Run.restore(identity, this));
            this.reservedIds.delete(runId);
            this.emit("state", this.runs.get(runId));

            throw new Error(`Run ${runId} could not record its snapshot: ${message(error)}`, {
                cause: error,
            });
        }

        const run = Run.started(identity, snapshot, live, sink, this);

        this.runs.set(runId, run);
        this.reservedIds.delete(runId);
        this.emit("state", run);

        try {
            await run.startTask(params.task);
        } catch (error) {
            throw new Error(
                `Run ${runId} could not start its task: ${message(error)}\n` +
                    "The run is kept as failed; continue it with subagent_send once the cause is fixed.",
                { cause: error },
            );
        }

        return run;
    }

    /** A message to an archived run archives it no more, once the run has accepted the message. */
    async send(
        run: Run,
        text: string,
        from: ArchiveActor,
        options: ProgressOptions = {},
    ): Promise<SendOutcome> {
        this.assertActive();

        const outcome = await run.send(text, from, options);

        if (!this.shuttingDown && this.archivedBy(run) !== undefined) {
            this.setArchived([run], false, from);
        }

        return outcome;
    }

    /** Hide settled runs from the run lists, in one entry. The caller checks the runs. */
    archive(runs: readonly Run[], by: ArchiveActor): void {
        this.assertActive();
        this.setArchived(runs, true, by);
    }

    /**
     * Remove the unchanged worktrees of runs that were just archived. One at a time: the runs can
     * share a repository, and Git locks its worktree list.
     */
    async releaseWorktrees(
        runs: readonly Run[],
    ): Promise<{ run: Run; release: WorktreeRelease }[]> {
        const released: { run: Run; release: WorktreeRelease }[] = [];

        for (const run of runs) {
            let release: WorktreeRelease | undefined;

            try {
                release = await run.releaseWorktree();
            } catch (error) {
                release = { removed: false, kept: message(error) };
            }

            if (release) {
                released.push({ run, release });
            }
        }

        return released;
    }

    /** Show archived runs in the run lists again, in one entry. */
    unarchive(runs: readonly Run[], by: ArchiveActor): void {
        this.assertActive();
        this.setArchived(runs, false, by);
    }

    async stop(run: Run, by: StopSource): Promise<boolean> {
        this.assertActive();

        return run.stop(by);
    }

    /**
     * Copy the last turn of a run on another branch to the active branch as a custom message. It
     * does not trigger a turn: while the main agent works, Pi holds it until the turn ends.
     */
    copyReport(run: Run): void {
        if (this.isOnBranch(run)) {
            throw new Error(
                `Run ${run.id} is on this branch; its turns reach the main agent already.`,
            );
        }

        if (!run.lastTurn) {
            throw new Error(`Run ${run.id} has no ended turn to copy.`);
        }

        const { content, details } = buildRunNotification([
            {
                runId: run.id,
                name: run.name,
                title: run.snapshot?.title,
                record: run.lastTurn,
                copied: true,
            },
        ]);

        this.pi.sendMessage({ customType: RUN_NOTIFICATION_TYPE, content, display: true, details });
    }

    /**
     * Leaving a branch with running runs asks once whether to stop them. Without a UI they keep
     * running. A navigation that goes ahead holds every notification until it ends.
     */
    async beforeTree(
        event: SessionBeforeTreeEvent,
        ctx: ExtensionContext,
    ): Promise<SessionBeforeTreeResult | undefined> {
        const running = this.runsLeaving(event.preparation, ctx);
        let stopping = false;

        if (running.length > 0 && ctx.hasUI) {
            const keep = "Keep them running";
            const stop = "Stop them";
            const choice = await ctx.ui.select(
                `${running.length} subagent run${running.length === 1 ? " is" : "s are"} still ` +
                    `running on the branch you are leaving: ${running.map((run) => run.title).join(", ")}.`,
                [keep, stop],
                { signal: event.signal },
            );

            if (choice === undefined) {
                return { cancel: true };
            }

            stopping = choice === stop;
        }

        this.holdNotifications(event.signal);

        if (stopping) {
            await Promise.all(running.map((run) => run.stop("branch")));
        }

        return undefined;
    }

    /** After navigation: send what waited for the branch that is now active. */
    afterTree(): void {
        for (const [runId, notices] of this.deferred) {
            const run = this.runs.get(runId);

            if (run && this.isOnBranch(run)) {
                for (const notice of notices) {
                    this.notifier.push(notice);
                }

                this.deferred.delete(runId);
            }
        }

        this.notifier.resume();
        this.emit("state", undefined);
    }

    /**
     * Called when the main agent starts a turn. A navigation that another extension cancelled, or
     * that failed, ends without `session_tree`, and its held notices must not wait forever.
     */
    resumeNotifications(): void {
        this.notifier.resume();
    }

    /** Called when a run of the main agent settles, to confirm the notices sent to it. */
    mainAgentSettled(aborted: boolean): void {
        this.notifier.settled(aborted);
    }

    /**
     * Stop notifying, interrupt running runs, then shut down every live session, idle ones included,
     * so the built-ins close their connections before the sessions are disposed.
     */
    async shutdown(): Promise<void> {
        this.shuttingDown = true;
        this.lifetime.abort();
        this.notifier.dispose();
        this.deferred.clear();

        await Promise.all(
            [...this.runs.values()].map(async (run) => {
                try {
                    await run.stop("shutdown");
                } catch (error) {
                    console.error(`Stopping subagent run ${run.id} failed: ${message(error)}`);
                }

                try {
                    await run.close();
                } catch (error) {
                    console.error(`Closing subagent run ${run.id} failed: ${message(error)}`);
                }
            }),
        );

        this.listeners.clear();
    }

    /**
     * The IDs of the entries on the active branch, and the archive state that its archive entries
     * leave: the last entry that names a run decides. An entry may name a run of another branch.
     */
    private readBranch(): { ids: Set<string>; archive: Map<string, ArchiveActor> } {
        const ids = new Set<string>();
        const archive = new Map<string, ArchiveActor>();

        for (const entry of this.ctx.sessionManager.getBranch()) {
            ids.add(entry.id);

            if (entry.type !== "custom" || entry.customType !== ARCHIVE_ENTRY_TYPE) {
                continue;
            }

            const data = entry.data as Partial<ArchiveEntryData> | undefined;

            if (
                !Array.isArray(data?.runIds) ||
                !data.runIds.every((runId) => typeof runId === "string") ||
                typeof data.archived !== "boolean" ||
                (data.by !== "main-agent" && data.by !== "user")
            ) {
                continue;
            }

            for (const runId of data.runIds) {
                if (data.archived) {
                    archive.set(runId, data.by);
                } else {
                    archive.delete(runId);
                }
            }
        }

        return { ids, archive };
    }

    private setArchived(runs: readonly Run[], archived: boolean, by: ArchiveActor): void {
        if (runs.length === 0) {
            return;
        }

        this.pi.appendEntry<ArchiveEntryData>(ARCHIVE_ENTRY_TYPE, {
            runIds: runs.map((run) => run.id),
            archived,
            by,
        });
        this.emit("state", undefined);
    }

    private assertActive(): void {
        if (this.shuttingDown) {
            throw new Error("The parent session is shutting down.");
        }
    }

    /** Keep an ended turn of a run on another branch until that branch is active again. */
    private defer(notice: RunNotice): void {
        this.deferred.set(notice.runId, [...(this.deferred.get(notice.runId) ?? []), notice]);
        this.emit("state", this.runs.get(notice.runId));
    }

    /**
     * Notices wait while the session tree changes: sent then, one could land on the branch being
     * left, or start a turn of the main agent during the navigation. Pi emits `session_tree` only
     * after a completed navigation, so an aborted one releases them through its signal.
     */
    private holdNotifications(signal: AbortSignal): void {
        this.notifier.pause();
        signal.addEventListener("abort", () => this.notifier.resume(), { once: true });
    }

    /** Running runs whose spawn entry is on the part of the branch that the navigation leaves. */
    private runsLeaving(
        preparation: SessionBeforeTreeEvent["preparation"],
        ctx: ExtensionContext,
    ): Run[] {
        const { oldLeafId, commonAncestorId } = preparation;

        if (!oldLeafId) {
            return [];
        }

        const path = ctx.sessionManager.getBranch(oldLeafId);
        const start = commonAncestorId
            ? path.findIndex((entry) => entry.id === commonAncestorId) + 1
            : 0;
        const leaving = new Set(path.slice(start).map((entry) => entry.id));

        return [...this.runs.values()].filter(
            (run) => run.state === "running" && leaving.has(run.spawnEntryId),
        );
    }

    private emit(change: RunChange, run: Run | undefined): void {
        for (const listener of this.listeners) {
            listener(change, run);
        }
    }

    private resolveDefinition(agent: string | undefined): AgentDefinition | undefined {
        if (agent === undefined) {
            return undefined;
        }

        const definition = this.definitions.find((candidate) => candidate.name === agent);

        if (!definition) {
            const names = this.definitions.map((candidate) => candidate.name);

            throw new Error(
                `No subagent definition named "${agent}".` +
                    (names.length > 0 ? ` Loaded: ${names.join(", ")}.` : " None are loaded."),
            );
        }

        return definition;
    }

    /**
     * Replace the start values of the loaded definition that `previousFile` held, after the
     * settings panel edited it. Its name and description stay as loaded: the roster in the main
     * agent's prompt and the `agent` enum list them, and both stay fixed for the session.
     */
    applyDefinitionEdit(previousFile: string, edited: AgentDefinition): void {
        const index = this.definitions.findIndex((definition) => definition.file === previousFile);

        if (index === -1) {
            return;
        }

        const loaded = this.definitions[index]!;

        this.definitions[index] = {
            ...edited,
            name: loaded.name,
            description: loaded.description,
        };
    }

    /**
     * Requested models must be in the subagent allowlist. The parent's own current model is used
     * as it is, since Pi lets a session's default model sit outside its scope.
     */
    private async resolveModel(
        params: StartParams,
        definition: AgentDefinition | undefined,
        ctx: ExtensionContext,
        run: {
            tools?: readonly string[];
            isolation: Isolation;
            autoOnly: boolean;
            options: ProgressOptions;
        },
    ): Promise<{
        ref: { provider: string; id: string };
        source: ValueSource;
        auto?: AutoModelChoice;
        /** The thinking level selected together with the auto model. */
        thinking?: ThinkingLevel;
    }> {
        const requested =
            params.model ?? definition?.model ?? (run.autoOnly ? AUTO_MODEL : undefined);

        if (requested === undefined) {
            if (!ctx.model) {
                throw new Error("The main agent has no current model for the run to inherit.");
            }

            return { ref: { provider: ctx.model.provider, id: ctx.model.id }, source: "parent" };
        }

        const source: ValueSource =
            params.model !== undefined
                ? "call"
                : definition?.model !== undefined
                  ? "definition"
                  : "settings";
        if (
            requested === AUTO_MODEL &&
            (params.thinking !== undefined || definition?.thinking !== undefined)
        ) {
            throw new Error(
                "Model auto chooses both the model and thinking level; leave out thinking.",
            );
        }

        const selection = await this.modelSelection(ctx);

        if (requested === AUTO_MODEL) {
            run.options.onProgress?.("Choosing a model and thinking level");

            const { ref, choice, thinking } = await chooseAutoModel({
                ctx,
                settings: await this.autoModelSettings(ctx),
                models: allowedModels(ctx, selection),
                task: params.task,
                definition,
                tools: run.tools,
                isolation: run.isolation,
                signal: run.options.signal,
            });

            return { ref, source, auto: choice, ...(thinking ? { thinking } : {}) };
        }

        const ref = parseModelRef(requested);

        if (!ref) {
            throw new Error(`Invalid model "${requested}": use provider/id.`);
        }

        const allowed = allowedModelRefs(ctx, selection);

        if (!allowed.includes(requested)) {
            throw new Error(
                `The model ${requested} is not in the allowed set` +
                    (allowed.length > 0
                        ? `: ${allowed.join(", ")}.`
                        : "; no models are available."),
            );
        }

        return { ref, source };
    }

    private reserveRunId(): string {
        for (;;) {
            const id = randomBytes(4).toString("hex");

            if (
                !this.runs.has(id) &&
                !this.reservedIds.has(id) &&
                !existsSync(runSessionFile(this.sessionId, id, this.agentDir))
            ) {
                this.reservedIds.add(id);

                return id;
            }
        }
    }

    /** Inherited runs count too, so a new inline run never shares a name with one in the list. */
    private countInlineName(run: Run): void {
        const match = /^run-(\d+)$/.exec(run.name);

        if (match) {
            this.inlineCount = Math.max(this.inlineCount, Number(match[1]));
        }
    }

    /** `pi.appendEntry()` returns nothing, so the new entry is found by its run ID. */
    private findSpawnEntryId(runId: string): string {
        const entries = this.ctx.sessionManager.getEntries();

        for (let index = entries.length - 1; index >= 0; index--) {
            const entry = entries[index]!;

            if (
                entry.type === "custom" &&
                entry.customType === RUN_ENTRY_TYPE &&
                (entry.data as Partial<SpawnEntryData> | undefined)?.runId === runId
            ) {
                return entry.id;
            }
        }

        throw new Error(`The spawn entry of run ${runId} is missing from the parent session.`);
    }
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
