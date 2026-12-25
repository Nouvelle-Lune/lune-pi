import { createReadStream, type Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { ReadSession } from "./session.ts";
import type { SessionFile } from "./session-store.ts";
import { requestEnds } from "./text.ts";

/**
 * Pi session files, read as `SessionManager.listAll` reads them. listAll keeps no cache and
 * reads every file again on each call; these are read through the session store.
 */
export class PiSessions {
    private readonly sessionDir: string;

    constructor(sessionDir: string) {
        this.sessionDir = sessionDir;
    }

    async list(signal: AbortSignal): Promise<SessionFile[]> {
        return (await sessionFiles(this.sessionDir, signal)).map(({ path, stats }) => ({
            path,
            stats,
            label: "Pi",
            read: (readSignal) => readSession(path, stats, readSignal),
        }));
    }
}

interface StatFile {
    path: string;
    stats: Stats;
}

/**
 * Matches the "all" scope of /resume: the default store keeps one folder per project under
 * the agent's sessions root, and a custom session directory holds every session itself.
 * The order is listAll's, so sessions with equal activity times keep its order.
 */
async function sessionFiles(sessionDir: string, signal: AbortSignal): Promise<StatFile[]> {
    const root = join(getAgentDir(), "sessions");
    if (sessionDir !== "" && resolve(dirname(sessionDir)) !== resolve(root)) {
        const names = (await jsonlFiles(sessionDir)).sort((a, b) => b.localeCompare(a));
        return withStats(
            names.map((name) => join(sessionDir, name)),
            signal,
        );
    }
    let projects: string[];
    try {
        projects = (await readdir(root, { withFileTypes: true }))
            .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
            .map((entry) => join(root, entry.name));
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
    }
    const paths = await Promise.all(
        projects.map(async (project) =>
            (await jsonlFiles(project)).map((name) => join(project, name)),
        ),
    );
    const files = await withStats(paths.flat(), signal);
    return files.sort(
        (a, b) =>
            b.stats.mtimeMs - a.stats.mtimeMs || basename(b.path).localeCompare(basename(a.path)),
    );
}

async function jsonlFiles(directory: string): Promise<string[]> {
    try {
        return (await readdir(directory)).filter((name) => name.endsWith(".jsonl"));
    } catch (error) {
        // A project entry may be a link to a file, and a custom store may not exist yet.
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return [];
        throw error;
    }
}

async function withStats(paths: readonly string[], signal: AbortSignal): Promise<StatFile[]> {
    const files = await Promise.all(
        paths.map(async (path) => {
            try {
                return { path, stats: await stat(path) };
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
                throw error;
            }
        }),
    );
    signal.throwIfAborted();
    return files.filter((file) => file !== undefined);
}

/** Reads what Pi's buildSessionInfo does; undefined where it returns null. */
async function readSession(
    path: string,
    stats: Stats,
    signal: AbortSignal,
): Promise<ReadSession | undefined> {
    let header: Record<string, unknown> | undefined;
    let name: string | undefined;
    let messageCount = 0;
    let lastActivity: number | undefined;
    const texts: string[] = [];
    const requests: string[] = [];
    signal.throwIfAborted();
    const input = createReadStream(path, { encoding: "utf8" });
    // Cancel readline, not the stream: a pending open, read or close can still fail after
    // readline has removed its error listener. Own those errors until the file actually closes.
    const closed = new Promise<void>((resolve) => input.once("close", resolve));
    let failure: Error | undefined;
    const onError = (error: Error) => {
        failure = error;
    };
    input.once("error", onError);
    const lines = createInterface({ input, crlfDelay: Infinity, signal });
    try {
        for await (const line of lines) {
            signal.throwIfAborted();
            const entry = parseLine(line);
            if (!entry) continue;
            if (!header) {
                if (entry["type"] !== "session" || typeof entry["id"] !== "string") break;
                header = entry;
                continue;
            }
            if (entry["type"] === "session_info") {
                const value = entry["name"];
                name = (typeof value === "string" ? value.trim() : "") || undefined;
            }
            if (entry["type"] !== "message") continue;
            messageCount++;
            const message = entry["message"];
            if (!isRecord(message) || !("content" in message)) continue;
            if (message["role"] !== "user" && message["role"] !== "assistant") continue;
            const timestamp = message["timestamp"];
            const activity = typeof timestamp === "number" ? timestamp : timeOf(entry["timestamp"]);
            if (activity !== undefined) lastActivity = Math.max(lastActivity ?? 0, activity);
            const text = textOf(message["content"]);
            if (!text) continue;
            texts.push(text);
            if (message["role"] === "user") requests.push(text);
        }
    } finally {
        lines.close();
        input.destroy();
        await closed;
        input.off("error", onError);
    }
    signal.throwIfAborted();
    if (failure) throw failure;
    if (!header) return undefined;
    const headerTime =
        typeof header["timestamp"] === "string" ? timeOf(header["timestamp"]) : undefined;
    return {
        session: {
            source: "pi",
            path,
            id: header["id"] as string,
            cwd: typeof header["cwd"] === "string" ? header["cwd"] : "",
            name,
            created: new Date(header["timestamp"] as string),
            modified:
                lastActivity !== undefined && lastActivity > 0
                    ? new Date(lastActivity)
                    : headerTime !== undefined
                      ? new Date(headerTime)
                      : stats.mtime,
            messageCount,
            ...requestEnds(requests),
        },
        text: texts.join(" "),
    };
}

// Pi skips malformed lines too; the last line can be cut off while Pi appends to the file.
function parseLine(line: string): Record<string, unknown> | undefined {
    if (!line.trim()) return undefined;
    try {
        const entry: unknown = JSON.parse(line);
        return isRecord(entry) ? entry : undefined;
    } catch {
        return undefined;
    }
}

function textOf(content: unknown): string {
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
        .filter(
            (block): block is Record<string, unknown> =>
                isRecord(block) && block["type"] === "text",
        )
        .map((block) => block["text"])
        .join(" ");
}

function timeOf(value: unknown): number | undefined {
    const time = new Date(value as string).getTime();
    return Number.isNaN(time) ? undefined : time;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
