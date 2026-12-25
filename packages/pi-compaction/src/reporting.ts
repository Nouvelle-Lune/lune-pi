import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function formatClassifierRetryMessage(
    attempt: number,
    maxAttempts: number,
    delayMs: number,
    message: string,
): string {
    return `[pi-compaction] Classifier transport retry ${attempt}/${maxAttempts} in ${delayMs}ms: ${message}`;
}

/**
 * Reports through Pi's UI when available, falling back to stderr only in
 * headless sessions or when a retired UI sink rejects notify(). Writing to
 * console while the interactive TUI owns the terminal overwrites the prompt.
 */
export function notifyOrLog(
    ctx: ExtensionContext | undefined,
    message: string,
    level: "warning" | "error",
    consoleMessage = `[pi-compaction] ${message}`,
    detail?: unknown,
): void {
    if (ctx?.hasUI && typeof ctx.ui?.notify === "function") {
        try {
            ctx.ui.notify(message, level);
            return;
        } catch {
            // A retired or broken UI sink cannot show it; stderr still can.
        }
    }
    if (level === "error") {
        if (detail !== undefined) console.error(consoleMessage, detail);
        else console.error(consoleMessage);
    } else {
        if (detail !== undefined) console.warn(consoleMessage, detail);
        else console.warn(consoleMessage);
    }
}
