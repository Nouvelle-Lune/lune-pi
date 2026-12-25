import assert from "node:assert/strict";
import { test } from "node:test";
import { REFERENCE_DIRECTORY, requestEnds, requestLine } from "../../src/mention/text.ts";

for (const [description, prompt, expected] of [
    ["an image path", "compare /tmp/shots/before.png with this", "compare with this"],
    ["an attached image path", "look at @/tmp/shots/a.jpg please", "look at please"],
    [
        "a session reference copy",
        `continue @/tmp/${REFERENCE_DIRECTORY}/claude-1234.md from here`,
        "continue from here",
    ],
    ["another absolute path", "fix /srv/app/src/main.ts now", "fix main.ts now"],
    [
        "a path with spaces inside its folders",
        "open /home/demo/Library/Application Support/Demo App/config.json today",
        "open config.json today",
    ],
    ["a slash command", "/goal do x", "/goal do x"],
    ["a URL", "read https://example.com/docs/a/b first", "read https://example.com/docs/a/b first"],
    [
        "an expanded skill",
        '<skill name="commit" location="x">\nSteps to commit\n</skill>\nship the parser',
        "ship the parser",
    ],
    [
        "pasted content whose closing tag repeats the id",
        'explain <pasted_content id="1">\nlog line\n</pasted_content id="1"> this',
        "explain this",
    ],
    [
        "command arguments",
        "<command-name>/review</command-name>\n<command-args>check the parser</command-args>",
        "check the parser",
    ],
    ["an image placeholder", "[Image #1] why is this red", "why is this red"],
    ["an interruption notice", "[Request interrupted by user]", ""],
    ["nothing but blocks and images", "<note>x</note>\n/tmp/shots/a.png", ""],
    ["several lines", "first line\n\nsecond\tline", "first line second line"],
] as const) {
    test(`requestLine handles ${description}`, () => {
        const actual = requestLine(prompt);

        assert.equal(actual, expected);
    });
}

test("requestLine keeps the text after a tag that is never closed", () => {
    const actual = requestLine("why does <div> break the layout");

    assert.match(actual, /why does .*break the layout/);
});

test("requestLine returns at most 200 characters", () => {
    const actual = requestLine("word ".repeat(100));

    assert.equal(actual, "word ".repeat(40));
});

test("requestEnds takes the first request and the newest one at least 24 columns wide", () => {
    const telling = "x".repeat(24);

    const actual = requestEnds([
        "<note>setup</note>",
        "start here",
        telling,
        "y".repeat(23),
        "commit",
    ]);

    assert.deepEqual(actual, { firstRequest: "start here", lastRequest: telling });
});

test("requestEnds counts columns, so twelve wide characters are enough", () => {
    const telling = "缓".repeat(12);

    const actual = requestEnds([telling, "commit"]);

    assert.equal(actual.lastRequest, telling);
});

test("requestEnds falls back to the newest request when none is wide", () => {
    assert.deepEqual(requestEnds(["start", "commit", "[Image #1]"]), {
        firstRequest: "start",
        lastRequest: "commit",
    });
});

test("requestEnds names a session without any request by its first prompt, without tag markup", () => {
    const actual = requestEnds(["<command-name>/clear</command-name>", "[Image #1]"]);

    assert.deepEqual(actual, { firstRequest: "/clear", lastRequest: "" });
    assert.deepEqual(requestEnds([]), { firstRequest: "", lastRequest: "" });
});

test("requestEnds cuts that first prompt at 200 characters without splitting one", () => {
    const actual = requestEnds([`<note>${"\u{1F600}".repeat(300)}</note>`]);

    assert.equal(actual.firstRequest, "\u{1F600}".repeat(200));
});
