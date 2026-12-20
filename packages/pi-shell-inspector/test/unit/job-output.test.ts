/** The retained-output helpers the shell manager and the foreground runs share. */
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, it } from "node:test";

import { DEFAULT_MAX_LINES } from "@earendil-works/pi-coding-agent";

import { appendRetainedOutput, discardSpill, emptyJobOutput } from "../../src/shell/job-output.ts";

describe("job output", () => {
    it("starts empty", () => {
        const expected = { content: "", truncated: false, totalLines: 0, totalBytes: 0 };

        const actual = emptyJobOutput();

        assert.deepEqual(actual, expected);
    });

    it("keeps short output whole and counts newlines and bytes", () => {
        const output = emptyJobOutput();

        appendRetainedOutput(output, "héllo\n");
        appendRetainedOutput(output, "tail");

        assert.equal(output.content, "héllo\ntail");
        assert.equal(output.totalLines, 1);
        assert.equal(output.totalBytes, Buffer.byteLength("héllo\ntail"));
        assert.equal(output.truncated, false);
        assert.equal(output.fullOutputPath, undefined);
    });

    it("spills the full stream to a file once the tail limit is crossed, until discarded", () => {
        const output = emptyJobOutput();
        const lines = Array.from({ length: DEFAULT_MAX_LINES + 50 }, (_, i) => `line ${i}`);

        appendRetainedOutput(output, lines.join("\n") + "\n");

        assert.equal(output.truncated, true);
        assert.ok(output.fullOutputPath);
        assert.ok(existsSync(output.fullOutputPath));
        assert.ok(output.content.length < lines.join("\n").length);

        discardSpill(output);

        assert.equal(existsSync(output.fullOutputPath), false);
    });

    it("discarding an output without a spill does nothing", () => {
        assert.doesNotThrow(() => discardSpill(emptyJobOutput()));
    });
});
