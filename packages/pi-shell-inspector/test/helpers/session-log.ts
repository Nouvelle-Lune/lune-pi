/**
 * Seeding helper for durable session logs.
 *
 * Tests that model a session entry recorded by an *earlier* run (after `/quit`, `/resume`, `/new`,
 * `/fork`, `/tree`) must not hand-write the snapshot format: a hand-written fixture would keep
 * passing after `clearAllJobs(pi)` changed its payload, and it would test nothing about what the
 * running code persists. {@link appendShellStatus} asks the real code to serialize its jobs, so a
 * seeded branch always matches the writer.
 */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import type { ShellManager } from "../../src/shell/shell-manager.ts";
import {
    FakeSessionLog,
    type AppendEntryCall,
    type FakePiHost,
    type FakeSessionLogOptions,
} from "../harness.ts";

/** Custom entry type of one persisted shell view snapshot. */
export const SHELL_STATUS_ENTRY = "pi-shell-inspector-view-status";

/** Snapshot payload of one `pi-shell-inspector-view-status` entry. */
export interface ShellStatusSnapshot {
    jobs: Array<Record<string, unknown> & { id: string; output: Record<string, unknown> }>;
    stats: {
        runningCount: number;
        completedCount: number;
        failedCount: number;
        killedCount: number;
    };
}

/** Minimal `ExtensionAPI` whose `appendEntry` records calls instead of writing a session file. */
export function recordingPi(): { pi: ExtensionAPI; calls: AppendEntryCall[] } {
    const calls: AppendEntryCall[] = [];
    const pi = {
        appendEntry: (customType: string, data?: unknown) => {
            calls.push({ customType, data });
        },
    } as unknown as ExtensionAPI;
    return { pi, calls };
}

/**
 * Append one shell snapshot of the manager's current jobs to `log`, through the real writer.
 *
 * `clearAllJobs(pi)` is the only production path that persists a snapshot, so it is the one used
 * here: the call aborts running jobs, records the payload, and empties the manager. The recorded
 * payload is returned for assertions.
 */
export function appendShellStatus(manager: ShellManager, log: FakeSessionLog): ShellStatusSnapshot {
    const { pi, calls } = recordingPi();
    manager.clearAllJobs(pi);

    if (calls.length !== 1) {
        throw new Error(`expected one persisted snapshot, got ${calls.length}`);
    }
    if (calls[0]!.customType !== SHELL_STATUS_ENTRY) {
        throw new Error(`unexpected entry type: ${calls[0]!.customType}`);
    }

    log.append({
        type: "custom",
        customType: SHELL_STATUS_ENTRY,
        data: calls[0]!.data,
    });
    return calls[0]!.data as ShellStatusSnapshot;
}

/** An empty session log, as a session file starts out. */
export function newSessionLog(options: FakeSessionLogOptions = {}): FakeSessionLog {
    return new FakeSessionLog(options);
}

/** Append an arbitrary payload as a shell status entry - for malformed or hand-made snapshots. */
export function appendRawShellStatus(log: FakeSessionLog, data: unknown): void {
    log.append({ type: "custom", customType: SHELL_STATUS_ENTRY, data });
}

/** Append an assistant message entry (the head of a tool round), pi's way; returns its id. */
export function appendAssistantMessage(log: FakeSessionLog, text = "assistant"): string {
    return log.sessionManager.appendMessage({
        role: "assistant",
        content: [{ type: "text", text }],
        timestamp: Date.now(),
    } as never);
}

/** Append a tool result entry under the current leaf, as pi does after each tool call; returns its id. */
export function appendToolResult(log: FakeSessionLog, toolCallId: string): string {
    return log.sessionManager.appendMessage({
        role: "toolResult",
        toolCallId,
        toolName: "bash",
        content: [{ type: "text", text: "ok" }],
        isError: false,
        timestamp: Date.now(),
    } as never);
}

/** Options for {@link navigateTree}. */
export interface NavigateTreeOptions {
    /**
     * End the move the way an Esc during the branch summary does: the `session_before_tree` signal
     * aborts, the leaf stays where it was, and `session_tree` never fires.
     */
    cancel?: boolean;
}

/**
 * pi's `/tree` navigation, in pi's order (`navigateTree` in agent-session.js).
 *
 * `session_before_tree` fires with the signal while the session is still on the old leaf; then the
 * leaf moves - to the target's parent when the target is a user message or a custom message, to the
 * target itself otherwise - and `session_tree` fires. The split matters: the extension records the
 * departing branch in the first event (when `pi.appendEntry` still writes to that branch) and
 * prunes and restores only in the second.
 */
export async function navigateTree(
    host: FakePiHost,
    ctx: ExtensionContext,
    log: FakeSessionLog,
    targetId: string,
    options: NavigateTreeOptions = {},
): Promise<void> {
    const oldLeafId = log.leafId;
    const controller = new AbortController();
    await host.emit("session_before_tree", ctx, {
        preparation: {
            targetId,
            oldLeafId,
            commonAncestorId: null,
            entriesToSummarize: [],
            userWantsSummary: false,
        },
        signal: controller.signal,
    });
    if (options.cancel) {
        controller.abort();
        return;
    }

    const target = log.sessionManager.getEntry(targetId);
    if (!target) {
        throw new Error(`no entry ${targetId} to navigate to`);
    }
    const movesToParent =
        target.type === "custom_message" ||
        (target.type === "message" && target.message.role === "user");
    const newLeafId = movesToParent ? target.parentId : targetId;
    log.setLeaf(newLeafId);
    await host.emit("session_tree", ctx, { newLeafId, oldLeafId });
}
