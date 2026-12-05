import type { SessionInfo } from "@earendil-works/pi-coding-agent";

export type SessionSource = "pi" | "codex" | "claude" | "agy";

export interface LocalSession extends SessionInfo {
    source: SessionSource;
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

export interface ExternalSession {
    session: LocalSession;
    messages: ConversationMessage[];
    leafId: string | null;
}

/** Marks an external reference that must be skipped without interrupting prompt submission. */
export class ExternalSessionParseError extends Error {}
