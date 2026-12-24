import assert from "node:assert/strict";
import { test } from "node:test";

import { wrapText } from "../../src/rows.ts";
import { formatRunTime, formatShortClock } from "../../src/time.ts";

test("a run's time has seconds from one minute up to an hour", () => {
    const actual = [59_999, 60_000, 3_599_999, 3_600_000].map(formatRunTime);
    assert.deepEqual(actual, ["59s", "1m 00s", "59m 59s", "1h 00m"]);
});

test("a short clock is the time today and the date on another day, five columns both", () => {
    const now = new Date(2026, 11, 24, 12, 0).getTime();
    const actual = [new Date(2026, 11, 24, 9, 5), new Date(2026, 11, 23, 9, 5)].map((at) =>
        formatShortClock(at.getTime(), now),
    );
    assert.deepEqual(actual, ["09:05", "12-23"]);
});

test("wrapped words of others carry no control sequences or tabs", () => {
    const actual = wrapText("\x1b[31mred\x1b[0m\tnext\r\n\x1b]0;title\x07end", 40);
    assert.deepEqual(actual, ["red    next", "end"]);
});
