import {
    DEFAULT_MAX_BYTES,
    DEFAULT_MAX_LINES,
    truncateTail,
} from "@earendil-works/pi-coding-agent";

import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

import { excerpt, logReference, LogPreview, type LogText } from "./log-preview.ts";

// Only live executions have a preview. Snapshots and the screen keep their original raw tail.
const previews = new WeakMap<JobOutput, LogPreview>();

export function modelLog(output: JobOutput): LogText {
    const preview = previews.get(output);
    if (preview) return preview.snapshot();
    const replay = new LogPreview();
    replay.append(output.content);
    return replay.snapshot();
}

/**
 * Bounded copy of a job's output plus the totals of everything appended so far.
 *
 * `content` carries the whole text until it crosses pi's tail limits (2000 lines / 50KB); after
 * that it keeps the tail only while the complete stream is spilled to `fullOutputPath`.
 */
export interface JobOutput {
    content: string;
    truncated: boolean;

    /** Newlines appended so far: a final line without a trailing newline is not counted. */
    totalLines: number;
    totalBytes: number;

    fullOutputPath?: string;
}

export function emptyJobOutput(): JobOutput {
    return {
        content: "",
        truncated: false,
        totalLines: 0,
        totalBytes: 0,
    };
}

/** Append `chunk` to `output` in place, spilling the stream to a file once it crosses the limits. */
export function appendRetainedOutput(output: JobOutput, chunk: string): void {
    let preview = previews.get(output);
    if (!preview) {
        preview = new LogPreview();
        previews.set(output, preview);
    }
    preview.append(chunk);
    const next = output.content + chunk;
    output.totalBytes += Buffer.byteLength(chunk);
    output.totalLines += (chunk.match(/\n/g) ?? []).length;

    if (output.fullOutputPath !== undefined) {
        appendFileSync(output.fullOutputPath, chunk, "utf8");

        output.content = truncateTail(next).content;
        return;
    }

    const truncation = truncateTail(next);
    if (!truncation.truncated) {
        output.content = next;
        return;
    }

    output.fullOutputPath = saveLog(next);
    output.truncated = true;
    output.content = truncation.content;
}

/** A batch can omit text even when this job did not cross the individual spill limit. */
export function jobExcerpt(output: JobOutput, count = 1, log = modelLog(output)) {
    const preview = excerpt(
        log,
        Math.floor(DEFAULT_MAX_BYTES / count),
        Math.floor(DEFAULT_MAX_LINES / count),
    );
    let path = output.fullOutputPath;
    let error: string | undefined;
    if (preview.omitted && !path) {
        try {
            path = saveLog(output.content);
        } catch (cause) {
            error = cause instanceof Error ? cause.message : String(cause);
        }
    }
    return { text: preview.text + logReference(path, error, preview.omitted), path };
}

function saveLog(content: string): string {
    const path = join(tmpdir(), `pi-shell-inspector-bash-${randomUUID()}.log`);
    writeFileSync(path, content, { flag: "wx", mode: 0o600 });
    return path;
}

/** Remove the spill file of an output nobody will read. */
export function discardSpill(output: JobOutput): void {
    if (output.fullOutputPath !== undefined) {
        rmSync(output.fullOutputPath, { force: true });
    }
}
