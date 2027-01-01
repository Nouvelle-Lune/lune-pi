import Type from "typebox";

import {
    createLocalBashOperations,
    type AgentToolResult,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { commandPreview } from "../shell/shell-command.ts";
import type { ShellManager } from "../shell/shell-manager.ts";

export const backgroundStartOutputSchema = Type.Object({
    background: Type.Literal(true),
    shell_job_id: Type.String(),
    command: Type.String(),
});

// pi's own local execution backend, so a background shell behaves like a built-in bash call
// (shell config, process-tree kill on abort/timeout) without pi's output sanitizing.
const backgroundOps = createLocalBashOperations();

/**
 * Session entry of the assistant message whose tool round runs this call.
 *
 * Pi stores the assistant message before its tools run. After it come the results of the round's
 * earlier calls and whatever extensions save meanwhile. The anchor skips all of them, so `/tree` to
 * the assistant message keeps every shell of its round.
 */
export function findToolRoundEntryId(ctx: ExtensionContext): string | undefined {
    let entry = ctx.sessionManager.getLeafEntry();
    while (entry?.parentId && (entry.type !== "message" || entry.message.role === "toolResult")) {
        entry = ctx.sessionManager.getEntry(entry.parentId);
    }
    return entry?.id;
}

/**
 * Start a managed background shell and return before the command finishes.
 *
 * The tool call answers immediately; the detached execution below appends output to the job, and
 * `settleWhenFinished` settles it once the process ends.
 */
export function startBackgroundShell(input: {
    manager: ShellManager;
    toolCallId: string;
    command: string;
    label?: string;
    timeout?: number;
    ctx: ExtensionContext;
}): AgentToolResult {
    const { manager, toolCallId, command, ctx, timeout } = input;

    // The job owns this controller so a kill can abort the running process tree.
    const controller = new AbortController();

    manager.startJob({
        id: toolCallId,
        command,
        label: normalizeLabel(input.label),
        cwd: ctx.cwd,
        anchorEntryId: findToolRoundEntryId(ctx),
        controller: controller,
    });

    // One decoder for the whole process, because a chunk can end in the middle of a character.
    const decoder = new TextDecoder();
    const append = (text: string) => {
        // prevent appending output after the shutdown kills the job
        if (text && manager.getJob(toolCallId)?.status === "running") {
            // Retention (bounded tail plus the full-output file) is enforced by appendOutput.
            manager.appendOutput(toolCallId, text);
        }
    };

    settleWhenFinished(
        manager,
        toolCallId,
        controller,
        backgroundOps
            .exec(command, ctx.cwd, {
                signal: controller.signal,
                timeout,
                onData: (data) => append(decoder.decode(data, { stream: true })),
            })
            .finally(() => append(decoder.decode())),
    );

    return {
        content: [
            {
                type: "text" as const,
                text: `Background shell started with ID ${toolCallId}: ${commandPreview(command)}`,
            },
        ],
        details: {
            shellJobId: toolCallId,
            background: true,
        },
        structuredContent: {
            background: true,
            shell_job_id: toolCallId,
            command,
        },
    };
}

/**
 * Settle background shell `id` once `execution`, the process that feeds it, ends.
 *
 * Completed only on exit code 0, failed with the code and reason on any other exit, killed when the
 * job's controller aborted the process, and failed when the execution itself fails.
 */
export function settleWhenFinished(
    manager: ShellManager,
    id: string,
    controller: AbortController,
    execution: Promise<{ exitCode: number | null }>,
): void {
    void execution
        .then(({ exitCode }) => {
            if (exitCode === 0) {
                manager.settleJob(id, {
                    type: "completed",
                    exitCode: exitCode ?? undefined,
                });
                return;
            }
            const errorMessage = `Background shell exited with code ${exitCode ?? "unknown"}`;
            manager.settleJob(id, {
                type: "failed",
                exitCode: exitCode ?? undefined,
                error: errorMessage,
            });
            return;
        })
        .catch((error: Error) => {
            // An aborted signal means the job was killed (session teardown or an explicit kill);
            // any other error (timeout, missing cwd, spawn failure) is an execution failure.
            // settleJob is idempotent, so a job that was already settled or cleared is ignored.
            if (controller.signal.aborted) {
                manager.settleJob(id, {
                    type: "killed",
                    error: error.message,
                });
                return;
            }

            manager.settleJob(id, {
                type: "failed",
                error: error.message,
            });
        });
}

/** Strict JSON-schema providers can send `null` for an optional param, so nothing is assumed. */
function normalizeLabel(label: unknown): string | undefined {
    if (typeof label !== "string") {
        return undefined;
    }

    const trimmed = label.trim();

    return trimmed.length > 0 ? trimmed : undefined;
}
