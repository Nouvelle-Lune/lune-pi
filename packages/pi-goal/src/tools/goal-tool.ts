import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { GOAL_TOOL, type GoalHost, type ToolReply } from "../host.ts";
import { goalReplies, goalToolText } from "../prompts.ts";
import { renderReply, renderToolCall, toToolResult } from "./tool-view.ts";

const ACTIONS = ["complete", "blocked", "revise"] as const;

const goalParameters = Type.Object(
    {
        // A plain string enum: some providers reject the schema of a literal union.
        action: Type.Unsafe<(typeof ACTIONS)[number]>({
            type: "string",
            enum: [...ACTIONS],
            description: goalToolText.action,
        }),
        evidence: Type.Optional(
            Type.Array(Type.String({ minLength: 1 }), { description: goalToolText.evidence }),
        ),
        need: Type.Optional(Type.String({ description: goalToolText.need })),
        objective: Type.Optional(Type.String({ description: goalToolText.objective })),
        quote: Type.Optional(Type.String({ description: goalToolText.quote })),
    },
    { additionalProperties: false },
);

export function goalTool(host: GoalHost) {
    return defineTool({
        name: GOAL_TOOL,
        label: "Goal",
        description: goalToolText.description,
        promptSnippet: goalToolText.snippet,
        parameters: goalParameters,
        // A script has no turn to end, so the agent calls this itself.
        exposure: "model-only",
        executionMode: "sequential",

        async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
            const reply = ((): ToolReply => {
                switch (params.action) {
                    case "complete":
                        if (!params.evidence?.length) return missing("evidence", params.action);
                        return host.completeGoal(params.evidence, ctx);
                    case "blocked":
                        if (!params.need?.trim()) return missing("need", params.action);
                        return host.reportBlocked(params.need.trim());
                    case "revise":
                        if (!params.objective?.trim()) return missing("objective", params.action);
                        if (!params.quote?.trim()) return missing("quote", params.action);
                        return host.reviseByAgent(params.objective.trim(), params.quote);
                }
            })();
            return toToolResult(reply);
        },

        renderCall(args, theme) {
            // Strict JSON-schema providers send `null` for unused optionals before validation runs.
            const body =
                args.action === "complete"
                    ? Array.isArray(args.evidence)
                        ? args.evidence
                              .filter((item): item is string => typeof item === "string")
                              .map((item) => `- ${item}`)
                              .join("\n")
                        : undefined
                    : args.action === "blocked"
                      ? typeof args.need === "string"
                          ? args.need
                          : undefined
                      : typeof args.objective === "string"
                        ? args.objective
                        : undefined;
            return renderToolCall(GOAL_TOOL, args.action, body, theme);
        },

        renderResult: (result, _options, theme) => renderReply(result, theme),
    });
}

function missing(field: string, action: string): ToolReply {
    return { ok: false, text: goalReplies.missing(field, action) };
}
