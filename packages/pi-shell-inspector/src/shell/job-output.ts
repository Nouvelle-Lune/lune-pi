import { truncateTail } from "@earendil-works/pi-coding-agent";

import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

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

    const path = join(tmpdir(), `pi-shell-inspector-bash-${randomUUID()}.log`);
    writeFileSync(path, next, "utf8");

    output.fullOutputPath = path;
    output.truncated = true;
    output.content = truncation.content;
}

/** Remove the spill file of an output nobody will read. */
export function discardSpill(output: JobOutput): void {
    if (output.fullOutputPath !== undefined) {
        rmSync(output.fullOutputPath, { force: true });
    }
}
