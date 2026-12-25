import { requestEnds } from "./text.ts";

export type SessionSource = "pi" | "codex" | "claude" | "agy";

/** What the list shows of a session. Its message text stays in the session store. */
export interface LocalSession {
    source: SessionSource;
    path: string;
    id: string;
    cwd: string;
    name: string | undefined;
    created: Date;
    modified: Date;
    messageCount: number;
    /** The first and the newest request in the user's own words (see requestEnds), or empty. */
    firstRequest: string;
    lastRequest: string;
}

/** A session as read from its file. */
export interface ReadSession {
    session: LocalSession;
    /** Everything said in it, for the search. */
    text: string;
}

export const SOURCE_NAMES: Record<SessionSource, string> = {
    pi: "pi",
    codex: "Codex",
    claude: "Claude Code",
    agy: "Antigravity",
};

export interface ConversationMessage {
    role: "user" | "assistant" | "summary";
    text: string;
}

/**
 * `said` is everything said, not only what a compaction left active: the user remembers and
 * searches for what was said before it too.
 */
export function spoken(said: readonly ConversationMessage[]): {
    text: string;
    counts: Pick<LocalSession, "messageCount" | "firstRequest" | "lastRequest">;
} {
    const requests = said
        .filter((message) => message.role === "user")
        .map((message) => message.text);
    return {
        text: said.map((message) => message.text).join("\n"),
        counts: {
            messageCount: said.filter((message) => message.role !== "summary").length,
            ...requestEnds(requests),
        },
    };
}

/**
 * A summary restates messages that are here in full, so it is kept only where a transcript
 * starts with one and holds nothing older.
 */
export function withoutRestatements(
    messages: readonly ConversationMessage[],
): ConversationMessage[] {
    return messages.filter((message, position) => message.role !== "summary" || position === 0);
}

export interface ExternalSession extends ReadSession {
    messages: ConversationMessage[];
    leafId: string | null;
}

/** Marks an external reference that must be skipped without interrupting prompt submission. */
export class ExternalSessionParseError extends Error {}
