import type { Stats } from "node:fs";
import { mkdir, open, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { DatabaseSync, SQLInputValue, StatementSync } from "node:sqlite";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { INDEX_BUDGET_MB, megabytes } from "./budget.ts";
import {
    excerptAround,
    FIELD_WEIGHTS,
    metadataFields,
    rankSessions,
    words,
    type WordMatch,
} from "./search.ts";
import type { LocalSession, ReadSession } from "./session.ts";

/** Raise when the tables or what a reader takes from a session file change. */
const SCHEMA_VERSION = 1;
/** Another Pi process holds the write lock only while it stores one session. */
const BUSY_TIMEOUT_MS = 2_000;
/** SQLite cuts the write-ahead log back to this after a checkpoint. */
const LOG_LIMIT_BYTES = megabytes(4);
/** SQLITE_CORRUPT and SQLITE_NOTADB. */
const DAMAGED = new Set([11, 26]);

/**
 * `sessions.text` is deflated, and null where the budget left it out. `words` holds what
 * words() found, separated by spaces, so SQLite only has to split at them: its `ascii`
 * tokenizer takes every other non-ASCII character as part of a word.
 */
const SCHEMA = `
    DROP TABLE IF EXISTS sessions;
    DROP TABLE IF EXISTS words;
    CREATE TABLE sessions (
        id INTEGER PRIMARY KEY,
        path TEXT NOT NULL UNIQUE,
        version TEXT NOT NULL,
        session TEXT,
        text_bytes INTEGER NOT NULL,
        text BLOB
    ) STRICT;
    CREATE VIRTUAL TABLE words USING fts5(
        title, project, source, body,
        content='', contentless_delete=1, tokenize='ascii'
    );
    PRAGMA user_version = ${SCHEMA_VERSION};
`;

export function sessionStoreFile(agentDir = getAgentDir()): string {
    return join(agentDir, "lune-cache", "session-index.db");
}

/** A file with the same inode, size and modification time reads the same. */
export function fileVersion(stats: Stats): string {
    return `${stats.ino}:${stats.size}:${stats.mtimeMs}`;
}

/** A session file a source found, read only when the store has no entry for its version. */
export interface SessionFile {
    readonly path: string;
    readonly stats: Stats;
    /** Names the source in read errors. */
    readonly label: string;
    /** The session in the file; undefined when the file holds none to list. */
    read(signal: AbortSignal): Promise<ReadSession | undefined>;
    /** The session with state kept outside its file, such as a Codex title, applied. */
    current?(session: LocalSession): LocalSession;
}

export interface SessionScan {
    /** The listed sessions, in the order of the files. */
    sessions: LocalSession[];
    errors: Error[];
}

interface Entry {
    id: number;
    version: string;
    /** Absent for a file without a listable session, so it is not read again until it changes. */
    session: LocalSession | undefined;
    /** Size of the message text, also when the budget left the text out. */
    textBytes: number;
    hasText: boolean;
}

/**
 * What the catalog read from each session file, in one SQLite database that every Pi process
 * shares. Listing a session means reading its file in full, and the session stores reach
 * gigabytes because of tool output that neither the list nor the search uses.
 *
 * The database mirrors the session files, so it grows only with them: a changed file replaces
 * its entry and a deleted file takes its entry along. The budget bounds it beyond that. The
 * newest sessions keep their message text until it is used up; older ones stay listed and are
 * found by title, project and source.
 *
 * Only the list is held in memory. A search reads the word index from disk, and a changed
 * session rewrites only its own entry.
 */
export class SessionStore {
    private readonly file: string;
    private readonly report: (error: unknown) => void;
    /** Bytes of message text to keep; a change applies at the next scan. */
    budget: number;
    private database: Database | undefined;
    private entries = new Map<string, Entry>();
    /** SQLite's counter of commits by other connections. */
    private dataVersion: number | undefined;

    constructor(
        file: string,
        report: (error: unknown) => void,
        budget = megabytes(INDEX_BUDGET_MB),
    ) {
        this.file = file;
        this.report = report;
        this.budget = budget;
    }

    /**
     * Lists the sessions of `files`, reading those that are new or changed since any Pi process
     * last read them, one at a time to bound memory for large transcripts. Every session is
     * stored as soon as it is read, so an interrupted scan continues where it stopped.
     */
    async scan(files: readonly SessionFile[], signal: AbortSignal): Promise<SessionScan> {
        try {
            return await this.update(files, signal);
        } catch (error) {
            signal.throwIfAborted();
            if (!isDamaged(error)) throw error;
            this.report(damagedError(this.file, error));
            this.close();
            await removeDatabase(this.file);
            signal.throwIfAborted();
            return this.update(files, signal);
        }
    }

    /** Keyword search over `sessions`, best first; see rankSessions(). */
    search(sessions: readonly LocalSession[], query: string): LocalSession[] {
        return rankSessions(sessions, query, (word) => {
            const matches = this.database?.matches(word);
            return (session) => matches?.get(this.entries.get(session.path)?.id ?? -1);
        });
    }

    /** The message text around the keywords that the session's row does not show. */
    excerpt(session: LocalSession, query: string): string | undefined {
        const entry = this.entries.get(session.path);
        if (!entry?.hasText || !this.database) return undefined;
        return excerptAround(session, query, () => this.database!.text(entry.id));
    }

    close(): void {
        this.database?.close();
        this.database = undefined;
        this.entries = new Map();
        this.dataVersion = undefined;
    }

    private async update(files: readonly SessionFile[], signal: AbortSignal): Promise<SessionScan> {
        const database = (this.database ??= await this.open(signal));
        if (signal.aborted) this.close();
        signal.throwIfAborted();
        const dataVersion = database.dataVersion();
        if (dataVersion !== this.dataVersion) {
            this.entries = database.entries();
            this.dataVersion = dataVersion;
        }
        const sessions = new Array<LocalSession | undefined>(files.length);
        const errors: Error[] = [];
        const newestFirst = files
            .map((_, position) => position)
            .sort((left, right) => files[right]!.stats.mtimeMs - files[left]!.stats.mtimeMs);
        let freed = false;
        let used = 0;
        for (const position of newestFirst) {
            signal.throwIfAborted();
            const file = files[position]!;
            const version = fileVersion(file.stats);
            const fits = (entry: Entry) => used + entry.textBytes <= this.budget;
            const usable = (entry: Entry | undefined) =>
                entry?.version === version && (entry.hasText || !fits(entry)) ? entry : undefined;
            let entry =
                usable(this.entries.get(file.path)) ??
                // Another Pi process can have read the file since this scan began.
                usable(database.entry(file.path));
            if (!entry) {
                let read: ReadSession | undefined;
                try {
                    read = await file.read(signal);
                } catch (error) {
                    signal.throwIfAborted();
                    // Removed since the directory was listed.
                    if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
                    const message = error instanceof Error ? error.message : String(error);
                    errors.push(
                        new Error(`${file.label}: ${file.path}: ${message}`, { cause: error }),
                    );
                    continue;
                }
                // The store is closed once the signal aborts.
                signal.throwIfAborted();
                entry = database.put(file.path, version, read, this.budget - used);
            } else if (entry.hasText && !fits(entry)) {
                entry = database.dropText(entry);
                freed = true;
            }
            used += entry.textBytes;
            const session = entry.session && file.current?.(entry.session);
            if (session && session !== entry.session) entry = database.describe(entry, session);
            this.entries.set(file.path, entry);
            sessions[position] = entry.session;
        }
        freed = (await this.removeDeleted(database, files, signal)) || freed;
        signal.throwIfAborted();
        if (freed) database.shrink();
        return { sessions: sessions.filter((session) => session !== undefined), errors };
    }

    /**
     * Removes the entries of files that are gone. A file this process did not list can belong
     * to a Pi process with other session folders, so only a missing file counts.
     */
    private async removeDeleted(
        database: Database,
        files: readonly SessionFile[],
        signal: AbortSignal,
    ): Promise<boolean> {
        const listed = new Set(files.map((file) => file.path));
        let removed = false;
        for (const [path, entry] of [...this.entries]) {
            if (listed.has(path) || !(await isMissing(path))) continue;
            signal.throwIfAborted();
            database.remove(entry);
            this.entries.delete(path);
            removed = true;
        }
        return removed;
    }

    private async open(signal: AbortSignal): Promise<Database> {
        // Loaded on first use, so that importing Core never needs SQLite.
        const { DatabaseSync } = await import("node:sqlite");
        signal.throwIfAborted();
        try {
            await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
            // Owner-only, which SQLite copies to its log files: it holds the message text of
            // every session.
            await (await open(this.file, "a", 0o600)).close();
            // The index before this database held the same text, and nothing reads it any more.
            await rm(join(dirname(this.file), "session-index.json"), { force: true });
            signal.throwIfAborted();
            return new Database(new DatabaseSync(this.file));
        } catch (error) {
            signal.throwIfAborted();
            if (isDamaged(error)) throw error;
            // The list then costs a full read in every Pi process, but it works.
            this.report(error);
            return new Database(new DatabaseSync(":memory:"));
        }
    }
}

/** The SQL behind SessionStore. */
class Database {
    private readonly db: DatabaseSync;
    private readonly statements = new Map<string, StatementSync>();

    constructor(db: DatabaseSync) {
        this.db = db;
        try {
            // auto_vacuum only takes effect before the first table exists.
            db.exec(`
                PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};
                PRAGMA auto_vacuum = INCREMENTAL;
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;
                PRAGMA journal_size_limit = ${LOG_LIMIT_BYTES};
            `);
            if (this.schemaVersion() !== SCHEMA_VERSION) {
                this.transaction(() => {
                    // Another process can have created the tables while this one waited.
                    if (this.schemaVersion() !== SCHEMA_VERSION) db.exec(SCHEMA);
                });
            }
        } catch (error) {
            db.close();
            throw error;
        }
    }

    close(): void {
        this.db.close();
    }

    dataVersion(): number {
        return this.sql("PRAGMA data_version").get()!["data_version"] as number;
    }

    entries(): Map<string, Entry> {
        const rows = this.sql(`SELECT ${ENTRY_COLUMNS} FROM sessions`).all();
        return new Map(rows.map((row) => [row["path"] as string, entryOf(row)]));
    }

    entry(path: string): Entry | undefined {
        const row = this.sql(`SELECT ${ENTRY_COLUMNS} FROM sessions WHERE path = ?`).get(path);
        return row && entryOf(row);
    }

    /** Stores what was read from a file, with the text when it takes at most `room` bytes. */
    put(path: string, version: string, read: ReadSession | undefined, room: number): Entry {
        const text = read?.text ?? "";
        const textBytes = Buffer.byteLength(text);
        const kept = textBytes <= room ? text : undefined;
        const session = read?.session;
        return this.transaction(() => {
            const row = this.sql(
                `INSERT INTO sessions (path, version, session, text_bytes, text)
                 VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT (path) DO UPDATE SET version = excluded.version,
                     session = excluded.session, text_bytes = excluded.text_bytes,
                     text = excluded.text
                 RETURNING id`,
            ).get(
                path,
                version,
                session ? JSON.stringify(session) : null,
                textBytes,
                kept === undefined ? null : deflateRawSync(kept),
            )!;
            const id = row["id"] as number;
            this.indexWords(id, session, kept ?? "");
            return { id, version, session, textBytes, hasText: kept !== undefined };
        });
    }

    /** Replaces the title and project of a session whose text did not change. */
    describe(entry: Entry, session: LocalSession): Entry {
        return this.transaction(() => {
            this.run(
                "UPDATE sessions SET session = ? WHERE id = ?",
                JSON.stringify(session),
                entry.id,
            );
            this.indexWords(entry.id, session, this.text(entry.id));
            return { ...entry, session };
        });
    }

    dropText(entry: Entry): Entry {
        return this.transaction(() => {
            this.run("UPDATE sessions SET text = NULL WHERE id = ?", entry.id);
            this.indexWords(entry.id, entry.session, "");
            return { ...entry, hasText: false };
        });
    }

    remove(entry: Entry): void {
        this.transaction(() => {
            this.run("DELETE FROM sessions WHERE id = ?", entry.id);
            this.run("DELETE FROM words WHERE rowid = ?", entry.id);
        });
    }

    /** Gives the space of removed text back to the file system. */
    shrink(): void {
        this.db.exec("PRAGMA incremental_vacuum");
    }

    text(id: number): string {
        const text = this.sql("SELECT text FROM sessions WHERE id = ?").get(id)?.["text"];
        return text ? inflateRawSync(text as Uint8Array).toString("utf8") : "";
    }

    /**
     * The sessions with a word that `word` starts, by id. All such words count as one term, so
     * a short keyword is not counted once for each word it starts. The word itself counts again
     * as a term of its own, which ranks it above the longer ones.
     */
    matches(word: string): Map<number, WordMatch> {
        const weights = FIELD_WEIGHTS.join(", ");
        const scored = this.sql(
            `SELECT rowid AS id, -bm25(words, ${weights}) AS score FROM words WHERE words MATCH ?`,
        );
        const found = new Map<number, WordMatch>();
        for (const row of scored.all(`"${word}"*`)) {
            found.set(row["id"] as number, { score: row["score"] as number, metadata: false });
        }
        for (const row of scored.all(`"${word}"`)) {
            const match = found.get(row["id"] as number);
            if (match) match.score += row["score"] as number;
        }
        const inMetadata = this.sql("SELECT rowid AS id FROM words WHERE words MATCH ?");
        for (const row of inMetadata.all(`{title project source} : "${word}"*`)) {
            const match = found.get(row["id"] as number);
            if (match) match.metadata = true;
        }
        return found;
    }

    private indexWords(id: number, session: LocalSession | undefined, text: string): void {
        this.run("DELETE FROM words WHERE rowid = ?", id);
        if (!session) return;
        const fields = [...metadataFields(session), text].map((field) => words(field).join(" "));
        this.run(
            "INSERT INTO words (rowid, title, project, source, body) VALUES (?, ?, ?, ?, ?)",
            id,
            ...fields,
        );
    }

    private schemaVersion(): number {
        return this.sql("PRAGMA user_version").get()!["user_version"] as number;
    }

    private transaction<T>(run: () => T): T {
        this.db.exec("BEGIN IMMEDIATE");
        try {
            const result = run();
            this.db.exec("COMMIT");
            return result;
        } catch (error) {
            // SQLite ends the transaction itself after some errors, such as a full disk.
            if (this.db.isTransaction) this.db.exec("ROLLBACK");
            throw error;
        }
    }

    private run(source: string, ...values: SQLInputValue[]): void {
        const statement = this.sql(source);
        // run() also returns the last row id, and the ids that FTS5 gives its own rows do not
        // fit a number, which would throw.
        statement.setReadBigInts(true);
        statement.run(...values);
    }

    private sql(source: string): StatementSync {
        let statement = this.statements.get(source);
        if (!statement) {
            statement = this.db.prepare(source);
            this.statements.set(source, statement);
        }
        return statement;
    }
}

const ENTRY_COLUMNS = "id, path, version, session, text_bytes, text IS NOT NULL AS has_text";

function entryOf(row: Record<string, unknown>): Entry {
    return {
        id: row["id"] as number,
        version: row["version"] as string,
        session: row["session"] === null ? undefined : storedSession(row["session"] as string),
        textBytes: row["text_bytes"] as number,
        hasText: row["has_text"] === 1,
    };
}

function storedSession(json: string): LocalSession {
    const session = JSON.parse(json) as Omit<LocalSession, "created" | "modified"> & {
        created: string | null;
        modified: string | null;
    };
    // JSON writes an invalid date as null and leaves out a missing name.
    return {
        ...session,
        name: session.name,
        created: new Date(session.created ?? Number.NaN),
        modified: new Date(session.modified ?? Number.NaN),
    };
}

async function isMissing(path: string): Promise<boolean> {
    try {
        await stat(path);
        return false;
    } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
}

function isDamaged(error: unknown): boolean {
    const code = (error as { errcode?: unknown } | undefined)?.errcode;
    // The low byte is the primary code of an extended one.
    return typeof code === "number" && DAMAGED.has(code & 0xff);
}

function damagedError(file: string, cause: unknown): Error {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return new Error(`${file}: damaged session index, rebuilding it: ${reason}`, { cause });
}

async function removeDatabase(file: string): Promise<void> {
    for (const suffix of ["", "-wal", "-shm"]) await rm(file + suffix, { force: true });
}
