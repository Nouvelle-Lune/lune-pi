import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { DisposableResource } from "../resources/resources.ts";

/** How often a held start is tried again. The check is local and calls no model. */
const RETRY_MS = 200;

/** How long a typed message may take to become a run before the gate opens again. */
const TYPED_MESSAGE_HOLD_MS = 3_000;

export interface StartGateOptions {
    /** Something still waits for an idle session. */
    wanted(): boolean;
    /** Pi is idle, and the owner has no reason of its own to wait. */
    ready(): boolean;
    /** Runs in the same step as the two checks, so nothing can change in between. */
    open(): void;
}

/**
 * Opens when an extension may start a run of its own.
 *
 * Pi starts a run even while `/compact` or `/tree` is still working, and it reports an idle session
 * inside event handlers that are about to make it busy, so the gate looks in a task of its own. It
 * also stays closed while a message from the user is on its way: Pi rejects that message, and the
 * text is gone, when another run starts while it is still being prepared.
 */
export class StartGate implements DisposableResource {
    private readonly options: StartGateOptions;
    private readonly stopListening: readonly (() => void)[];
    private timer: ReturnType<typeof setTimeout> | undefined;
    private typedMessageUntil = 0;
    private disposed = false;

    constructor(pi: ExtensionAPI, options: StartGateOptions) {
        this.options = options;
        this.stopListening = [
            pi.on("input", (event) => {
                if (event.source !== "extension")
                    this.typedMessageUntil = Date.now() + TYPED_MESSAGE_HOLD_MS;
            }),
            pi.on("before_agent_start", () => {
                this.typedMessageUntil = 0;
            }),
        ];
    }

    /** Look after `delayMs`, and then again until the gate opens or nothing is wanted. */
    request(delayMs = 0): void {
        if (this.disposed) return;
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            if (!this.options.wanted()) return;
            if (Date.now() >= this.typedMessageUntil && this.options.ready()) this.options.open();
            else this.request(RETRY_MS);
        }, delayMs);
    }

    /** Stop looking until the next request. */
    close(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
    }

    /** For good: a job can still end, and ask, after its session is gone. */
    dispose(): void {
        this.disposed = true;
        this.close();
        for (const stop of this.stopListening) stop();
    }
}
