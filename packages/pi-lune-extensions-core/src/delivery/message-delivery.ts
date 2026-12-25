import type {
    BoundaryResult,
    ExtensionAPI,
    ExtensionContext,
    TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import type { DisposableResource } from "../resources/resources.ts";
import { StartGate } from "./start-gate.ts";

/** Results that end within this time of each other reach the agent together. */
const QUIET_MS = 300;

/** The first waiting result never waits longer than this for a quiet moment. */
const LONGEST_QUIET_WAIT_MS = 1_000;

/** A custom message as `pi.sendMessage()` takes it. */
export type DeliveredMessage = Parameters<ExtensionAPI["sendMessage"]>[0];

export interface MessageDeliveryOptions {
    /**
     * Give up the messages that may reach the agent now, oldest first. Every returned message is
     * delivered, so it must not be returned again. A message for another branch stays with its
     * owner, who calls `request()` when that branch is active.
     */
    take(): readonly DeliveredMessage[];
    /** How long to wait for further results before an idle agent is started. */
    quietMs?: number;
}

/**
 * Tells the agent of one session what happened outside its run, such as the end of a background job.
 *
 * `pi.sendMessage()` only queues a message while the agent works, and Pi empties that queue when the
 * user interrupts the run or edits queued messages. So the owner keeps its messages until a moment
 * when Pi stores them in the session at once:
 *
 * - The end of a turn: the message goes into the next model request, and the run continues for it.
 * - The start of a run: the message goes before the one that starts it.
 * - An idle session: the message starts a run. After an interruption it is only stored, because a
 *   new run would undo what the user just did; the agent reads it with the next message.
 */
export class MessageDelivery implements DisposableResource {
    private readonly pi: ExtensionAPI;
    private readonly options: MessageDeliveryOptions;
    private readonly gate: StartGate;
    private readonly stopListening: readonly (() => void)[];
    /** What an idle session does with the messages that wait; undefined while none do. */
    private whenIdle: "start" | "store" | undefined;
    private waitingSince = 0;

    /** Create it for one session, in `session_start`, and dispose it in `session_shutdown`. */
    constructor(pi: ExtensionAPI, ctx: ExtensionContext, options: MessageDeliveryOptions) {
        this.pi = pi;
        this.options = options;
        this.gate = new StartGate(pi, {
            wanted: () => this.whenIdle !== undefined,
            ready: () => ctx.isIdle(),
            open: () => this.deliverToIdleAgent(),
        });
        this.stopListening = [
            pi.on("before_agent_start", () => this.joinStartingRun()),
            pi.on("turn_end", (event) => this.continueRun(event)),
            pi.on("agent_settled", (event) => {
                if (event.aborted) this.interrupted();
            }),
        ];
    }

    /** Call it when `take()` has something new to return. */
    request(): void {
        const now = Date.now();
        if (this.whenIdle === undefined) this.waitingSince = now;
        this.whenIdle = "start";
        const longest = Math.max(0, this.waitingSince + LONGEST_QUIET_WAIT_MS - now);
        this.gate.request(Math.min(this.options.quietMs ?? QUIET_MS, longest));
    }

    dispose(): void {
        this.whenIdle = undefined;
        this.gate.dispose();
        for (const stop of this.stopListening) stop();
    }

    private take(): readonly DeliveredMessage[] {
        if (this.whenIdle === undefined) return [];
        this.whenIdle = undefined;
        this.gate.close();
        return this.options.take();
    }

    private joinStartingRun(): void {
        for (const message of this.take()) this.pi.sendMessage(message, { triggerTurn: false });
    }

    private continueRun(event: TurnEndEvent): BoundaryResult | undefined {
        // Pi retries a failed request, or ends the run, before anything else can reach the agent.
        if (event.outcome !== "completed") return undefined;
        const messages = this.take();
        if (messages.length === 0) return undefined;
        const drafts = messages.map((message) => ({ type: "custom_message" as const, ...message }));
        return { entries: [...event.entries, ...drafts], continue: true };
    }

    private deliverToIdleAgent(): void {
        const start = this.whenIdle === "start";
        const messages = this.take();
        messages.forEach((message, index) => {
            const last = index === messages.length - 1;
            this.pi.sendMessage(message, { triggerTurn: start && last });
        });
    }

    private interrupted(): void {
        if (this.whenIdle === undefined) return;
        this.whenIdle = "store";
        // `/tree` interrupts a run just before it moves, and the message belongs where it ends up.
        this.gate.request(QUIET_MS);
    }
}
