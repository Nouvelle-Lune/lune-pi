/**
 * The real extension on a real Pi session with a scripted model.
 *
 * Sessions are built through `AgentSessionRuntime`, so reload, reopen, fork and tree navigation
 * run the same code as in Pi. Every model request is recorded with its full messages.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
    type AssistantMessage,
    type FauxResponseFactory,
    type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import {
    createAgentSessionFromServices,
    createAgentSessionRuntime,
    createAgentSessionServices,
    ModelRuntime,
    SessionManager,
    SettingsManager,
    type AgentSession,
    type AgentSessionRuntime,
    type CreateAgentSessionRuntimeFactory,
    type ExtensionAPI,
    type ExtensionFactory,
    type ExtensionUIContext,
    type SessionEntry,
} from "@earendil-works/pi-coding-agent";

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url));
const WAIT_LIMIT_MS = 8_000;

// ---- Clock ----

const realNow = Date.now.bind(Date);
const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
let clockOffset = 0;

interface VirtualTimer {
    due: number;
    fire(): void;
}
const virtualTimers = new Set<VirtualTimer>();

// Only the wakeup timer sleeps long. Holding it here lets a test move the clock by hours while Pi
// and the other timers of the package keep running in real time.
Date.now = () => realNow() + clockOffset;
globalThis.setTimeout = ((
    handler: (...args: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
) => {
    if ((ms ?? 0) >= 500 && new Error().stack?.includes("wakeup-timer")) {
        const timer = { due: Date.now() + (ms ?? 0), fire: () => handler(...args) };
        virtualTimers.add(timer);
        return timer;
    }
    return realSetTimeout(handler, ms, ...args);
}) as typeof setTimeout;
globalThis.clearTimeout = ((timer: Parameters<typeof clearTimeout>[0]) => {
    if (!virtualTimers.delete(timer as unknown as VirtualTimer)) realClearTimeout(timer);
}) as typeof clearTimeout;

export const MINUTE = 60_000;

const clockedTests = new WeakSet<TestContext>();

/**
 * Starts a test's clock at noon, so that a wakeup hours ahead stays on the same day and is shown
 * without a date. A session reopened within the test keeps the clock the test has moved.
 */
function startClockAtNoon(t: TestContext): void {
    if (clockedTests.has(t)) return;
    clockedTests.add(t);
    clockOffset = new Date(realNow()).setHours(12, 0, 0, 0) - realNow();
}

export const clock = {
    /** Moves the clock and fires the wakeup timers that are then due. */
    advance(ms: number): void {
        clockOffset += ms;
        for (const timer of [...virtualTimers]) {
            if (timer.due > Date.now() || !virtualTimers.delete(timer)) continue;
            timer.fire();
        }
    },
    /** Moves the clock without firing, as after the computer slept or while Pi was closed. */
    jump(ms: number): void {
        clockOffset += ms;
    },
};

// ---- Waiting ----

export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => realSetTimeout(resolve, ms));
}

export async function until(condition: () => boolean, what: string): Promise<void> {
    const deadline = realNow() + WAIT_LIMIT_MS;
    while (!condition()) {
        if (realNow() > deadline) throw new Error(`Timed out waiting until ${what}`);
        await sleep(5);
    }
}

export interface Gate {
    readonly opened: Promise<void>;
    open(): void;
}

export function createGate(): Gate {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { opened, open };
}

// ---- UI ----

/** A theme without colors, so that a test reads what is drawn. */
export const plainTheme = {
    fg: (_tone: string, text: string) => text,
    bg: (_tone: string, text: string) => text,
    bold: (text: string) => text,
};

export interface Overlay {
    render(width: number): string[];
    handleInput(data: string): void;
    dispose(): void;
}
type OverlayFactory<T> = (
    tui: object,
    theme: typeof plainTheme,
    keybindings: object,
    done: (choice: T) => void,
) => Overlay;

// ---- Scripted model ----

/** Long enough for a compaction to have something to remove. */
export const FILLER = "filler ".repeat(600);

export type Step =
    | AssistantMessage
    | ((options: SimpleStreamOptions | undefined) => AssistantMessage | Promise<AssistantMessage>);

export const say = (text: string): AssistantMessage => fauxAssistantMessage(text);
export const fail = (errorMessage: string): AssistantMessage =>
    fauxAssistantMessage("", { stopReason: "error", errorMessage });

export function calls(...list: [name: string, args?: Record<string, unknown>][]): AssistantMessage {
    return fauxAssistantMessage(
        list.map(([name, args]) => fauxToolCall(name, (args ?? {}) as never)),
        { stopReason: "toolUse" },
    );
}

export const work = () => calls(["work"]);
export const goalCall = (args: Record<string, unknown>) => calls(["goal", args]);
export const complete = () => goalCall({ action: "complete", evidence: ["requirement: met"] });
export const blocked = (need = "access") => goalCall({ action: "blocked", need });
export const wakeup = (args: Record<string, unknown>) => calls(["wakeup", args]);
export const setWakeup = (message: string, extra: Record<string, unknown> = {}) =>
    wakeup({ action: "set", delay_minutes: 60, message, ...extra });

/** A request that stays open until the run is aborted or the gate is opened. */
export function held(gate: Gate, then: AssistantMessage = say("late")): Step {
    return async (options) => {
        const aborted = new Promise<void>((resolve) => {
            options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        await Promise.race([gate.opened, aborted]);
        return then;
    };
}

export interface Request {
    messages: { role: string; text: string }[];
    /** Role and content of every message, to compare one request with the next. */
    raw: string[];
    /** Whether `/compact` was still working when the request went out. */
    compacting: boolean;
}

export interface ToolResult {
    name: string;
    text: string;
    isError: boolean;
    details: unknown;
}

type CustomData = Record<string, unknown>;

export interface GoalData extends CustomData {
    id: string;
    revision: number;
    objective: string;
    state: "active" | "paused" | "finished";
    stop?: { kind: string; need?: string };
    pause?: { cause: string; detail?: string };
}

export interface WakeupData extends CustomData {
    kind: "set" | "closed";
    id?: string;
    outcome?: string;
    wakeup?: { id: string; goalId?: string; message: string; dueAt: number };
}

export interface HarnessOptions {
    mode?: "tui" | "print" | "json";
    /** Overrides written to the package's settings file. */
    goalSettings?: Record<string, number>;
    compaction?: { enabled?: boolean; reserveTokens?: number; keepRecentTokens?: number };
    retry?: { enabled: boolean; maxRetries?: number; baseDelayMs?: number };
    contextWindow?: number;
    persisted?: boolean;
    /** Agent directory of an earlier harness, to open its sessions again. */
    dir?: string;
    sessionFile?: string;
    /** Other extensions that Pi loads, and so runs, before this package. */
    extensionsBefore?: string[];
}

const createdDirs: string[] = [];
process.on("exit", () => {
    for (const dir of createdDirs) rmSync(dir, { recursive: true, force: true });
});

export class Harness {
    readonly requests: Request[] = [];
    readonly notifications: { level: string; text: string }[] = [];
    readonly statuses: (string | undefined)[] = [];
    readonly errors: string[] = [];
    /** Number of requests made before each compaction: the prefix may change right after it. */
    readonly compactions: number[] = [];
    agentStarts = 0;
    /** The API of a second extension, standing in for background results and subagent reports. */
    pi!: ExtensionAPI;
    /** Holds `/compact` open while set, until opened or cancelled. */
    compactionGate: Gate | undefined;
    compactionStarted = 0;
    editor: (title: string, prefill: string) => Promise<string | undefined> = async () => undefined;
    /** The UI as the extensions of the bound session see it, which a Dock host attaches to. */
    ui!: ExtensionUIContext;
    /** The overlay on screen, as `ui.custom` mounted it. */
    overlay: Overlay | undefined;
    onWork: () => string | Promise<string>;
    private workCount = 0;
    private readonly steps: Step[] = [];
    private runtime!: AgentSessionRuntime;
    private closed = false;
    private mode: "tui" | "print" | "json" = "tui";

    readonly dir: string;

    private constructor(dir: string) {
        this.dir = dir;
        this.onWork = () => `result ${++this.workCount}`;
    }

    static async create(t: TestContext, options: HarnessOptions = {}): Promise<Harness> {
        startClockAtNoon(t);
        let dir = options.dir;
        if (!dir) {
            dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-goal-test-")));
            createdDirs.push(dir);
        }
        const previous = process.env["PI_CODING_AGENT_DIR"];
        process.env["PI_CODING_AGENT_DIR"] = dir;
        const harness = new Harness(dir);
        t.after(async () => {
            await harness.close();
            if (previous === undefined) delete process.env["PI_CODING_AGENT_DIR"];
            else process.env["PI_CODING_AGENT_DIR"] = previous;
            assert.deepEqual(harness.errors, [], "extension errors");
        });
        await harness.start(options);
        return harness;
    }

    private async start(options: HarnessOptions): Promise<void> {
        const { dir } = this;
        this.mode = options.mode ?? "tui";
        if (options.goalSettings) {
            mkdirSync(join(dir, "lune-settings"), { recursive: true });
            writeFileSync(
                join(dir, "lune-settings", "pi-goal.json"),
                JSON.stringify(options.goalSettings),
            );
        }

        const faux = fauxProvider({
            provider: "faux",
            models: [
                { id: "m", contextWindow: options.contextWindow ?? 200_000, maxTokens: 1_000 },
            ],
        });
        const respond: FauxResponseFactory = async (context, streamOptions) => {
            faux.appendResponses([respond]);
            this.record(context.messages as unknown as { role: string; content: unknown }[]);
            const step = this.steps.shift() ?? say("UNSCRIPTED REQUEST");
            const message = typeof step === "function" ? await step(streamOptions) : step;
            return { ...message, timestamp: Date.now() };
        };
        faux.setResponses([respond]);
        const modelRuntime = await ModelRuntime.create({
            authPath: join(dir, "auth.json"),
            modelsPath: null,
            refreshOnCreate: false,
            allowModelNetwork: false,
        });
        modelRuntime.registerNativeProvider(faux.provider);
        const settingsManager = SettingsManager.inMemory({
            compaction: {
                enabled: false,
                reserveTokens: 100,
                keepRecentTokens: 100,
                ...options.compaction,
            },
            retry: options.retry ?? { enabled: false },
        });

        const createRuntime: CreateAgentSessionRuntimeFactory = async (target) => {
            const services = await createAgentSessionServices({
                cwd: target.cwd,
                agentDir: target.agentDir,
                modelRuntime,
                settingsManager,
                resourceLoaderOptions: {
                    additionalExtensionPaths: [...(options.extensionsBefore ?? []), PACKAGE_DIR],
                    extensionFactories: [this.probe()],
                    noExtensions: true,
                    noSkills: true,
                    noPromptTemplates: true,
                    noThemes: true,
                    noContextFiles: true,
                },
            });
            assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
            const result = await createAgentSessionFromServices({
                services,
                sessionManager: target.sessionManager,
                sessionStartEvent: target.sessionStartEvent,
                model: modelRuntime.getModel("faux", "m"),
                noTools: "builtin",
            });
            return { ...result, services, diagnostics: services.diagnostics };
        };

        const sessionManager = options.sessionFile
            ? SessionManager.open(options.sessionFile)
            : options.persisted
              ? SessionManager.create(dir, join(dir, "sessions"))
              : SessionManager.inMemory(dir);
        this.runtime = await createAgentSessionRuntime(createRuntime, {
            cwd: dir,
            agentDir: dir,
            sessionManager,
        });
        this.runtime.setRebindSession((session) => this.bind(session));
        await this.bind(this.session);
    }

    private probe(): ExtensionFactory {
        return (pi) => {
            this.pi = pi;
            pi.registerTool({
                name: "work",
                label: "work",
                description: "Does a piece of work.",
                parameters: { type: "object", properties: {} } as never,
                execute: async () => ({
                    content: [{ type: "text" as const, text: await this.onWork() }],
                    details: {},
                }),
            });
            pi.on("session_start", (_event, ctx) => {
                this.ui = ctx.ui;
            });
            pi.on("agent_start", () => {
                this.agentStarts++;
            });
            pi.on("session_before_compact", async (event) => {
                this.compactionStarted++;
                const gate = this.compactionGate;
                if (gate) {
                    const cancelled = new Promise<void>((resolve) => {
                        event.signal.addEventListener("abort", () => resolve(), { once: true });
                    });
                    await Promise.race([gate.opened, cancelled]);
                }
                const { firstKeptEntryId, tokensBefore } = event.preparation;
                return { compaction: { summary: "SUMMARY", firstKeptEntryId, tokensBefore } };
            });
            pi.on("session_compact", () => {
                this.compactions.push(this.requests.length);
            });
        };
    }

    private async bind(session: AgentSession): Promise<void> {
        const noop = () => undefined;
        const ui = {
            notify: (text: string, level = "info") => {
                this.notifications.push({ level, text });
            },
            setStatus: (_key: string, text: string | undefined) => {
                this.statuses.push(text);
            },
            setWidget: noop,
            setTitle: noop,
            theme: plainTheme,
            custom: <T>(factory: OverlayFactory<T>) =>
                new Promise<T>((resolve) => {
                    const tui = { terminal: { rows: 30 }, requestRender: noop };
                    const overlay: Overlay = factory(tui, plainTheme, {}, (choice) => {
                        this.overlay = undefined;
                        overlay.dispose();
                        resolve(choice);
                    });
                    this.overlay = overlay;
                }),
            editor: (title: string, prefill: string) => this.editor(title, prefill),
        };
        await session.bindExtensions({
            mode: this.mode,
            // Pi has no UI outside the TUI, so `ctx.hasUI` is false there.
            ...(this.mode === "tui" && { uiContext: ui as unknown as ExtensionUIContext }),
            commandContextActions: { waitForIdle: () => session.waitForIdle() } as never,
            onError: (error) => this.errors.push(`${error.event}: ${error.error}`),
        });
    }

    private record(messages: { role: string; content: unknown }[]): void {
        this.requests.push({
            messages: messages.map((message) => ({
                role: message.role,
                text: textOf(message.content),
            })),
            raw: messages.map((message) => JSON.stringify([message.role, message.content])),
            compacting: this.session.isCompacting,
        });
    }

    // ---- Driving ----

    get session(): AgentSession {
        return this.runtime.session;
    }

    get sessionFile(): string {
        const file = this.session.sessionManager.getSessionFile();
        assert.ok(file, "the session is not persisted");
        return file;
    }

    script(...steps: Step[]): void {
        this.steps.push(...steps);
    }

    prompt(text: string): Promise<void> {
        return this.session.prompt(text);
    }

    /** A message the user types while the agent is running. */
    type(text: string): Promise<void> {
        return this.session.prompt(text, { streamingBehavior: "steer" });
    }

    /** A background result or subagent report, as another extension delivers it. */
    event(text = "a background result"): void {
        this.pi.sendMessage(
            { customType: "test:event", content: text, display: true },
            { triggerTurn: true },
        );
    }

    /** Resolves when Pi is idle and nothing has happened for a while. */
    async idle(quietMs = 120): Promise<void> {
        const state = () =>
            `${this.requests.length}/${this.session.sessionManager.getEntries().length}`;
        const deadline = realNow() + WAIT_LIMIT_MS;
        let last = state();
        let since = realNow();
        while (realNow() - since < quietMs || !this.session.isIdle) {
            if (realNow() > deadline) throw new Error("Timed out waiting for an idle session");
            await sleep(10);
            if (state() !== last || !this.session.isIdle) {
                last = state();
                since = realNow();
            }
        }
    }

    /** Waits until exactly `count` requests were made and Pi is idle again. */
    async settle(count: number, quietMs?: number): Promise<void> {
        await until(() => this.requests.length >= count, `request ${count}`);
        await this.idle(quietMs);
        assert.equal(this.requests.length, count, "number of model requests");
    }

    async reload(): Promise<void> {
        await this.session.reload();
        await this.idle();
    }

    async fork(entryId: string): Promise<void> {
        await this.runtime.fork(entryId, { position: "at" });
        await this.idle();
    }

    async switchSession(file: string): Promise<void> {
        await this.runtime.switchSession(file);
        await this.idle();
    }

    async navigate(entryId: string): Promise<void> {
        await this.session.navigateTree(entryId);
        await this.idle();
    }

    async close(): Promise<void> {
        if (this.closed || !this.runtime) return;
        this.closed = true;
        this.compactionGate?.open();
        // Pi disposes an overlay that is still up, which stops its timer.
        this.overlay?.dispose();
        await this.runtime.dispose();
    }

    // ---- Reading ----

    get entries(): SessionEntry[] {
        return this.session.sessionManager.getEntries();
    }

    private custom<T>(customType: string): T[] {
        return this.entries.flatMap((entry) =>
            entry.type === "custom" && entry.customType === customType ? [entry.data as T] : [],
        );
    }

    goals(): GoalData[] {
        return this.custom<GoalData>("pi-goal:goal");
    }

    /** The goal of the active branch. */
    goal(): GoalData | undefined {
        return this.session.sessionManager
            .getBranch()
            .flatMap((entry) =>
                entry.type === "custom" && entry.customType === "pi-goal:goal"
                    ? [entry.data as GoalData]
                    : [],
            )
            .at(-1);
    }

    wakeups(): WakeupData[] {
        return this.custom<WakeupData>("pi-goal:wakeup");
    }

    pendingWakeup(): WakeupData["wakeup"] {
        let pending: WakeupData["wakeup"];
        for (const entry of this.wakeups()) {
            if (entry.kind === "set") pending = entry.wakeup;
            else if (entry.id === pending?.id) pending = undefined;
        }
        return pending;
    }

    outcomes(): string[] {
        return this.wakeups().flatMap((entry) => (entry.outcome ? [entry.outcome] : []));
    }

    counts(): { automaticRuns: number; stalledRounds: number } {
        return (
            this.custom<{ automaticRuns: number; stalledRounds: number }>("pi-goal:loop").at(
                -1,
            ) ?? {
                automaticRuns: 0,
                stalledRounds: 0,
            }
        );
    }

    messages(customType: string) {
        return this.entries.flatMap((entry) =>
            entry.type === "custom_message" && entry.customType === customType ? [entry] : [],
        );
    }

    pauseNotices() {
        return this.messages("pi-goal:note").filter(
            (entry) => (entry.details as { tone?: string }).tone === "warning",
        );
    }

    warnings(): string[] {
        return this.notifications.flatMap((n) => (n.level === "warning" ? [n.text] : []));
    }

    toolResults(name: string): ToolResult[] {
        return this.entries.flatMap((entry) => {
            if (entry.type !== "message" || entry.message.role !== "toolResult") return [];
            const { toolName, content, isError, details } = entry.message;
            return toolName === name
                ? [{ name: toolName, text: textOf(content), isError, details }]
                : [];
        });
    }

    /** How often each tool call of one tool failed, in order. */
    refused(name: string): boolean[] {
        return this.toolResults(name).map((result) => result.isError);
    }

    /** Whether the request (by 0-based index) carries the text in any message. */
    carries(index: number, text: string): boolean {
        return this.requests[index]!.messages.some((message) => message.text.includes(text));
    }
}

/** An exchange that a compaction can remove, so that later content is not all in the kept part. */
export async function withHistory(h: Harness): Promise<void> {
    const before = h.requests.length;
    h.script(say(FILLER));
    await h.prompt(FILLER);
    await h.settle(before + 1);
}

/** Copies of an objective in one request. The objective reaches the model as a user message. */
export function copies(request: Request, objective: string): number {
    return request.messages.filter((m) => m.role === "user" && m.text.includes(objective)).length;
}

export function assertOneCopy(h: Harness, objective: string, from = 0): void {
    const actual = h.requests.slice(from).map((request) => copies(request, objective));
    assert.ok(actual.length > 0, "no requests to check");
    assert.deepEqual(
        actual,
        actual.map(() => 1),
        `copies of ${objective} per request`,
    );
}

/** Every request extends the one before it, except the first one after a compaction. */
export function assertStablePrefix(h: Harness): void {
    for (let index = 1; index < h.requests.length; index++) {
        if (h.compactions.includes(index)) continue;
        const previous = h.requests[index - 1]!.raw;
        assert.deepEqual(
            h.requests[index]!.raw.slice(0, previous.length),
            previous,
            `request ${index + 1} does not extend request ${index}`,
        );
    }
}

function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .map((part: { type?: string; text?: string }) => (part.type === "text" ? part.text : ""))
        .join("\n");
}
