/**
 * A real Pi session with a scripted model and one extension that owns a `MessageDelivery`.
 *
 * Tests read what the model received and what the active branch stores.
 */
import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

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
    createAgentSessionServices,
    ModelRuntime,
    SessionManager,
    SettingsManager,
    type AgentSession,
    type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";

import { MessageDelivery } from "../../src/delivery/index.ts";

const JOB = "test:job";
const WAIT_LIMIT_MS = 8_000;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function until(condition: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + WAIT_LIMIT_MS;
    while (!condition()) {
        if (Date.now() > deadline) throw new Error(`Timed out waiting until ${what}`);
        await sleep(5);
    }
}

export function createGate() {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { opened, open };
}

export type Step =
    | AssistantMessage
    | ((options: SimpleStreamOptions | undefined) => AssistantMessage | Promise<AssistantMessage>);

export const say = (text: string) => fauxAssistantMessage(text);
export const fail = () =>
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "model broke" });
export const useWork = () =>
    fauxAssistantMessage([fauxToolCall("work", {} as never)], { stopReason: "toolUse" });

/** A reply that waits until the gate is opened or the run is aborted. */
export function held(gate: ReturnType<typeof createGate>): Step {
    return async (options) => {
        const aborted = new Promise<void>((resolve) => {
            options?.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        await Promise.race([gate.opened, aborted]);
        return options?.signal?.aborted
            ? fauxAssistantMessage("cut", { stopReason: "aborted" })
            : say("held reply");
    };
}

export interface OpenOptions {
    /** Extensions that Pi loads, and so runs, before the delivery's owner. */
    before?: ExtensionFactory[];
    after?: ExtensionFactory[];
}

export async function openSession(t: TestContext, options: OpenOptions = {}) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "lune-delivery-")));
    const previousDir = process.env["PI_CODING_AGENT_DIR"];
    process.env["PI_CODING_AGENT_DIR"] = dir;

    const requests: { role: string; text: string }[][] = [];
    const steps: Step[] = [];
    const errors: string[] = [];
    /** Results the owner still holds; `from` limits one to the branches that hold that entry. */
    const waiting: { text: string; from?: string }[] = [];
    /** Those of them that `take()` left for another branch. */
    const kept = new Set<{ from?: string }>();
    /** One per `take()` call: the ids of the active branch at that moment. */
    const takes: string[][] = [];
    let delivery: MessageDelivery | undefined;
    let workTool: () => void | Promise<void> = () => {};
    let beforeCompact: Promise<void> | undefined;
    let beforeTree: Promise<void> | undefined;
    let compactStarted = false;
    let treeStarted = false;

    const owner: ExtensionFactory = (pi) => {
        pi.registerTool({
            name: "work",
            label: "work",
            description: "Does a piece of work.",
            parameters: { type: "object", properties: {} } as never,
            execute: async () => {
                await workTool();
                return { content: [{ type: "text" as const, text: "worked" }], details: {} };
            },
        });
        pi.on("session_start", (_event, ctx) => {
            delivery = new MessageDelivery(pi, ctx, {
                take: () => {
                    const branch = ctx.sessionManager.getBranch().map((entry) => entry.id);
                    takes.push(branch);
                    const mine = waiting.filter((job) => !job.from || branch.includes(job.from));
                    for (const job of mine) waiting.splice(waiting.indexOf(job), 1);
                    for (const job of waiting) kept.add(job);
                    return mine.map(({ text }) => ({
                        customType: JOB,
                        content: text,
                        display: true,
                    }));
                },
            });
        });
        pi.on("session_tree", (_event, ctx) => {
            const branch = ctx.sessionManager.getBranch().map((entry) => entry.id);
            if (waiting.some((job) => kept.has(job) && branch.includes(job.from!)))
                delivery?.request();
        });
        pi.on("session_shutdown", () => delivery?.dispose());
        pi.on("session_before_compact", async (event) => {
            compactStarted = true;
            await beforeCompact;
            const { firstKeptEntryId, tokensBefore } = event.preparation;
            return { compaction: { summary: "SUMMARY", firstKeptEntryId, tokensBefore } };
        });
        pi.on("session_before_tree", async () => {
            treeStarted = true;
            await beforeTree;
        });
    };

    const faux = fauxProvider({
        provider: "faux",
        models: [{ id: "m", contextWindow: 200_000, maxTokens: 1_000 }],
    });
    const respond: FauxResponseFactory = async (context, streamOptions) => {
        faux.appendResponses([respond]);
        const messages = context.messages as unknown as { role: string; content: unknown }[];
        requests.push(messages.map(({ role, content }) => ({ role, text: textOf(content) })));
        const step = steps.shift() ?? say("UNSCRIPTED");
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
    const services = await createAgentSessionServices({
        cwd: dir,
        agentDir: dir,
        modelRuntime,
        settingsManager: SettingsManager.inMemory({
            compaction: { enabled: false, reserveTokens: 100, keepRecentTokens: 100 },
            retry: { enabled: false },
        }),
        resourceLoaderOptions: {
            extensionFactories: [...(options.before ?? []), owner, ...(options.after ?? [])],
            noExtensions: true,
            noSkills: true,
            noPromptTemplates: true,
            noThemes: true,
            noContextFiles: true,
        },
    });
    assert.deepEqual(services.resourceLoader.getExtensions().errors, []);
    const { session }: { session: AgentSession } = await createAgentSessionFromServices({
        services,
        sessionManager: SessionManager.inMemory(dir),
        model: modelRuntime.getModel("faux", "m"),
        noTools: "builtin",
    });
    await session.bindExtensions({
        mode: "print",
        onError: (error) => errors.push(`${error.event}: ${error.error}`),
    });

    t.after(async () => {
        // Pi's context is stale after dispose, so the session ends the way Pi ends it.
        await session.abort();
        await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        session.dispose();
        rmSync(dir, { recursive: true, force: true });
        if (previousDir === undefined) delete process.env["PI_CODING_AGENT_DIR"];
        else process.env["PI_CODING_AGENT_DIR"] = previousDir;
        assert.deepEqual(errors, [], "extension errors");
    });

    const branch = () => session.sessionManager.getBranch();

    return {
        session,
        requests,
        takes,
        script: (...next: Step[]) => void steps.push(...next),
        /** A result arrives: the owner keeps it and asks for delivery. */
        deliver(text: string, from?: string): void {
            waiting.push({ text, ...(from && { from }) });
            delivery?.request();
        },
        /** `request()` with nothing for `take()` to return. */
        request: () => delivery?.request(),
        dispose: () => delivery?.dispose(),
        onWork(run: () => void | Promise<void>): void {
            workTool = run;
        },
        holdCompaction(until: Promise<void>): void {
            beforeCompact = until;
        },
        holdTree(until: Promise<void>): void {
            beforeTree = until;
        },
        get compactStarted() {
            return compactStarted;
        },
        get treeStarted() {
            return treeStarted;
        },
        branch,
        /** The delivered results that the active branch stores, in order. */
        stored: () =>
            branch().flatMap((entry) =>
                entry.type === "custom_message" && entry.customType === JOB
                    ? [textOf(entry.content)]
                    : [],
            ),
        /** The texts of request `index` (from 0) that contain any of `parts`, in order. */
        sent(index: number, ...parts: string[]): string[] {
            return (requests[index] ?? [])
                .map((message) => message.text)
                .filter((text) => parts.some((part) => text.includes(part)));
        },
        /** Resolves when `count` requests were made, Pi is idle and the quiet time has passed. */
        async settle(count: number, quietMs = 600): Promise<void> {
            await until(() => requests.length >= count, `request ${count}`);
            await until(() => session.isIdle, "Pi is idle");
            await sleep(quietMs);
            await until(() => session.isIdle, "Pi is idle");
            assert.equal(requests.length, count, "number of model requests");
        },
    };
}

export function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .map((part: { type?: string; text?: string }) => (part.type === "text" ? part.text : ""))
        .join("\n");
}
