const MINUTE_MS = 60_000;
const MINUTES_PER_HOUR = 60;

export function minutesToMs(minutes: number): number {
    return minutes * MINUTE_MS;
}

/** Local time as `14:30`, with the date when it is not today. */
export function formatClock(at: number, now: number): string {
    const date = new Date(at);
    const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    if (date.toDateString() === new Date(now).toDateString()) return clock;
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

/** `45s`, `12m` or `2h 05m`. */
export function formatDuration(ms: number): string {
    const minutes = Math.floor(ms / MINUTE_MS);
    if (minutes < 1) return `${Math.max(0, Math.floor(ms / 1000))}s`;
    if (minutes < MINUTES_PER_HOUR) return `${minutes}m`;
    return `${Math.floor(minutes / MINUTES_PER_HOUR)}h ${pad(minutes % MINUTES_PER_HOUR)}m`;
}

function pad(value: number): string {
    return String(value).padStart(2, "0");
}
