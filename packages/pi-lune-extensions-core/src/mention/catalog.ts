import { INDEX_BUDGET_MB, megabytes } from "./budget.ts";
import { ExternalSessions } from "./external.ts";
import { PiSessions } from "./pi.ts";
import type { LocalSession } from "./session.ts";
import { SessionStore, sessionStoreFile } from "./session-store.ts";

/** A list older than this is reloaded in the background on the next lookup. */
const REFRESH_AFTER_MS = 60_000;

/**
 * The local Pi, Codex, Claude Code and Antigravity main sessions, newest activity first. Each
 * load asks for the budget again, so a changed setting applies to the next load.
 *
 * Every load checks each session file and reads only those that changed since a Pi process
 * last stored them. Lookups serve the cached list and reload it in the background. The owner disposes
 * the catalog on session shutdown; a load that finishes later is discarded.
 */
export class SessionCatalog {
    private readonly onBackgroundError: (error: unknown) => void;
    private readonly budget: () => Promise<number>;
    private readonly abort = new AbortController();
    private readonly store: SessionStore;
    private readonly pi: PiSessions;
    private readonly external = new ExternalSessions();
    private sessions: readonly LocalSession[] = [];
    private loaded = false;
    private loadedAt = 0;
    private loading: Promise<readonly LocalSession[]> | undefined;
    private lookUpFailed = false;

    /** `budget` gives the bytes of message text to keep searchable. */
    constructor(
        sessionDir: string,
        onBackgroundError: (error: unknown) => void,
        budget: () => Promise<number> = async () => megabytes(INDEX_BUDGET_MB),
    ) {
        this.pi = new PiSessions(sessionDir);
        this.onBackgroundError = onBackgroundError;
        this.budget = budget;
        this.store = new SessionStore(sessionStoreFile(), onBackgroundError);
    }

    /** The cached list, empty before the first load. A stale list starts a background reload. */
    snapshot(): readonly LocalSession[] {
        if (Date.now() - this.loadedAt > REFRESH_AFTER_MS) this.refreshInBackground();
        return this.sessions;
    }

    /** Waits only for the first load; later lookups return the cached list at once. */
    async list(): Promise<readonly LocalSession[]> {
        return this.loaded ? this.snapshot() : this.reload();
    }

    /**
     * Settles when the first load does or when `signal` aborts. Whoever started the load
     * handles its failure, so a waiting caller only reads snapshot() again.
     *
     * A failed first load is retried here. snapshot() only retries a stale list, and `@@`
     * would otherwise stay empty for a minute after a transient read error.
     */
    async whenLoaded(signal: AbortSignal): Promise<void> {
        if (this.loaded) return;
        this.refreshInBackground();
        const loading = this.loading;
        if (!loading || signal.aborted) return;
        await new Promise<void>((resolve) => {
            const settle = () => {
                signal.removeEventListener("abort", settle);
                resolve();
            };
            signal.addEventListener("abort", settle, { once: true });
            loading.then(settle, settle);
        });
    }

    /** Concurrent callers share one load. */
    reload(): Promise<readonly LocalSession[]> {
        this.loadedAt = Date.now();
        this.loading ??= this.load().finally(() => {
            this.loading = undefined;
        });
        return this.loading;
    }

    /** The listed sessions with messages that match `query`, best first. */
    search(query: string, excludePath: string | undefined): readonly LocalSession[] {
        const sessions = this.snapshot().filter(
            (session) => session.messageCount > 0 && session.path !== excludePath,
        );
        return this.lookUp(() => this.store.search(sessions, query)) ?? [];
    }

    /** The message text that `query` matched, when the session's row does not show it. */
    excerpt(session: LocalSession, query: string): string | undefined {
        return this.lookUp(() => this.store.excerpt(session, query));
    }

    dispose(): void {
        this.abort.abort();
        this.external.clear();
        this.store.close();
    }

    /**
     * A row asks for its excerpt while Pi draws it, where a failed read must not end Pi. Rows
     * are drawn again on every key, so a failure is reported once.
     */
    private lookUp<T>(read: () => T): T | undefined {
        try {
            return read();
        } catch (error) {
            if (!this.lookUpFailed) this.onBackgroundError(error);
            this.lookUpFailed = true;
            return undefined;
        }
    }

    private async load(): Promise<readonly LocalSession[]> {
        const signal = this.abort.signal;
        // Settings that cannot be read are reported where they are edited; the session list
        // keeps working with the default size instead.
        this.store.budget = await this.budget().catch(() => megabytes(INDEX_BUDGET_MB));
        const [pi, external] = await Promise.all([
            this.pi.list(signal),
            this.external.list(signal, this.onBackgroundError),
        ]);
        // Pi first, so sessions with equal activity times keep listAll's order.
        const { sessions: listed, errors } = await this.store.scan([...pi, ...external], signal);
        signal.throwIfAborted();
        if (errors.length > 0) {
            this.report(
                new AggregateError(errors, errors.map((error) => error.message).join("\n")),
            );
        }
        const sessions = listed.sort(
            (left, right) => right.modified.getTime() - left.modified.getTime(),
        );
        this.sessions = sessions;
        this.loaded = true;
        return sessions;
    }

    private refreshInBackground(): void {
        if (this.loading || this.abort.signal.aborted) return;
        this.reload().catch((error: unknown) => {
            if (!this.abort.signal.aborted) this.onBackgroundError(error);
        });
    }

    private report(error: unknown): void {
        this.abort.signal.throwIfAborted();
        this.onBackgroundError(error);
    }
}
