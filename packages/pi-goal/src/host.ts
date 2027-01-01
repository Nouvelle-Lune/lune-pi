/**
 * Owns the goal and the wakeup of one session and ties them to Pi's run lifecycle.
 *
 * One rule drives it: while a goal is active, every stop must be explained. When a run ends, the
 * agent has finished the goal, said that it needs the user, or said that it is waiting. Otherwise
 * the run continues.
 */
import type {
    AgentBeforeSettleEvent,
    AgentBeforeSettleEventResult,
    AgentSettledEvent,
    ContextEvent,
    ContextEventResult,
    CustomMessageEntryDraft,
    ExtensionAPI,
    ExtensionContext,
    InputEvent,
    MessageEndEvent,
    SessionCompactFailedEvent,
    SessionStartEvent,
    ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { StartGate } from "@lune_99/pi-lune-extensions-core/delivery";

import { decideAtSettle } from "./decision.ts";
import {
    activateGoal,
    createGoal,
    finishGoal,
    pauseGoal,
    readGoal,
    readPreviousObjective,
    reviseGoal,
    stopGoal,
    type Goal,
    type GoalPause,
    type GoalStop,
} from "./goal.ts";
import { LoopGuard, type LoopCounts } from "./loop-guard.ts";
import { tellsVoices } from "./lune-theme.ts";
import { NOTE_MESSAGE, type NoteDetails } from "./note.ts";
import {
    ensureObjective,
    hasObjective,
    OBJECTIVE_MESSAGE,
    objectiveMessage,
    readObjectiveDetails,
    restorePositions,
} from "./objective.ts";
import {
    clearedNotice,
    continuationText,
    goalReplies,
    pausedNotice,
    restartText,
    stalledNotice,
    standaloneWakeupNotice,
    wakeupReplies,
    wakeupText,
    type RestartReason,
} from "./prompts.ts";
import { GOAL_ENTRY, LOOP_ENTRY, WAKEUP_ENTRY } from "./session-entries.ts";
import type { GoalSettingsView } from "./settings.ts";
import { describePause, isFailure } from "./status.ts";
import { formatClock, minutesToMs } from "./time.ts";
import type { CallRecord } from "./tools/tool-view.ts";
import { TypedMessages } from "./typed-messages.ts";
import { WakeupTimer } from "./wakeup-timer.ts";
import {
    createWakeup,
    readWakeups,
    type ClosedWakeup,
    type Wakeup,
    type WakeupEntry,
    type WakeupOutcome,
} from "./wakeup.ts";

export const GOAL_TOOL = "goal";
export const WAKEUP_TOOL = "wakeup";

/** How long Pi may take to begin a run that this package asked for from an idle session. */
const LAUNCH_LIMIT_MS = 5_000;

/** How often an abort is looked at again while Pi stays busy after it. */
const ABORT_RECHECK_MS = 200;

/** Pi modes whose process exits when the prompt has been answered. */
const ONE_SHOT_MODES: ReadonlySet<string> = new Set(["print", "json"]);

export interface ToolReply {
    ok: boolean;
    text: string;
    /** Ends the run without another model call. */
    endsRun?: boolean;
    /** What the call did, for showing it. */
    record?: CallRecord;
}

export interface SetWakeupRequest {
    delayMinutes: number;
    message: string;
    wait: boolean;
    replace: boolean;
}

interface Session {
    ctx: ExtensionContext;
    settings: GoalSettingsView;
}

export class GoalHost {
    private readonly pi: ExtensionAPI;
    private readonly guard: LoopGuard;
    private readonly gate: StartGate;
    private readonly timer = new WakeupTimer();
    private readonly typed = new TypedMessages();

    private session: Session | undefined;
    private currentGoal: Goal | undefined;
    private pendingWakeup: Wakeup | undefined;
    private lastClosedWakeup: ClosedWakeup | undefined;

    /** The agent's last action, when it explains the stop that follows. */
    private declaration: GoalStop | undefined;
    private runActive = false;
    private lastError: string | undefined;

    /** Revision that a model request has already carried. */
    private seenObjective: string | undefined;
    /** Revision that is queued in Pi and stored at the end of the turn. */
    private storingObjective: string | undefined;
    /** Revision that the agent made, so its call has shown the change. */
    private toldByCall: string | undefined;

    /** The goal started or changed during a run whose last decision may already be over. */
    private joining: RestartReason | undefined;
    /** A run to start from idle. */
    private restart: RestartReason | undefined;
    private launchDeadline: number | undefined;

    /** Tells of a pause that stopped a run, once the run's last message is stored. */
    private pauseUntold: (() => void) | undefined;
    /** `/goal pause` aborted the run, which has not settled yet. */
    private stoppingRun = false;
    /** A run was aborted, and it is not yet known whether by the user or by `/compact`. */
    private abortUndecided = false;
    /** `/compact` interrupted a run of the goal, which goes on after the compaction. */
    private interruptedByCompaction = false;
    private holds: (() => void)[] = [];
    private readonly watchers = new Set<() => void>();

    constructor(pi: ExtensionAPI) {
        this.pi = pi;
        this.guard = new LoopGuard((counts) => pi.appendEntry<LoopCounts>(LOOP_ENTRY, counts));
        this.gate = new StartGate(pi, {
            wanted: () =>
                this.restart !== undefined ||
                this.launchDeadline !== undefined ||
                this.dueWakeup(Date.now()) !== undefined,
            ready: () => this.readyToStart(),
            open: () => this.startFromIdle(),
        });
    }

    // ---- What commands and tools read ----

    get goal(): Goal | undefined {
        return this.currentGoal;
    }

    get wakeup(): Wakeup | undefined {
        return this.pendingWakeup;
    }

    get counts(): LoopCounts {
        return this.guard.counts;
    }

    get automaticRunLimit(): number {
        return this.requireSession().settings.get("automaticRunLimit");
    }

    /** A run is going on or being prepared. A compaction alone does not count. */
    get isRunning(): boolean {
        const started = this.runActive || this.launchDeadline !== undefined;
        return started && !this.requireSession().ctx.isIdle();
    }

    /** Calls back whenever the goal or the wakeup may have changed. */
    watch(watcher: () => void): () => void {
        this.watchers.add(watcher);
        return () => this.watchers.delete(watcher);
    }

    // ---- Session lifecycle ----

    attach(ctx: ExtensionContext, settings: GoalSettingsView, reason: SessionStartEvent["reason"]) {
        this.detach();
        const entries = ctx.sessionManager.getEntries();
        this.session = { ctx, settings };
        this.guard.restore(entries);
        this.currentGoal = readGoal(ctx.sessionManager.getBranch());
        const wakeups = readWakeups(entries);
        this.pendingWakeup = wakeups.pending;
        this.lastClosedWakeup = wakeups.lastClosed;

        if (reason !== "reload") this.settleReopened(reason);
        if (this.pendingWakeup) this.armWakeup(this.pendingWakeup);
        if (this.activeGoal && !this.activeGoal.stop) this.requestRestart("reloaded");
        this.changed();
    }

    dispose(): void {
        this.detach();
        this.gate.dispose();
    }

    private detach(): void {
        this.gate.close();
        this.timer.clear();
        this.typed.clear();
        this.clearRunState();
        this.runActive = false;
        this.stoppingRun = false;
        this.lastError = undefined;
        this.seenObjective = undefined;
        this.storingObjective = undefined;
        this.currentGoal = undefined;
        this.pendingWakeup = undefined;
        this.lastClosedWakeup = undefined;
        this.session = undefined;
        this.releaseHolds();
    }

    /** Nobody was here to see what the goal would do, so it waits for `/goal resume`. */
    private settleReopened(reason: SessionStartEvent["reason"]): void {
        const { ctx } = this.requireSession();
        if (this.activeGoal) this.pause({ cause: reason === "fork" ? "forked" : "reopened" });
        const wakeup = this.pendingWakeup;
        if (!wakeup) return;
        if (wakeup.goalId || wakeup.sessionId !== ctx.sessionManager.getSessionId()) {
            this.closeWakeup("cancelled");
        } else if (wakeup.dueAt <= Date.now()) {
            this.closeWakeup("missed");
            this.tell(
                `A wakeup was missed while Pi was closed. It was set for ${formatClock(wakeup.dueAt, Date.now())}: ${wakeup.message}`,
                "warning",
            );
        }
    }

    branchChanged(ctx: ExtensionContext): void {
        if (this.pendingWakeup?.goalId) this.closeWakeup("cancelled");
        this.clearRunState();
        this.typed.clear();
        this.seenObjective = undefined;
        this.currentGoal = readGoal(ctx.sessionManager.getBranch());
        if (this.activeGoal) this.pause({ cause: "moved" });
        this.gate.request();
        this.changed();
    }

    // ---- User commands ----

    setGoal(objective: string): void {
        this.requireSession();
        this.saveGoal(createGoal(objective, Date.now()));
        this.typed.clear();
        this.guard.reset();
        const standalone = this.pendingWakeup;
        if (standalone) {
            const now = Date.now();
            this.note(standaloneWakeupNotice(standalone, now), {
                title: `A wakeup is already set for ${formatClock(standalone.dueAt, now)}`,
                body: standalone.message,
                tone: "muted",
                event: {
                    kind: "wakeup-kept",
                    dueAt: standalone.dueAt,
                    message: standalone.message,
                },
            });
        }
        this.startOrJoin("set");
    }

    editGoal(goal: Goal, objective: string): void {
        this.saveGoal(reviseGoal(goal, objective));
        this.typed.clear();
        this.guard.reset();
        this.startOrJoin("edited");
    }

    resumeGoal(goal: Goal): void {
        this.saveGoal(activateGoal(goal));
        this.guard.reset();
        // A run that is stopping reads nothing more, so the next one starts with the message.
        if (this.isRunning && !this.stoppingRun)
            this.pi.sendMessage(restartMessage("resumed", goal), { triggerTurn: false });
        this.startOrJoin("resumed");
    }

    pauseByUser(): void {
        const { ctx } = this.requireSession();
        const running = this.isRunning;
        this.pause({ cause: "user" }, { afterRun: this.runActive });
        this.stoppingRun = this.runActive;
        if (running) ctx.abort();
    }

    clearGoal(goal: Goal): void {
        this.cancelGoalWakeup(goal);
        this.saveGoal(finishGoal(goal));
        this.clearRunState();
        this.note(clearedNotice, {
            title: "Goal ended",
            tone: "muted",
            event: { kind: "ended" },
        });
        this.releaseHolds();
    }

    cancelWakeup(): Wakeup | undefined {
        return this.closeWakeup("cancelled");
    }

    /** Resolves once the goal has stopped for good or needs the user, and Pi is idle. */
    untilStopped(): Promise<void> {
        return new Promise((resolve) => {
            this.holds.push(resolve);
            this.releaseHolds();
        });
    }

    // ---- Agent tools ----

    completeGoal(evidence: string[], ctx: ExtensionContext): ToolReply {
        const goal = this.activeGoal;
        if (!goal) return this.refuseGoalAction();
        if (ctx.hasPendingMessages()) return refuse(goalReplies.messageWaiting);
        const cancelled = this.cancelGoalWakeup(goal);
        this.saveGoal(finishGoal(goal, evidence));
        this.clearRunState();
        return { ok: true, text: goalReplies.completed(cancelled, Date.now()) };
    }

    reportBlocked(need: string): ToolReply {
        if (!this.activeGoal) return this.refuseGoalAction();
        this.declaration = { kind: "blocked", need };
        return { ok: true, text: goalReplies.blocked, endsRun: true };
    }

    reviseByAgent(objective: string, quote: string): ToolReply {
        const goal = this.activeGoal;
        if (!goal) return this.refuseGoalAction();
        if (!this.typed.contains(quote)) return refuse(goalReplies.quoteNotFound);
        const revised = reviseGoal(goal, objective);
        this.saveGoal(revised);
        this.typed.clear();
        this.toldByCall = revisionKey(revised);
        const { revision } = revised;
        return {
            ok: true,
            text: goalReplies.revised(revision),
            record: { change: { from: goal.objective, to: objective, revision } },
        };
    }

    setWakeup(request: SetWakeupRequest): ToolReply {
        const { ctx, settings } = this.requireSession();
        const { minDelayMinutes: min, maxDelayMinutes: max } = settings.snapshot();
        const limit = this.automaticRunLimit;
        const goal = this.activeGoal;
        const previous = this.pendingWakeup;
        const now = Date.now();

        if (request.delayMinutes < min || request.delayMinutes > max)
            return refuse(wakeupReplies.delayOutOfRange(min, max));
        if (!goal && ONE_SHOT_MODES.has(ctx.mode)) return refuse(wakeupReplies.oneShotSession);
        if (this.guard.counts.automaticRuns >= limit)
            return refuse(wakeupReplies.limitReached(limit));
        if (goal && previous && previous.goalId === undefined && !request.replace)
            return refuse(wakeupReplies.wouldReplaceStandalone(previous, now));

        this.closeWakeup("replaced");
        const wakeup = createWakeup({
            sessionId: ctx.sessionManager.getSessionId(),
            ...(goal && { goalId: goal.id }),
            setAt: now,
            dueAt: now + minutesToMs(request.delayMinutes),
            message: request.message,
        });
        this.pendingWakeup = wakeup;
        this.pi.appendEntry<WakeupEntry>(WAKEUP_ENTRY, { kind: "set", wakeup });
        this.armWakeup(wakeup);
        this.declaration = request.wait ? { kind: "waiting" } : undefined;
        this.changed();
        return {
            ok: true,
            text: wakeupReplies.set(wakeup, { wait: request.wait, replaced: previous }, now),
            endsRun: request.wait,
            record: { wakeup, waiting: request.wait },
        };
    }

    waitForWakeup(): ToolReply {
        const { ctx } = this.requireSession();
        if (!this.activeGoal && ONE_SHOT_MODES.has(ctx.mode))
            return refuse(wakeupReplies.oneShotSession);
        const wakeup = this.pendingWakeup;
        if (!wakeup) return this.refuseWithoutWakeup("wait");
        this.declaration = { kind: "waiting" };
        return {
            ok: true,
            text: wakeupReplies.waiting(wakeup, Date.now()),
            endsRun: true,
            record: { wakeup, waiting: true },
        };
    }

    cancelWakeupByAgent(): ToolReply {
        const wakeup = this.closeWakeup("cancelled");
        if (!wakeup) return this.refuseWithoutWakeup("cancel");
        this.declaration = undefined;
        return {
            ok: true,
            text: wakeupReplies.cancelled(wakeup, Date.now()),
            record: { wakeup },
        };
    }

    // ---- Pi events ----

    input(event: InputEvent): void {
        if (!this.session || event.source === "extension") return;
        this.typed.record(event.text);
        this.guard.reset();
    }

    beforeAgentStart(): void {
        if (!this.session) return;
        // Another run began, so the abort cannot have been `/compact`.
        if (this.abortUndecided) this.pause({ cause: "aborted" });
        this.runActive = true;
        this.restart = undefined;
        this.interruptedByCompaction = false;
        this.declaration = undefined;
        this.lastError = undefined;
        this.guard.startRound();
        if (this.activeGoal?.stop) this.saveGoal(activateGoal(this.activeGoal));
        this.changed();
    }

    agentStart(): void {
        this.launchDeadline = undefined;
    }

    turnStart(): void {
        if (this.declaration && this.toldSinceLastReply()) this.declaration = undefined;
    }

    turnEnd(): void {
        // Pi stores the queued copy right after this event.
        this.storingObjective = undefined;
    }

    messageEnd({ message }: MessageEndEvent): void {
        if (message.role === "assistant") {
            this.lastError = message.stopReason === "error" ? message.errorMessage : undefined;
            if (message.content.some((part) => part.type === "toolCall"))
                this.declaration = undefined;
        } else if (message.role === "user") {
            this.declaration = undefined;
        } else if (message.role === "custom" && message.customType !== OBJECTIVE_MESSAGE) {
            this.declaration = undefined;
        }
    }

    toolResult(event: ToolResultEvent): void {
        if (event.toolName === GOAL_TOOL || event.toolName === WAKEUP_TOOL) return;
        this.guard.recordCall(event);
    }

    context(event: ContextEvent): ContextEventResult | undefined {
        // Copies of a paused, finished or older goal keep their place too, for the prompt cache.
        const messages = restorePositions(event.messages);
        const goal = this.activeGoal;
        if (!goal) return messages === event.messages ? undefined : { messages };

        const key = revisionKey(goal);
        const placed = ensureObjective(messages, goal, Date.now());
        this.seenObjective = key;
        this.joining = undefined;
        if (placed.added && this.storingObjective !== key) {
            this.storingObjective = key;
            this.pi.sendMessage(this.newObjectiveMessage(goal, placed.added.after), {
                triggerTurn: false,
            });
        }
        return placed.messages === event.messages ? undefined : { messages: placed.messages };
    }

    beforeSettle(event: AgentBeforeSettleEvent): AgentBeforeSettleEventResult | undefined {
        if (!this.session || event.outcome === "aborted") return undefined;
        const now = Date.now();
        const goal = this.activeGoal;
        const runFailed = event.outcome === "error";
        const declaration = this.declaration;
        const objectiveUnseen = goal !== undefined && this.seenObjective !== revisionKey(goal);
        if (goal && !runFailed && !event.continue && !objectiveUnseen)
            this.guard.endRound(declaration !== undefined);
        const limit = this.reachedLimit();

        const decision = decideAtSettle({
            runFailed,
            alreadyContinuing: event.continue,
            wakeupDue: this.dueWakeup(now) !== undefined,
            goalActive: goal !== undefined,
            explained: declaration !== undefined,
            objectiveUnseen,
            limitReached: limit !== undefined,
        });
        this.joining = undefined;

        const continueWith = (...messages: ReturnType<typeof noteMessage>[]) => {
            this.declaration = undefined;
            const missing = goal && !hasObjective(event.context.contextMessages, goal);
            const drafts = [...(missing ? [this.newObjectiveMessage(goal)] : []), ...messages];
            return {
                entries: [...event.entries, ...drafts.map(toDraft)],
                continue: true,
            };
        };

        switch (decision) {
            case "fail":
                if (goal) this.pause({ cause: "failed", ...detail(this.lastError) });
                return undefined;
            case "leave":
            case "none":
                return undefined;
            case "deliver-wakeup": {
                const wakeup = this.claimDueWakeup(now);
                return wakeup && continueWith(wakeupMessage(wakeup, now));
            }
            case "stay-quiet":
                if (goal && declaration) this.stop(goal, declaration);
                return undefined;
            case "introduce":
                return goal && hasObjective(event.context.contextMessages, goal)
                    ? continueWith(restartMessage("set", goal))
                    : continueWith();
            case "stall":
                if (goal && limit) this.stop(goal, { kind: "stalled", reason: limit });
                return undefined;
            case "continue": {
                if (!goal) return undefined;
                this.guard.recordAutomaticRun();
                const run = this.guard.counts.automaticRuns;
                const maximum = this.automaticRunLimit;
                return continueWith(
                    noteMessage(continuationText(this.pendingWakeup, now), {
                        title: "Goal continues",
                        body: `Automatic run ${run} of ${maximum}`,
                        tone: "muted",
                        event: {
                            kind: "continued",
                            run,
                            limit: maximum,
                            objective: goal.objective,
                        },
                    }),
                );
            }
        }
    }

    settled(event: AgentSettledEvent): void {
        if (!this.session) return;
        this.runActive = false;
        this.storingObjective = undefined;
        this.tellPause();
        const goal = this.activeGoal;
        const stopped = this.stoppingRun;
        this.stoppingRun = false;

        // The pause that stopped the run is told already. A goal that is active by now was set,
        // changed or resumed since, and starts below.
        if (event.aborted && !stopped) {
            if (goal) {
                this.abortUndecided = true;
                setTimeout(() => this.checkAbort());
            }
        } else if (goal && !goal.stop) {
            const reason = this.joining;
            this.joining = undefined;
            // Without a reason, Pi did not go on although the last decision asked for it.
            if (reason) this.requestRestart(reason);
            else this.pause({ cause: "refused", ...detail(this.lastError) });
        }
        this.storeObjectiveWhileIdle();
        this.gate.request();
        this.changed();
        this.releaseHolds();
    }

    manualCompactionStarted(): void {
        if (this.abortUndecided) this.interruptByCompaction();
    }

    manualCompactionEnded(): void {
        if (!this.session) return;
        if (this.abortUndecided) this.interruptByCompaction();
        this.storeObjectiveWhileIdle();
        this.goOnAfterCompaction();
    }

    manualCompactionFailed(event: SessionCompactFailedEvent): void {
        if (this.abortUndecided) this.interruptByCompaction();
        if (!this.interruptedByCompaction) return;
        if (event.aborted) this.pause({ cause: "aborted" });
        else this.goOnAfterCompaction();
    }

    // ---- Aborts ----

    /**
     * `/compact` aborts a running agent first, which looks the same as Esc. Pi then becomes busy
     * or reports a failed compaction before this task runs. Anything else pauses the goal.
     */
    private checkAbort(): void {
        if (!this.session || !this.abortUndecided) return;
        // Still busy: the events of `/compact` or of another run decide.
        if (!this.session.ctx.isIdle()) setTimeout(() => this.checkAbort(), ABORT_RECHECK_MS);
        else this.pause({ cause: "aborted" });
    }

    private interruptByCompaction(): void {
        this.abortUndecided = false;
        this.interruptedByCompaction = true;
    }

    private goOnAfterCompaction(): void {
        if (!this.interruptedByCompaction) return;
        this.interruptedByCompaction = false;
        this.requestRestart("compacted");
    }

    // ---- Goal state ----

    private get activeGoal(): Goal | undefined {
        return this.currentGoal?.state === "active" ? this.currentGoal : undefined;
    }

    private saveGoal(goal: Goal): void {
        this.tellPause();
        this.currentGoal = goal;
        this.pi.appendEntry<Goal>(GOAL_ENTRY, goal);
        this.changed();
    }

    private stop(goal: Goal, stop: GoalStop): void {
        this.saveGoal(stopGoal(goal, stop));
        if (stop.kind === "blocked") this.alert(`The goal needs you: ${stop.need}`, "warning");
        if (stop.kind === "stalled") {
            const { reason } = stop;
            this.note(stalledNotice(reason), {
                title: "Goal stalled",
                body: reason,
                tone: "warning",
                event: { kind: "stalled", reason },
            });
            this.alert(`The goal stopped: ${reason}. /goal resume continues it.`, "warning");
        }
    }

    private pause(pause: GoalPause, { afterRun = false } = {}): void {
        const goal = this.activeGoal;
        if (!goal) return;
        this.cancelGoalWakeup(goal);
        this.saveGoal(pauseGoal(goal, pause));
        this.clearRunState();
        const title = `Goal paused${describePause(pause)}`;
        this.pauseUntold = () =>
            this.note(pausedNotice, {
                title,
                body: pause.detail,
                tone: "warning",
                event: { kind: "paused", pause },
            });
        if (!afterRun) this.tellPause();
        if (isFailure(pause))
            this.alert([title, ...(pause.detail ? [pause.detail] : [])].join("\n"), "error");
        this.releaseHolds();
    }

    private tellPause(): void {
        const tell = this.pauseUntold;
        this.pauseUntold = undefined;
        tell?.();
    }

    private clearRunState(): void {
        this.pauseUntold = undefined;
        this.declaration = undefined;
        this.joining = undefined;
        this.restart = undefined;
        this.launchDeadline = undefined;
        this.abortUndecided = false;
        this.interruptedByCompaction = false;
    }

    /**
     * Whether another extension told the agent something after its last message. Pi sends no
     * `message_end` for what an extension adds at the end of a turn.
     */
    private toldSinceLastReply(): boolean {
        const branch = this.requireSession().ctx.sessionManager.getBranch();
        const lastReply = branch.findLastIndex(
            (entry) => entry.type === "message" && entry.message.role === "assistant",
        );
        return branch
            .slice(lastReply + 1)
            .some(
                (entry) =>
                    entry.type === "custom_message" && entry.customType !== OBJECTIVE_MESSAGE,
            );
    }

    private reachedLimit(): string | undefined {
        const { stalledRoundLimit, automaticRunLimit } = this.requireSession().settings.snapshot();
        const { stalledRounds, automaticRuns } = this.guard.counts;
        if (stalledRounds >= stalledRoundLimit) return `${stalledRounds} runs without progress`;
        if (automaticRuns >= automaticRunLimit)
            return `${automaticRuns} automatic runs since you last acted`;
        return undefined;
    }

    private refuseGoalAction(): ToolReply {
        return refuse(
            this.currentGoal?.state === "paused" ? goalReplies.paused : goalReplies.noGoal,
        );
    }

    // ---- Objective ----

    /** Pi stores a message at once while it is idle, without a model call. */
    private storeObjectiveWhileIdle(): void {
        const goal = this.activeGoal;
        const { ctx } = this.requireSession();
        if (!goal || hasObjective(ctx.sessionManager.buildSessionProjection().messages, goal))
            return;
        this.pi.sendMessage(this.newObjectiveMessage(goal), { triggerTurn: false });
    }

    private newObjectiveMessage(goal: Goal, after?: string) {
        const branch = this.requireSession().ctx.sessionManager.getBranch();
        const shownBefore = branch.some((entry) => {
            if (entry.type !== "custom_message" || entry.customType !== OBJECTIVE_MESSAGE)
                return false;
            const details = readObjectiveDetails(entry.details);
            return details?.goalId === goal.id && details.revision === goal.revision;
        });
        return objectiveMessage(goal, {
            display: !shownBefore,
            previous: readPreviousObjective(branch, goal),
            after,
            toldByCall: this.toldByCall === revisionKey(goal),
        });
    }

    // ---- Starting runs ----

    private startOrJoin(reason: RestartReason): void {
        if (this.isRunning) this.joining = reason;
        else this.requestRestart(reason);
    }

    private requestRestart(reason: RestartReason): void {
        this.restart = reason;
        this.gate.request();
    }

    private readyToStart(): boolean {
        const { ctx } = this.requireSession();
        if (this.abortUndecided || this.interruptedByCompaction || !ctx.isIdle()) return false;
        return Date.now() >= (this.launchDeadline ?? 0);
    }

    private startFromIdle(): void {
        const now = Date.now();
        if (this.launchDeadline !== undefined) {
            this.pause({ cause: "refused", detail: "Pi did not start the run." });
            this.gate.request();
            return;
        }

        const wakeup = this.claimDueWakeup(now);
        if (wakeup) {
            this.launch(wakeupMessage(wakeup, now));
            return;
        }

        const reason = this.restart;
        const goal = this.activeGoal;
        this.restart = undefined;
        if (!reason || !goal) return;
        const { ctx } = this.requireSession();
        const present = hasObjective(ctx.sessionManager.buildSessionProjection().messages, goal);
        if (!present && (reason === "set" || reason === "edited")) {
            this.launch(this.newObjectiveMessage(goal));
            return;
        }
        this.storeObjectiveWhileIdle();
        this.launch(restartMessage(reason, goal));
    }

    private launch(message: Parameters<ExtensionAPI["sendMessage"]>[0]): void {
        this.pi.sendMessage(message, { triggerTurn: true });
        if (!this.activeGoal) return;
        this.launchDeadline = Date.now() + LAUNCH_LIMIT_MS;
        this.gate.request();
    }

    // ---- Wakeup ----

    private armWakeup(wakeup: Wakeup): void {
        // The timer only knows the ID. A wakeup that was replaced meanwhile is not looked at again.
        this.timer.arm(wakeup.dueAt, () => {
            if (this.pendingWakeup?.id === wakeup.id) this.gate.request();
        });
    }

    private dueWakeup(now: number): Wakeup | undefined {
        const wakeup = this.pendingWakeup;
        return wakeup && wakeup.dueAt <= now ? wakeup : undefined;
    }

    /** Records the delivery before anything is sent: a crash in between loses it, never repeats it. */
    private claimDueWakeup(now: number): Wakeup | undefined {
        if (!this.dueWakeup(now)) return undefined;
        this.guard.recordAutomaticRun();
        return this.closeWakeup("delivered");
    }

    private closeWakeup(outcome: WakeupOutcome): Wakeup | undefined {
        const wakeup = this.pendingWakeup;
        if (!wakeup) return undefined;
        const at = Date.now();
        this.timer.clear();
        this.pendingWakeup = undefined;
        this.lastClosedWakeup = { wakeup, outcome, at };
        this.pi.appendEntry<WakeupEntry>(WAKEUP_ENTRY, {
            kind: "closed",
            id: wakeup.id,
            outcome,
            at,
        });
        this.changed();
        return wakeup;
    }

    private cancelGoalWakeup(goal: Goal): Wakeup | undefined {
        return this.pendingWakeup?.goalId === goal.id ? this.closeWakeup("cancelled") : undefined;
    }

    private refuseWithoutWakeup(action: "wait" | "cancel"): ToolReply {
        return refuse(wakeupReplies.nothingPending(this.lastClosedWakeup, Date.now(), action));
    }

    // ---- Talking to the user ----

    tell(text: string, level: "info" | "warning" | "error"): void {
        const { ctx } = this.requireSession();
        // These modes have no notifications, and their standard output belongs to the answer.
        if (ONE_SHOT_MODES.has(ctx.mode)) process.stderr.write(`${text}\n`);
        else ctx.ui.notify(text, level);
    }

    /** Tells why the goal stopped, unless the transcript already does so where it stopped. */
    private alert(text: string, level: "warning" | "error"): void {
        if (!tellsVoices()) this.tell(text, level);
    }

    private changed(): void {
        for (const watcher of this.watchers) watcher();
    }

    private note(content: string, details: NoteDetails): void {
        this.pi.sendMessage(noteMessage(content, details), { triggerTurn: false });
    }

    private releaseHolds(): void {
        if (this.holds.length === 0) return;
        if (this.session) {
            const stop = this.activeGoal?.stop?.kind;
            const working = this.activeGoal && stop !== "blocked" && stop !== "stalled";
            if (working || !this.session.ctx.isIdle()) return;
        }
        for (const release of this.holds.splice(0)) release();
    }

    private requireSession(): Session {
        if (!this.session) throw new Error("Goal is not ready: its session has not started");
        return this.session;
    }
}

const RESTART_TITLES: Record<RestartReason, string> = {
    set: "Goal starts",
    edited: "Goal starts",
    resumed: "Goal resumed",
    compacted: "Goal continues after /compact",
    reloaded: "Goal continues after /reload",
};

function restartMessage(reason: RestartReason, { objective }: Goal) {
    return noteMessage(restartText(reason), {
        title: RESTART_TITLES[reason],
        tone: "accent",
        event: { kind: "restarted", reason, objective },
    });
}

function wakeupMessage(wakeup: Wakeup, now: number) {
    return noteMessage(wakeupText(wakeup, now), {
        title: `Wakeup, set for ${formatClock(wakeup.dueAt, now)}`,
        body: wakeup.message,
        tone: "accent",
        event: { kind: "woke", dueAt: wakeup.dueAt, message: wakeup.message },
    });
}

function noteMessage(content: string, details: NoteDetails) {
    return { customType: NOTE_MESSAGE, content, display: true, details };
}

function toDraft(
    message: ReturnType<typeof noteMessage> | ReturnType<typeof objectiveMessage>,
): CustomMessageEntryDraft {
    return { type: "custom_message", ...message };
}

function revisionKey(goal: Goal): string {
    return `${goal.id}:${goal.revision}`;
}

function refuse(text: string): ToolReply {
    return { ok: false, text };
}

function detail(text: string | undefined): { detail?: string } {
    return text === undefined ? {} : { detail: text };
}
