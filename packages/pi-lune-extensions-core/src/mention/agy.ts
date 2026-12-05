import { fileURLToPath } from "node:url";
import { date, jsonl, sessionId, string, type JsonObject } from "./jsonl.ts";
import type { ConversationMessage, ExternalSession } from "./session.ts";
import { cleanBody, cleanLine } from "./text.ts";

/** One main conversation from Antigravity's conversation list. */
export interface AgyConversation {
    id: string;
    /** Empty until Antigravity names the conversation. */
    title: string;
    /** The first local workspace, or empty when the conversation has none. */
    cwd: string;
}

export interface AgyConversationList {
    conversations: AgyConversation[];
    errors: Error[];
}

// The CLI appends these blocks to every typed request; they are context, not the user's words.
const TRAILING_BLOCK = /\s*<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/\1>\s*$/u;
const USER_REQUEST = /^\s*<USER_REQUEST>([\s\S]*)<\/USER_REQUEST>\s*$/u;

interface Step {
    index: number;
    message: ConversationMessage;
}

/**
 * The transcript holds neither the conversation id nor its workspace, so the id comes from the
 * conversation list and the workspace is applied from it later.
 */
export function parseAgySession(
    content: string,
    path: string,
    id: string,
): ExternalSession | undefined {
    const steps: Step[] = [];
    let created: Date | undefined;
    let modified: Date | undefined;
    let leafId: string | null = null;

    for (const record of jsonl(content, path)) {
        const index = record.step_index;
        if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
            throw new Error("Invalid Antigravity step_index");
        }
        const timestamp = date(record.created_at, "step.created_at");
        if (!created || timestamp < created) created = timestamp;
        if (!modified || timestamp > modified) modified = timestamp;
        // A rewind continues the log at an earlier step index; the steps it replaced are gone.
        while (steps.length > 0 && steps.at(-1)!.index >= index) steps.pop();
        leafId = String(index);
        const message = stepMessage(record);
        if (message) steps.push({ index, message });
    }
    if (!created || !modified) return undefined;
    // A compaction summary replaces everything before it, user requests included.
    const summary = steps.findLastIndex((step) => step.message.role === "summary");
    const messages = steps.slice(Math.max(summary, 0)).map((step) => step.message);
    // The summary restates the requests, but the first one still names the conversation.
    const firstRequest = steps.find((step) => step.message.role === "user")?.message.text;
    return {
        session: {
            source: "agy",
            path,
            id: sessionId(id, "conversation_id"),
            cwd: "",
            created,
            modified,
            messageCount: messages.filter((message) => message.role !== "summary").length,
            firstMessage: cleanLine(firstRequest ?? ""),
            allMessagesText: messages.map((message) => message.text).join("\n"),
        },
        messages,
        leafId,
    };
}

/** Tool results, system reminders, subagent reports and API errors stay in the JSONL copy. */
function stepMessage(record: JsonObject): ConversationMessage | undefined {
    let role: ConversationMessage["role"];
    let text: string;
    if (record.type === "USER_INPUT") {
        role = "user";
        text = userRequest(string(record.content, "USER_INPUT.content"));
    } else if (record.type === "PLANNER_RESPONSE") {
        // A response that only calls tools has no content.
        if (record.content === undefined) return undefined;
        role = "assistant";
        text = string(record.content, "PLANNER_RESPONSE.content");
    } else if (record.type === "CHECKPOINT") {
        role = "summary";
        text = string(record.content, "CHECKPOINT.content");
    } else {
        return undefined;
    }
    text = cleanBody(text);
    return text ? { role, text } : undefined;
}

function userRequest(content: string): string {
    let text = content;
    for (let block = TRAILING_BLOCK.exec(text); block; block = TRAILING_BLOCK.exec(text)) {
        text = text.slice(0, block.index);
    }
    return USER_REQUEST.exec(text)?.[1] ?? text;
}

const CONVERSATIONS_QUERY =
    "SELECT conversation_id, title, workspace_uris, parent_conversation_id, nesting_depth FROM conversation_summaries";

/** Lists main conversations only: a subagent's transcript is its parent's tool work. */
export async function readAgyConversations(path: string): Promise<AgyConversationList> {
    // Imported only where Antigravity is installed: Node 22 prints an experimental warning.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(path, { readOnly: true });
    let rows: Record<string, unknown>[];
    try {
        rows = db.prepare(CONVERSATIONS_QUERY).all();
    } finally {
        db.close();
    }
    const conversations: AgyConversation[] = [];
    const errors: Error[] = [];
    for (const row of rows) {
        try {
            const conversation = agyConversation(row);
            if (conversation) conversations.push(conversation);
        } catch (error) {
            const label =
                typeof row.conversation_id === "string" ? row.conversation_id : "unknown id";
            const message = error instanceof Error ? error.message : String(error);
            errors.push(new Error(`conversation ${label}: ${message}`, { cause: error }));
        }
    }
    return { conversations, errors };
}

function agyConversation(row: Record<string, unknown>): AgyConversation | undefined {
    const id = sessionId(row.conversation_id, "conversation_id");
    const parent = optionalString(row.parent_conversation_id, "parent_conversation_id");
    const depth = row.nesting_depth;
    if (depth !== null && (typeof depth !== "number" || !Number.isSafeInteger(depth))) {
        throw new Error("Expected an integer for nesting_depth");
    }
    if (parent || (depth !== null && depth > 0)) return undefined;
    return {
        id,
        title: optionalString(row.title, "title"),
        cwd: firstWorkspace(optionalString(row.workspace_uris, "workspace_uris")),
    };
}

function firstWorkspace(list: string): string {
    if (!list) return "";
    const uris: unknown = JSON.parse(list);
    if (!Array.isArray(uris)) throw new Error("Expected a JSON array for workspace_uris");
    for (const value of uris) {
        const uri = string(value, "workspace_uris[]");
        // Remote workspaces have no local folder to show as the project.
        if (uri.startsWith("file://")) return fileURLToPath(uri);
    }
    return "";
}

function optionalString(value: unknown, field: string): string {
    return value === null ? "" : string(value, field);
}
