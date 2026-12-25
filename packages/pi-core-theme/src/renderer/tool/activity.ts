import { isDeepStrictEqual } from "node:util";
import type { ToolRenderers } from "@earendil-works/pi-coding-agent";
import { config } from "../../config/config.ts";
import type { LuneActivityStatus } from "@lune_99/pi-lune-extensions-core/theme";
import { resultText } from "./output.ts";
import { singleLine, toolHref, toolSummary } from "./summary.ts";

type ToolResult = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];

export type CallStatus = LuneActivityStatus;
export interface NestedCall {
    id?: string;
    name: string;
    rendererName?: string;
    args: unknown;
    status: CallStatus;
    durationMs?: number;
    /** When a live call began, so a running call can show how long it has run. */
    startedAt?: number;
    error?: string;
    result?: ToolResult;
}

export const animationInterval = () => Math.max(300, config.animationIntervalMs);
export const animationFrame = () => Math.floor(Date.now() / animationInterval());
export function overallStatus(statuses: readonly CallStatus[]): CallStatus {
    if (statuses.includes("failed")) return "failed";
    if (statuses.includes("running") || !statuses.length) return "running";
    if (statuses.includes("waiting")) return "waiting";
    return statuses.includes("cancelled") ? "cancelled" : "done";
}
export function callStatus(partial: boolean, error = false): CallStatus {
    return partial ? "running" : error ? "failed" : "done";
}
const status = (value: unknown): CallStatus =>
    value === "ok" || value === "done"
        ? "done"
        : value === "error" || value === "failed"
          ? "failed"
          : value === "waiting" || value === "needs_input"
            ? "waiting"
            : value === "cancelled"
              ? "cancelled"
              : "running";

/** Nested execution events supplement tools that do not publish their own calls in details. */
export class ToolActivity {
    private calls = new Map<string, NestedCall & { startedAt: number; parent: string }>();
    private byParent = new Map<string, NestedCall[]>();
    private versions = new Map<string, number>();
    version(parent: string) {
        return this.versions.get(parent) ?? 0;
    }
    private changed(parent: string) {
        this.versions.set(parent, this.version(parent) + 1);
    }
    start(event: {
        toolCallId: string;
        toolName: string;
        args: unknown;
        parentToolCallId?: string;
    }) {
        if (!event.parentToolCallId) return;
        if (this.calls.has(event.toolCallId)) return;
        const call = {
            id: event.toolCallId,
            name: event.toolName,
            args: event.args,
            status: "running" as const,
            startedAt: Date.now(),
            parent: event.parentToolCallId,
        };
        this.calls.set(event.toolCallId, call);
        const siblings = this.byParent.get(event.parentToolCallId) ?? [];
        siblings.push(call);
        this.byParent.set(event.parentToolCallId, siblings);
        this.changed(event.parentToolCallId);
    }
    update(event: { toolCallId: string; partialResult: ToolResult }) {
        const call = this.calls.get(event.toolCallId);
        if (!call) return;
        call.result = event.partialResult;
        this.changed(call.parent);
    }
    end(event: { toolCallId: string; isError: boolean; durationMs?: number; result?: ToolResult }) {
        const call = this.calls.get(event.toolCallId);
        if (!call) return;
        call.status = event.isError ? "failed" : "done";
        call.durationMs = event.durationMs ?? Date.now() - call.startedAt;
        call.result = event.result;
        if (event.isError && event.result)
            call.error = singleLine(resultText(event.result).slice(0, 512));
        this.changed(call.parent);
    }
    children(parent: string): NestedCall[] {
        return this.byParent.get(parent) ?? [];
    }
    diffRecords(parent: string) {
        return this.children(parent)
            .filter((call) => call.result && (call.name === "edit" || call.name === "write"))
            .map(({ id, name, args, status, result }) => ({ id, name, args, status, result }));
    }
    finish() {
        for (const call of this.calls.values())
            if (call.status === "running") {
                call.status = "cancelled";
                this.changed(call.parent);
            }
    }
    clear() {
        this.calls.clear();
        this.byParent.clear();
        this.versions.clear();
    }
}

export function nestedCalls(
    args: Record<string, unknown>,
    details: unknown,
    live: readonly NestedCall[],
    partial: boolean,
    isError: boolean,
): NestedCall[] {
    const payload =
        details && typeof details === "object"
            ? (details as { calls?: unknown; luneThemeNestedDiffs?: NestedCall[] })
            : undefined;
    const saved = Array.isArray(payload?.luneThemeNestedDiffs)
        ? payload.luneThemeNestedDiffs.filter((call) => call && typeof call.name === "string")
        : [];
    const records = [...live, ...saved];
    const used = new Set<NestedCall>();
    const match = (name: string, id?: string, parameters?: unknown) => {
        const available = records.filter((call) => !used.has(call));
        const named = available.filter(
            (call) => call.name === name || name.endsWith(`.${call.name}`),
        );
        const found =
            (id ? available.find((call) => call.id === id) : undefined) ??
            (parameters === undefined
                ? named[0]
                : named.find((call) => isDeepStrictEqual(call.args, parameters)));
        if (found)
            for (const call of records)
                if (call === found || (found.id && call.id === found.id)) used.add(call);
        return found;
    };
    if (Array.isArray(payload?.calls)) {
        const described = payload.calls
            .filter((call) => call && typeof call.name === "string")
            .map((call) => {
                const record = match(call.name, call.id);
                return {
                    ...record,
                    id: record?.id ?? call.id,
                    name: call.name,
                    rendererName: record?.name,
                    args: record?.args ?? call.args,
                    status: record?.status ?? status(call.status),
                    durationMs: record?.durationMs ?? call.durationMs,
                    error: typeof call.error === "string" ? call.error : record?.error,
                };
            });
        // Codemode partial details can lag behind execution events, including an empty calls array.
        return [...described, ...live.filter((call) => !used.has(call))];
    }
    const planned = args.tool_uses;
    if (!Array.isArray(planned)) return [...live];
    return planned.map((call) => {
        const name = typeof call?.recipient_name === "string" ? call.recipient_name : "?";
        const record = match(name, undefined, call?.parameters);
        return {
            ...record,
            name,
            rendererName: record?.name,
            args: record?.args ?? call?.parameters,
            status: record?.status ?? (partial ? "running" : isError ? "cancelled" : "done"),
        };
    });
}

// One `"key": value` field; a string value may run to the end of a clipped text.
const FIELD = /\s*"((?:[^"\\]|\\.)*)"\s*:\s*(?:"((?:[^"\\]|\\.)*)(")?|([^,"}]*))\s*,?/y;
const decoded = (text: string) => {
    try {
        return JSON.parse(`"${text}"`) as string;
    } catch {
        return text;
    }
};
/**
 * Codemode clips each call's arguments, so their JSON can end mid-value. The fields before the
 * clip still name the call, the clipped one up to where it stops.
 */
function clippedArgs(text: string): Record<string, unknown> | undefined {
    if (!text.trimStart().startsWith("{")) return undefined;
    const args: Record<string, unknown> = {};
    FIELD.lastIndex = text.indexOf("{") + 1;
    for (let match = FIELD.exec(text); match?.[0]; match = FIELD.exec(text)) {
        const [, key, string, closed, other] = match;
        if (string !== undefined) {
            // A clip inside an escape leaves a lone backslash.
            args[decoded(key!)] = decoded(closed ? string : string.replace(/\\$/, ""));
            if (!closed) break;
        } else
            try {
                args[decoded(key!)] = JSON.parse(other!.trim());
            } catch {
                break;
            }
    }
    return Object.keys(args).length > 0 ? args : undefined;
}
export function nestedArgs(call: NestedCall): Record<string, unknown> | undefined {
    let args = call.args;
    if (typeof args === "string") {
        try {
            args = JSON.parse(args);
        } catch {
            return clippedArgs(args as string);
        }
    }
    return args && typeof args === "object" && !Array.isArray(args)
        ? (args as Record<string, unknown>)
        : undefined;
}
export function nestedSummary(call: NestedCall, cwd: string) {
    const args = nestedArgs(call);
    return args ? toolSummary(call.name, args, cwd) : singleLine(call.args);
}
export function nestedHref(call: NestedCall, cwd: string) {
    const args = nestedArgs(call);
    return args && toolHref(call.name, args, cwd);
}
