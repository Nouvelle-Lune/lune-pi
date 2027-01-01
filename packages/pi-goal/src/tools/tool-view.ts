import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

import type { ToolReply } from "../host.ts";
import { describeChange } from "../render.ts";
import type { Wakeup } from "../wakeup.ts";

/** What a call did, kept with its result to show it later. */
export interface CallRecord {
    /** What the goal was before the call, and what it is since. */
    change?: { from: string; to: string; revision: number };
    /** The wakeup the call set, waits for or cancelled. */
    wakeup?: Wakeup;
    /** The call stopped the run to wait for that wakeup. */
    waiting?: boolean;
}

export interface ToolDetails extends CallRecord {
    ok: boolean;
}

export function toToolResult({ ok, text, endsRun, record }: ToolReply) {
    return {
        content: [{ type: "text" as const, text }],
        details: { ok, ...record } satisfies ToolDetails,
        ...(!ok && { isError: true }),
        ...(endsRun && { terminate: true }),
    };
}

/** Pi draws the call while the model still streams its arguments, so any part can be missing. */
export function renderToolCall(
    name: string,
    summary: string | undefined,
    body: string | undefined,
    theme: Theme,
): Text {
    return new Text(
        theme.fg("toolTitle", theme.bold(name)) +
            (summary ? theme.fg("muted", ` ${summary}`) : "") +
            (body ? `\n${theme.fg("text", body)}` : ""),
        0,
        0,
    );
}

export function renderReply(
    result: { content: readonly { type: string; text?: string }[]; details?: unknown },
    theme: Theme,
): Text {
    // Schema validation failures arrive before execute() runs and carry no ToolDetails.
    const details = result.details as Partial<ToolDetails> | undefined;
    const ok = details?.ok === true;
    const change = details?.change;
    const reply = theme.fg(ok ? "muted" : "error", result.content[0]?.text ?? "");
    const lines = change ? [reply, ...describeChange(change.from, change.to, theme)] : [reply];
    return new Text(lines.join("\n"), 0, 0);
}
