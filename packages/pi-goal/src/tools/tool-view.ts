import type { Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

import type { ToolReply } from "../host.ts";

export interface ToolDetails {
    ok: boolean;
}

export function toToolResult({ ok, text, endsRun }: ToolReply) {
    return {
        content: [{ type: "text" as const, text }],
        details: { ok } satisfies ToolDetails,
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
    const { ok } = result.details as ToolDetails;
    return new Text(theme.fg(ok ? "muted" : "error", result.content[0]?.text ?? ""), 0, 0);
}
