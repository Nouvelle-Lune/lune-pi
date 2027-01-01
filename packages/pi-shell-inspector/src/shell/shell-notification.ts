import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { MessageDelivery } from "@lune_99/pi-lune-extensions-core/delivery";

import { jobExcerpt, type JobOutput } from "./job-output.ts";
import { commandPreview } from "./shell-command.ts";
import type { ShellManager } from "./shell-manager.ts";

/** Custom message type of a settled-shell batch; the transcript box is registered for it. */
export const BACKGROUND_SHELL_NOTIFICATION_TYPE = "background-shell-notification";

/** Separator between the per-job sections of one batched notification. */
const SECTION_SEPARATOR = "\n\n---\n\n";

/** One settled job as the batched notification describes it. */
export interface BackgroundShellNotification {
    jobId: string;
    jobCommand: string;
    jobStatus: string;
    jobExitCode: number | undefined;
    jobError: string | undefined;
    jobOutput: string;
    /** The raw log if the agent received only a preview. */
    jobFullOutputPath: string | undefined;
    /** Wall-clock runtime, absent while the manager has no finish timestamp to subtract from. */
    jobDurationMs: number | undefined;
}

/** One job as the transcript box renders it. */
export interface BackgroundShellNotificationJobDetails {
    shellJobId: string;
    status: string;
    exitCode: number | undefined;
    command: string;
    error: string | undefined;
    durationMs: number | undefined;
    /**
     * Where this job's output sits inside the message content.
     *
     * The box reads the text from there instead of details holding a second copy: one job can retain
     * pi's whole 50KB tail, and details are persisted next to the content they would duplicate.
     */
    output: { start: number; end: number };
    /** The complete log when the batch omitted output. */
    fullOutputPath?: string;
}

export interface BackgroundShellNotificationDetails {
    jobs: BackgroundShellNotificationJobDetails[];
}

/**
 * Build the model-facing text and the box-facing details of one batch.
 *
 * Both halves come from here because they share the output offsets: the text is the model's copy of
 * the output and the only one stored, so the renderer has to be told where to read it.
 */
export function buildBackgroundShellNotification(batch: readonly BackgroundShellNotification[]): {
    content: string;
    details: BackgroundShellNotificationDetails;
} {
    const sections: string[] = [];
    const jobs: BackgroundShellNotificationJobDetails[] = [];
    let offset = 0;

    for (const item of batch) {
        const section = [
            `Background shell ${item.jobId} ${item.jobStatus}.`,
            `Command: ${commandPreview(item.jobCommand)}`,
            item.jobExitCode === undefined ? undefined : `Exit code: ${item.jobExitCode}`,
            item.jobError ? `Error: ${item.jobError}` : undefined,
            item.jobError?.startsWith("timeout:")
                ? "The command timed out. Check for partial work before retrying with a larger timeout (seconds)."
                : undefined,
            "",
            "Output:",
            item.jobOutput,
        ]
            .filter((line): line is string => line !== undefined)
            .join("\n");

        sections.push(section);
        jobs.push({
            shellJobId: item.jobId,
            status: item.jobStatus,
            exitCode: item.jobExitCode,
            command: item.jobCommand,
            error: item.jobError,
            durationMs: item.jobDurationMs,
            // The output is the section's tail, so its slice starts one output length back from the end.
            output: {
                start: offset + section.length - item.jobOutput.length,
                end: offset + section.length,
            },
            fullOutputPath: item.jobFullOutputPath,
        });
        offset += section.length + SECTION_SEPARATOR.length;
    }

    return { content: sections.join(SECTION_SEPARATOR), details: { jobs } };
}

type PendingNotification = Omit<BackgroundShellNotification, "jobOutput" | "jobFullOutputPath"> & {
    output: JobOutput;
    anchorEntryId: string | undefined;
};

function prepareNotification(
    item: PendingNotification,
    count: number,
): BackgroundShellNotification {
    const { text, path } = jobExcerpt(item.output, count);
    return { ...item, jobOutput: text, jobFullOutputPath: path };
}

/**
 * Tell the agent about every shell that ends, except the ones it stopped itself. Returns a function
 * that stops it and drops what still waits.
 */
export function registerBackgroundShellNotifications(
    pi: ExtensionAPI,
    manager: ShellManager,
    ctx: ExtensionContext,
): () => void {
    const waiting: PendingNotification[] = [];

    const delivery = new MessageDelivery(pi, ctx, {
        take: () => {
            const branch = new Set(ctx.sessionManager.getBranch().map((entry) => entry.id));
            // `/tree` stops the shells of the branch it leaves, and the agent on the new branch
            // never knew them.
            const batch = waiting
                .splice(0)
                .filter(
                    ({ anchorEntryId }) => anchorEntryId === undefined || branch.has(anchorEntryId),
                );

            if (batch.length === 0) {
                return [];
            }

            const { content, details } = buildBackgroundShellNotification(
                batch.map((item) => prepareNotification(item, batch.length)),
            );

            return [
                {
                    customType: BACKGROUND_SHELL_NOTIFICATION_TYPE,
                    content,
                    // The box is the only way a settled shell reaches the transcript; the model reads
                    // the same message either way, because display never affects what is sent to it.
                    display: true,
                    details,
                },
            ];
        },
    });

    const unsubscribe = manager.subscribe((event) => {
        if (
            event.type !== "job-completed" &&
            event.type !== "job-failed" &&
            event.type !== "job-killed"
        ) {
            return;
        }

        // `kill_background_shell` already answered the agent. A second notice would arrive after
        // the next request had started, so a final reply would cost one more request to read it.
        if (event.type === "job-killed" && event.byAgent) {
            return;
        }

        const job = manager.getJob(event.id);

        if (!job) {
            return;
        }

        waiting.push({
            jobId: job.id,
            jobCommand: job.command,
            jobStatus: job.status,
            jobExitCode: job.exitCode,
            jobError: job.error,
            output: job.output,
            jobDurationMs:
                job.finishedAt === undefined ? undefined : job.finishedAt - job.startedAt,
            anchorEntryId: job.anchorEntryId,
        });
        delivery.request();
    });

    return () => {
        unsubscribe();
        delivery.dispose();
    };
}
