import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

type Raw = Record<string, unknown>;

export const jsonl = (records: Raw[]) =>
    records.map((record) => JSON.stringify(record)).join("\n") + "\n";

export function codexMeta(id: string, extra: Raw = {}): Raw {
    return {
        type: "session_meta",
        timestamp: "2026-02-02T00:00:00.000Z",
        payload: {
            id,
            cwd: "/work/codex-project",
            timestamp: "2026-02-02T00:00:00.000Z",
            source: "cli",
            thread_source: "user",
            ...extra,
        },
    };
}

export function codexMessage(role: string, text: string, extra: Raw = {}): Raw {
    return {
        type: "response_item",
        timestamp: "2026-02-02T01:00:00.000Z",
        payload: {
            type: "message",
            role,
            content: [{ type: role === "assistant" ? "output_text" : "input_text", text }],
            ...extra,
        },
    };
}

export function claudeMessage(
    sessionId: string,
    uuid: string,
    parentUuid: string | null,
    role: "user" | "assistant",
    content: string | Raw[],
    extra: Raw = {},
): Raw {
    return {
        type: role,
        sessionId,
        cwd: "/work/claude-project",
        uuid,
        parentUuid,
        isSidechain: false,
        timestamp: "2026-02-03T00:00:00.000Z",
        message: { role, content },
        ...extra,
    };
}

export function agyStep(
    index: number,
    type: string,
    content?: string,
    createdAt = `2026-02-04T00:00:${String(index % 60).padStart(2, "0")}.000Z`,
): Raw {
    return {
        step_index: index,
        type,
        status: "DONE",
        created_at: createdAt,
        ...(content === undefined ? {} : { content }),
    };
}

/** A typed request as the CLI records it: wrapped, with its trailing context blocks. */
export function agyUserContent(request: string, settingsChange = false): string {
    return [
        `<USER_REQUEST>\n${request}\n</USER_REQUEST>`,
        "<ADDITIONAL_METADATA>\nThe current local time is 2026-02-04.\n</ADDITIONAL_METADATA>",
        ...(settingsChange
            ? ["<USER_SETTINGS_CHANGE>\nThe user changed the model.\n</USER_SETTINGS_CHANGE>"]
            : []),
    ].join("\n");
}

export const agyUser = (index: number, request: string, settingsChange = false) =>
    agyStep(index, "USER_INPUT", agyUserContent(request, settingsChange));

export interface AgyConversationRow {
    id: string;
    /** Rows are written as given, so a test can store an invalid value. */
    title?: unknown;
    workspaces?: unknown;
    parent?: unknown;
    depth?: unknown;
    /** The transcript steps; omit to leave the conversation without a transcript file. */
    steps?: Raw[];
}

export const agyTranscriptPath = (agyHome: string, id: string) =>
    path.join(agyHome, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");

/**
 * Writes Antigravity's conversation list and the transcripts under `agyHome`, replacing the
 * rows of an earlier call.
 */
export async function writeAgyHome(agyHome: string, rows: AgyConversationRow[]) {
    const { DatabaseSync } = await import("node:sqlite");
    await mkdir(agyHome, { recursive: true });
    const database = path.join(agyHome, "conversation_summaries.db");
    const db = new DatabaseSync(database);
    try {
        db.exec("DROP TABLE IF EXISTS conversation_summaries");
        db.exec(
            "CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT, nesting_depth INTEGER)",
        );
        const insert = db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)");
        for (const row of rows) {
            const workspaces =
                typeof row.workspaces === "string" || row.workspaces === null
                    ? row.workspaces
                    : JSON.stringify(row.workspaces ?? []);
            insert.run(
                row.id as string,
                (row.title ?? "") as string,
                workspaces as string,
                (row.parent ?? "") as string,
                (row.depth ?? 0) as number,
            );
        }
    } finally {
        db.close();
    }
    for (const row of rows) {
        if (!row.steps) continue;
        const transcript = agyTranscriptPath(agyHome, row.id);
        await mkdir(path.dirname(transcript), { recursive: true });
        await writeFile(transcript, jsonl(row.steps));
    }
    return database;
}
