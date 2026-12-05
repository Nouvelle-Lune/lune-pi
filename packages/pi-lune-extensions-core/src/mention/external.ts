import type { Stats } from "node:fs";
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseAgySession, readAgyConversations, type AgyConversationList } from "./agy.ts";
import { parseClaudeSession } from "./claude.ts";
import { parseCodexSession } from "./codex.ts";
import { jsonl, string } from "./jsonl.ts";
import {
    SOURCE_NAMES,
    type ExternalSession,
    type LocalSession,
    type SessionSource,
} from "./session.ts";
import type { SessionFile } from "./session-index.ts";

type ExternalSource = Exclude<SessionSource, "pi">;

const SOURCES: readonly ExternalSource[] = ["codex", "claude", "agy"];

interface FileOptions {
    /** For a transcript that does not hold its own session id. */
    id?: string;
    current?: (session: LocalSession) => LocalSession;
    currentVersion?: string;
}

/**
 * Codex, Claude Code and Antigravity session files. The Codex title index and the Antigravity
 * conversation lists are cached per Pi session.
 */
export class ExternalSessions {
    private readonly codexHome = resolve(process.env["CODEX_HOME"] ?? join(homedir(), ".codex"));
    private readonly claudeHome = resolve(
        process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"),
    );
    // Antigravity has no environment variable for its folders.
    private readonly geminiHome = join(homedir(), ".gemini");
    /** The CLI and the app each keep their own conversation list and transcripts. */
    private readonly agyHomes = ["antigravity-cli", "antigravity"].map((name) =>
        join(this.geminiHome, name),
    );
    private titleIndex: { version: string; names: Map<string, string> } | undefined;
    private readonly agyIndexes = new Map<string, { version: string; list: AgyConversationList }>();

    async list(signal: AbortSignal, report: (error: unknown) => void): Promise<SessionFile[]> {
        const errors: Error[] = [];
        const results = await Promise.all(
            SOURCES.map(async (source) => {
                try {
                    return await this.files(source, signal, errors);
                } catch (error) {
                    signal.throwIfAborted();
                    errors.push(fileError(source, this.home(source), error));
                    return [];
                }
            }),
        );
        signal.throwIfAborted();
        if (errors.length > 0) {
            report(new AggregateError(errors, errors.map((error) => error.message).join("\n")));
        }
        return results.flat();
    }

    clear(): void {
        this.titleIndex = undefined;
        this.agyIndexes.clear();
    }

    private home(source: ExternalSource): string {
        return source === "codex"
            ? this.codexHome
            : source === "claude"
              ? this.claudeHome
              : this.geminiHome;
    }

    private async files(
        source: ExternalSource,
        signal: AbortSignal,
        errors: Error[],
    ): Promise<SessionFile[]> {
        if (source === "agy") return this.agyFiles(signal, errors);
        const paths = await this.paths(source);
        let options: FileOptions = {};
        if (source === "codex") {
            const names = await this.codexNames(signal);
            options = {
                // Codex keeps titles in its own index, so a rename does not change the rollout.
                current: (session) => {
                    const name = names.get(session.id);
                    // The same object keeps autocomplete's search cache for the session.
                    return name === session.name ? session : { ...session, name };
                },
                currentVersion: this.titleIndex?.version,
            };
        }
        const files = await Promise.all(
            paths.map(async (path) => {
                try {
                    return externalFile(source, path, await stat(path), options);
                } catch (error) {
                    // Removed since the directory was listed.
                    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                        errors.push(fileError(source, path, error));
                    }
                    return undefined;
                }
            }),
        );
        return files.filter((file) => file !== undefined);
    }

    private async paths(source: Exclude<ExternalSource, "agy">): Promise<string[]> {
        const root = join(
            source === "codex" ? this.codexHome : this.claudeHome,
            source === "codex" ? "sessions" : "projects",
        );
        let projects: string[];
        try {
            if (source === "codex") {
                return (await readdir(root, { recursive: true }))
                    .filter((file) => /^rollout-.+\.jsonl$/.test(basename(file)))
                    .map((file) => join(root, file));
            }
            projects = (await readdir(root, { withFileTypes: true }))
                .filter((entry) => entry.isDirectory())
                .map((entry) => join(root, entry.name));
        } catch (error) {
            // Neither external tool is required to be installed; only an absent store is empty.
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw error;
        }
        // Subagents and tool-result stores are nested below the main files; never traverse them.
        const files = await Promise.all(
            projects.map(async (project) =>
                (await readdir(project, { withFileTypes: true }))
                    .filter(
                        (entry) =>
                            entry.isFile() &&
                            entry.name.endsWith(".jsonl") &&
                            !entry.name.startsWith("agent-"),
                    )
                    .map((entry) => join(project, entry.name)),
            ),
        );
        return files.flat();
    }

    private async codexNames(signal: AbortSignal): Promise<Map<string, string>> {
        const path = join(this.codexHome, "session_index.jsonl");
        let content: string;
        let version: string;
        try {
            version = fileVersion(await stat(path));
            if (this.titleIndex?.version === version) return this.titleIndex.names;
            content = await readFile(path, { encoding: "utf8", signal });
        } catch (error) {
            // The title index is optional; the rollout itself owns the session and its messages.
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                this.titleIndex = undefined;
                return new Map();
            }
            throw error;
        }
        const names = new Map<string, string>();
        try {
            for (const record of jsonl(content, path)) {
                names.set(
                    string(record.id, "session_index.id"),
                    string(record.thread_name, "thread_name"),
                );
            }
        } catch {
            // TODO: Record Codex title parser errors in Core Log when it is available.
            names.clear();
        }
        if (!signal.aborted) this.titleIndex = { version, names };
        return names;
    }

    private async agyFiles(signal: AbortSignal, errors: Error[]): Promise<SessionFile[]> {
        const files = await Promise.all(
            this.agyHomes.map(async (home) => {
                try {
                    return await this.agyHomeFiles(home, signal, errors);
                } catch (error) {
                    signal.throwIfAborted();
                    errors.push(fileError("agy", home, error));
                    return [];
                }
            }),
        );
        return files.flat();
    }

    private async agyHomeFiles(
        home: string,
        signal: AbortSignal,
        errors: Error[],
    ): Promise<SessionFile[]> {
        const database = join(home, "conversation_summaries.db");
        const index = await this.agyConversations(database, signal);
        if (!index) return [];
        for (const error of index.list.errors) errors.push(fileError("agy", database, error));
        const files = await Promise.all(
            index.list.conversations.map(async ({ id, title, cwd }) => {
                const path = join(
                    home,
                    "brain",
                    id,
                    ".system_generated",
                    "logs",
                    "transcript_full.jsonl",
                );
                try {
                    return externalFile("agy", path, await stat(path), {
                        id,
                        // The title and workspace live in the conversation list, not the transcript.
                        current: (session) => {
                            const name = title || undefined;
                            return name === session.name && cwd === session.cwd
                                ? session
                                : { ...session, name, cwd };
                        },
                        currentVersion: index.version,
                    });
                } catch (error) {
                    // A conversation can be listed before its first step is written, and the app's
                    // list also names the CLI's conversations, whose transcripts stay with the CLI.
                    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
                        errors.push(fileError("agy", path, error));
                    }
                    return undefined;
                }
            }),
        );
        return files.filter((file) => file !== undefined);
    }

    private async agyConversations(
        database: string,
        signal: AbortSignal,
    ): Promise<{ version: string; list: AgyConversationList } | undefined> {
        let version: string;
        try {
            // Antigravity writes the list in WAL mode, so a change can touch the log file only.
            version = `${fileVersion(await stat(database))}|${await walVersion(`${database}-wal`)}`;
        } catch (error) {
            // Antigravity is not required to be installed; only an absent list is empty.
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
                this.agyIndexes.delete(database);
                return undefined;
            }
            throw error;
        }
        const cached = this.agyIndexes.get(database);
        if (cached?.version === version) return cached;
        const index = { version, list: await readAgyConversations(database) };
        if (!signal.aborted) this.agyIndexes.set(database, index);
        return index;
    }
}

function fileVersion(stats: Stats): string {
    return `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
}

async function walVersion(path: string): Promise<string> {
    try {
        return fileVersion(await stat(path));
    } catch (error) {
        // SQLite removes the log file when the last connection closes.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw error;
    }
}

function externalFile(
    source: ExternalSource,
    path: string,
    stats: Stats,
    options: FileOptions,
): SessionFile {
    return {
        path,
        stats,
        label: SOURCE_NAMES[source],
        currentVersion: options.currentVersion,
        async read(signal) {
            const content = await readFile(path, { encoding: "utf8", signal });
            return parseExternalSession(source, content, path, options.id)?.session;
        },
        current: options.current,
    };
}

/** `id` names the session of a source whose transcript does not hold it: Antigravity. */
export function parseExternalSession(
    source: ExternalSource,
    content: string,
    path: string,
    id?: string,
): ExternalSession | undefined {
    if (source === "agy" && id === undefined) {
        throw new Error(`Antigravity transcript ${path} needs its conversation id`);
    }
    try {
        return source === "codex"
            ? parseCodexSession(content, path)
            : source === "claude"
              ? parseClaudeSession(content, path)
              : parseAgySession(content, path, id!);
    } catch {
        // TODO: Record external session parser errors in Core Log when it is available.
        return undefined;
    }
}

function fileError(source: ExternalSource, path: string, error: unknown): Error {
    const message = error instanceof Error ? error.message : String(error);
    return new Error(`${SOURCE_NAMES[source]}: ${path}: ${message}`, { cause: error });
}
