import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { WAKEUP_TOOL, type GoalHost, type ToolReply } from "../host.ts";
import { goalReplies, wakeupToolText } from "../prompts.ts";
import { renderReply, renderToolCall, toToolResult } from "./tool-view.ts";

const ACTIONS = ["set", "wait", "cancel"] as const;

/** An agent that leaves `wait` out almost always means to stop here. */
const DEFAULT_WAIT = true;

const wakeupParameters = Type.Object(
    {
        // A plain string enum: some providers reject the schema of a literal union.
        action: Type.Unsafe<(typeof ACTIONS)[number]>({
            type: "string",
            enum: [...ACTIONS],
            description: wakeupToolText.action,
        }),
        delay_minutes: Type.Optional(Type.Number({ description: wakeupToolText.delayMinutes })),
        message: Type.Optional(Type.String({ description: wakeupToolText.message })),
        wait: Type.Optional(
            Type.Boolean({ default: DEFAULT_WAIT, description: wakeupToolText.wait }),
        ),
        replace: Type.Optional(
            Type.Boolean({ default: false, description: wakeupToolText.replace }),
        ),
    },
    { additionalProperties: false },
);

export function wakeupTool(host: GoalHost) {
    return defineTool({
        name: WAKEUP_TOOL,
        label: "Wakeup",
        description: wakeupToolText.description,
        promptSnippet: wakeupToolText.snippet,
        parameters: wakeupParameters,
        // A script has no turn to end, so the agent calls this itself.
        exposure: "model-only",
        executionMode: "sequential",

        async execute(_toolCallId, params) {
            const reply = ((): ToolReply => {
                switch (params.action) {
                    case "set":
                        if (params.delay_minutes == null)
                            return missing("delay_minutes", params.action);
                        if (!params.message?.trim()) return missing("message", params.action);
                        return host.setWakeup({
                            delayMinutes: params.delay_minutes,
                            message: params.message.trim(),
                            wait: params.wait ?? DEFAULT_WAIT,
                            replace: params.replace ?? false,
                        });
                    case "wait":
                        return host.waitForWakeup();
                    case "cancel":
                        return host.cancelWakeupByAgent();
                }
            })();
            return toToolResult(reply);
        },

        renderCall(args, theme) {
            // Strict JSON-schema providers send `null` for unused optionals before validation runs.
            const summary =
                args.action === "set" && typeof args.delay_minutes === "number"
                    ? `set, in ${args.delay_minutes} min${args.wait === false ? ", keeps working" : ""}`
                    : args.action;
            const body = typeof args.message === "string" ? args.message : undefined;
            return renderToolCall(WAKEUP_TOOL, summary, body, theme);
        },

        renderResult: (result, _options, theme) => renderReply(result, theme),
    });
}

function missing(field: string, action: string): ToolReply {
    return { ok: false, text: goalReplies.missing(field, action) };
}
