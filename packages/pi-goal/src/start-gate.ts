/** How often a held start is tried again. The check is local and calls no model. */
const RETRY_MS = 200;

export interface StartGateOptions {
    /** Something is waiting to start a run. */
    wanted(): boolean;
    /** Pi is idle, not compacting, and no message from the user is on its way. */
    ready(): boolean;
    /** Start it. Runs in the same step as the two checks. */
    open(): void;
}

/**
 * The one way in which this package starts a run from an idle session.
 *
 * Pi starts a run even while `/compact` is still working, and it reports an idle session inside
 * event handlers that are about to make it busy. Checking in a task of its own avoids both.
 */
export class StartGate {
    private readonly options: StartGateOptions;
    private timer: ReturnType<typeof setTimeout> | undefined;

    constructor(options: StartGateOptions) {
        this.options = options;
    }

    request(): void {
        this.schedule(0);
    }

    close(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
    }

    private schedule(delay: number): void {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.timer = undefined;
            if (!this.options.wanted()) return;
            if (this.options.ready()) this.options.open();
            else this.schedule(RETRY_MS);
        }, delay);
    }
}
