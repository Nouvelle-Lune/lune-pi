import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import {
    CURRENT_SESSION_VERSION,
    SessionManager,
    type SessionEntry,
    type SessionHeader,
} from "@earendil-works/pi-coding-agent";

import {
    RUN_ENTRY_TYPE,
    TURN_ENTRY_TYPE,
    WORKTREE_ENTRY_TYPE,
    type RunSnapshot,
    type RunUsage,
    type TurnRecord,
    type WorktreeEntryData,
} from "./types.ts";

/**
 * Create the run file with only its session header, then open it.
 *
 * `SessionManager.create()` names files `<timestamp>_<id>.jsonl` and writes nothing until the first
 * message; an opened file is already flushed, so every entry, the snapshot included, is written at
 * once and the file exists even when the first prompt fails before any message.
 */
export function createRunFile(
    file: string,
    header: { runId: string; cwd: string; parentSessionFile?: string },
): SessionManager {
    const sessionHeader: SessionHeader = {
        type: "session",
        version: CURRENT_SESSION_VERSION,
        id: header.runId,
        timestamp: new Date().toISOString(),
        cwd: header.cwd,
        ...(header.parentSessionFile ? { parentSession: header.parentSessionFile } : {}),
    };

    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(sessionHeader)}\n`, { flag: "wx" });

    return SessionManager.open(file, dirname(file));
}

/** A turn that the parent process did not live to record, as far as it got. */
export interface UnfinishedTurn {
    startedAt: string;
    /** When its last message was written. */
    endedAt: string;
    messages: AgentMessage[];
}

export interface RunFileState {
    snapshot: RunSnapshot;
    lastTurn: TurnRecord | undefined;
    turns: number;
    /** Set when messages follow the last recorded turn end. */
    unfinishedTurn: UnfinishedTurn | undefined;
    /** The run's unchanged worktree was removed and has not been recreated since. */
    worktreeRemoved: boolean;
    usage: RunUsage;
}

/** Open an existing run file. Pi's own `open()` would quietly start an empty session for a missing path. */
export function openRunFile(file: string): SessionManager {
    if (!existsSync(file)) {
        throw new Error(`The run file is missing: ${file}`);
    }

    return SessionManager.open(file, dirname(file));
}

export function readRunFile(file: string): RunFileState {
    return readRunEntries(openRunFile(file).getEntries(), file);
}

export function readRunEntries(entries: readonly SessionEntry[], file: string): RunFileState {
    let snapshot: RunSnapshot | undefined;
    let lastTurn: TurnRecord | undefined;
    let turns = 0;
    let unfinishedTurn: UnfinishedTurn | undefined;
    let worktreeRemoved = false;

    for (const entry of entries) {
        if (entry.type === "custom" && entry.customType === RUN_ENTRY_TYPE && !snapshot) {
            snapshot = parseSnapshot(entry.data, file);
        } else if (entry.type === "custom" && entry.customType === TURN_ENTRY_TYPE) {
            lastTurn = parseTurnRecord(entry.data, file);
            turns += 1;
            unfinishedTurn = undefined;
        } else if (entry.type === "custom" && entry.customType === WORKTREE_ENTRY_TYPE) {
            worktreeRemoved = (entry.data as WorktreeEntryData | undefined)?.removed === true;
        } else if (entry.type === "message") {
            if (entry.message.role === "user" || entry.message.role === "assistant") {
                unfinishedTurn ??= { startedAt: entry.timestamp, endedAt: "", messages: [] };
            }

            if (unfinishedTurn) {
                unfinishedTurn.endedAt = entry.timestamp;
                unfinishedTurn.messages.push(entry.message);
            }
        }
    }

    if (!snapshot) {
        throw new Error(`The run file has no ${RUN_ENTRY_TYPE} entry: ${file}`);
    }

    return {
        snapshot,
        lastTurn,
        turns,
        unfinishedTurn,
        worktreeRemoved,
        usage: usageFromEntries(entries),
    };
}

/** The model an entry names, as Pi's own cost breakdown reads it, and the usage it carries. */
interface EntryUsage {
    model?: { provider: string; id: string };
    usage: Usage;
}

/** Undefined for an entry without usage. Pi's getSessionStats() counts the same entries. */
function entryUsage(entry: SessionEntry): EntryUsage | undefined {
    if (entry.type === "usage") {
        return { model: { provider: entry.provider, id: entry.model }, usage: entry.usage };
    }

    if (entry.type === "compaction" || entry.type === "branch_summary") {
        return entry.usage && { usage: entry.usage };
    }

    if (entry.type !== "message") {
        return undefined;
    }

    const { message } = entry;

    if (message.role === "assistant") {
        const id = message.responseModel ?? message.model;

        return { model: { provider: message.provider, id }, usage: message.usage };
    }

    return message.role === "toolResult" && message.usage ? { usage: message.usage } : undefined;
}

/** Everything the run used so far. */
export function usageFromEntries(entries: readonly SessionEntry[]): RunUsage {
    const totals: RunUsage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
        cost: 0,
    };

    for (const entry of entries) {
        const usage = entryUsage(entry)?.usage;

        if (usage) {
            totals.input += usage.input;
            totals.output += usage.output;
            totals.cacheRead += usage.cacheRead;
            totals.cacheWrite += usage.cacheWrite;
            totals.cost += usage.cost.total;
        }
    }

    totals.total = totals.input + totals.output + totals.cacheRead + totals.cacheWrite;

    return totals;
}

/** What one model used. */
export interface ModelUsage {
    provider: string;
    model: string;
    usage: Usage;
}

/**
 * What the run used after its last recorded turn, by model. Usage without a model, such as that of a
 * summary, counts for `runModel`.
 *
 * The turn entries in the run file are the only bounds, so usage counts once, however often the file
 * is opened. A turn that was cut off with the parent process has no entry and counts with the next.
 */
export function usageSinceLastTurn(
    entries: readonly SessionEntry[],
    runModel: { provider: string; id: string },
): ModelUsage[] {
    const lastTurn = entries.findLastIndex(
        (entry) => entry.type === "custom" && entry.customType === TURN_ENTRY_TYPE,
    );
    const byModel = new Map<string, ModelUsage>();

    for (const entry of entries.slice(lastTurn + 1)) {
        const used = entryUsage(entry);

        // A request that failed or was cut can have a reply without any usage.
        if (!used || (used.usage.totalTokens === 0 && used.usage.cost.total === 0)) {
            continue;
        }

        const { provider, id } = used.model ?? runModel;
        const key = `${provider}/${id}`;
        const previous = byModel.get(key)?.usage;

        byModel.set(key, {
            provider,
            model: id,
            usage: previous ? addUsage(previous, used.usage) : used.usage,
        });
    }

    return [...byModel.values()];
}

function addUsage(first: Usage, second: Usage): Usage {
    return {
        input: first.input + second.input,
        output: first.output + second.output,
        cacheRead: first.cacheRead + second.cacheRead,
        cacheWrite: first.cacheWrite + second.cacheWrite,
        totalTokens: first.totalTokens + second.totalTokens,
        cost: {
            input: first.cost.input + second.cost.input,
            output: first.cost.output + second.cost.output,
            cacheRead: first.cost.cacheRead + second.cost.cacheRead,
            cacheWrite: first.cost.cacheWrite + second.cost.cacheWrite,
            total: first.cost.total + second.cost.total,
        },
    };
}

/** Every message of the run, in order; a run session never branches. */
export function transcriptMessages(entries: readonly SessionEntry[]): AgentMessage[] {
    const messages: AgentMessage[] = [];

    for (const entry of entries) {
        if (entry.type === "message") {
            messages.push(entry.message);
        }
    }

    return messages;
}

function parseSnapshot(data: unknown, file: string): RunSnapshot {
    const snapshot = data as Partial<RunSnapshot> | undefined;

    if (
        !snapshot ||
        typeof snapshot.runId !== "string" ||
        typeof snapshot.name !== "string" ||
        (snapshot.title !== undefined && typeof snapshot.title !== "string") ||
        typeof snapshot.task !== "string" ||
        typeof snapshot.model !== "string" ||
        typeof snapshot.cwd !== "string" ||
        !Array.isArray(snapshot.tools) ||
        (snapshot.skills !== undefined && !Array.isArray(snapshot.skills)) ||
        (snapshot.isolation !== "shared" && snapshot.isolation !== "worktree")
    ) {
        throw new Error(`The run file has an invalid ${RUN_ENTRY_TYPE} entry: ${file}`);
    }

    return snapshot as RunSnapshot;
}

function parseTurnRecord(data: unknown, file: string): TurnRecord {
    const record = data as Partial<TurnRecord> | undefined;

    if (
        !record ||
        (record.state !== "idle" && record.state !== "failed" && record.state !== "interrupted")
    ) {
        throw new Error(`The run file has an invalid ${TURN_ENTRY_TYPE} entry: ${file}`);
    }

    return record as TurnRecord;
}
