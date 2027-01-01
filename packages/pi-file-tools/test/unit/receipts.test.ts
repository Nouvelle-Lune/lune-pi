import assert from "node:assert/strict";
import { test } from "node:test";
import { editSummary, writeReceipt } from "../../src/receipts.ts";

test("a partial last line counts, but empty content is zero lines", () => {
    assert.match(writeReceipt("a", ""), /0 lines, 0 bytes/);
    assert.match(writeReceipt("b", "\n\n€"), /3 lines, 5 bytes/);
});

test("a deletion has no line range in the resulting file", () => {
    const patch = "--- item\n+++ item\n@@ -1 +0,0 @@\n-old\n\\ No newline at end of file\n";
    assert.equal(editSummary(patch), "+0 -1.");
});

test("a long list of disjoint ranges keeps complete counts and marks omissions", () => {
    const patch = "--- item\n+++ item\n@@ -1,12 +1,24 @@\n" + " context\n+addition\n".repeat(12);
    assert.equal(
        editSummary(patch),
        "+12 -0. New/changed lines: 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, ...",
    );
});
