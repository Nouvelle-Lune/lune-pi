/**
 * Longest sleep of one timer. Timers may stand still while the computer sleeps, so the clock is
 * read again at least this often and a wakeup is not late by the whole time asleep.
 */
const MAX_SLEEP_MS = 30_000;

/** Calls back once the clock has reached a time, never before it. */
export class WakeupTimer {
    private timer: ReturnType<typeof setTimeout> | undefined;

    arm(dueAt: number, onDue: () => void): void {
        clearTimeout(this.timer);
        const remaining = dueAt - Date.now();
        this.timer = setTimeout(
            () => {
                if (Date.now() < dueAt) this.arm(dueAt, onDue);
                else onDue();
            },
            Math.min(Math.max(remaining, 0), MAX_SLEEP_MS),
        );
    }

    clear(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
    }
}
