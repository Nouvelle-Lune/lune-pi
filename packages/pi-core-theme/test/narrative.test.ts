import assert from "node:assert/strict";
import { test } from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { getThemeByName } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import {
    digestClauses,
    changeCounts,
    changeTitle,
    digestLine,
    fileEditVerb,
    firstSentence,
    formatSeconds,
    isFileEdit,
    stopNotice,
    thoughtHeading,
    wordless,
    writeCount,
    type DigestCall,
} from "../src/renderer/narrative.ts";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Component } from "@earendil-works/pi-tui";
import { carryLead } from "../src/renderer/spine.ts";
import { runExtent } from "../src/renderer/thinking-content.ts";
import { leadRoom } from "../src/ui/disclosure.ts";
import { RESULT_LEAD } from "../src/renderer/cards.ts";
import { TURN_VERBS, TurnAnimation } from "../src/renderer/thinking-animation.ts";
import { SEPARATOR, THINKING_MARK } from "../src/ui/style.ts";
import { Value } from "typebox/value";
import { themeSchema } from "../src/settings.ts";
import { createThemePanel } from "../src/panel.ts";
import { enableBoldStyling } from "./harness/theme.ts";

function theme() {
    initTheme("dark");
    return getThemeByName("dark")!;
}
const plain = (text: string) => stripTerminalSequences(text);
const done = (...names: string[]): DigestCall[] => names.map((name) => ({ name, status: "done" }));

test("a digest counts settled calls by kind in past tense and keeps first-seen order", () => {
    const actual = plain(
        digestClauses(theme(), done("read", "bash", "read", "ls", "read", "grep", "web_search")),
    );
    assert.equal(
        actual,
        "Read 3 files, ran 1 command, listed 1 directory, searched 1 pattern, searched 1 web query",
    );
});

test("a digest uses singular and plural nouns by count", () => {
    const one = plain(digestClauses(theme(), done("read")));
    const many = plain(digestClauses(theme(), done("read", "read")));
    assert.equal(one, "Read 1 file");
    assert.equal(many, "Read 2 files");
});

test("a digest maps kinds by base tool name and falls back to tools", () => {
    const actual = plain(
        digestClauses(
            theme(),
            done(
                "fs.read",
                "find",
                "powershell",
                "background_shell",
                "brave_web_search",
                "mystery",
            ),
        ),
    );
    assert.equal(
        actual,
        "Read 1 file, searched 1 pattern, ran 1 command, checked 1 shell, searched 1 web query, called 1 tool",
    );
});

test("a digest names running calls in the progressive tense apart from settled ones", () => {
    const actual = plain(
        digestClauses(theme(), [
            { name: "read", status: "done" },
            { name: "bash", status: "running" },
            { name: "bash", status: "done" },
        ]),
    );
    assert.equal(actual, "Read 1 file, running 1 command, ran 1 command");
    const lone = plain(digestClauses(theme(), [{ name: "bash", status: "running" }]));
    assert.equal(lone, "Running 1 command");
});

test("digest counts are bold", (t) => {
    const instance = theme();
    enableBoldStyling(t, instance);
    const actual = digestClauses(instance, done("read", "read", "read"));
    assert.match(actual, /\x1b\[1m(?:\x1b\[[\d;]*m)*3/);
});

test("attention counts trail the digest after a separator and running calls are not counted", () => {
    const line = plain(
        digestLine(theme(), [
            { name: "read", status: "done" },
            { name: "bash", status: "failed" },
            { name: "bash", status: "waiting" },
            { name: "grep", status: "cancelled" },
            { name: "ls", status: "running" },
        ]),
    );
    assert.equal(
        line,
        [
            "Read 1 file, ran 2 commands, searched 1 pattern, listing 1 directory",
            "1 waiting",
            "1 failed",
            "1 cancelled",
        ].join(SEPARATOR),
    );
    assert.doesNotMatch(line, /\d+ running/);
});

test("a digest with only settled successes has no attention tail", () => {
    const line = plain(digestLine(theme(), done("read", "bash")));
    assert.equal(line, "Read 1 file, ran 1 command");
});

test("a digest line names the call it waits on after the clauses", () => {
    const line = plain(digestLine(theme(), [{ name: "bash", status: "running" }], "npm test", 80));
    assert.equal(line, `Running 1 command${SEPARATOR}npm test`);
});

test("a narrow digest drops the waiting-on summary first and then truncates the clauses", () => {
    const calls: DigestCall[] = [
        { name: "read", status: "done" },
        { name: "bash", status: "running" },
    ];
    const clauses = plain(digestClauses(theme(), calls));
    const wide = plain(digestLine(theme(), calls, "npm test", visibleWidth(clauses) + 4));
    assert.equal(wide, clauses, "Without room for the summary the clauses stand alone");
    assert.doesNotMatch(wide, /…/);
    const narrow = plain(digestLine(theme(), calls, "npm test", 12));
    assert.ok(visibleWidth(narrow) <= 12);
    assert.match(narrow, /…$/);
    assert.doesNotMatch(narrow, /npm/);
});

test("a waiting-on summary is dropped rather than shown as a lone ellipsis", () => {
    const calls: DigestCall[] = [{ name: "bash", status: "running" }];
    const clauses = plain(digestClauses(theme(), calls));
    const separator = plain(SEPARATOR);
    // One cell of spare room could only hold the ellipsis.
    const width = visibleWidth(clauses) + visibleWidth(separator) + 1;
    const actual = plain(digestLine(theme(), calls, "npm test", width));
    assert.equal(actual, clauses);
});

test("attention counts survive when the width truncates the clauses", () => {
    const calls: DigestCall[] = [
        ...done("read", "read", "bash", "ls", "grep"),
        { name: "bash", status: "failed" },
    ];
    for (const width of [40, 24, 16]) {
        const line = plain(digestLine(theme(), calls, "npm test", width));
        assert.ok(visibleWidth(line) <= width, `fits ${width}: ${line}`);
        assert.match(line, /1 failed$/, `keeps the failure at ${width}`);
        assert.doesNotMatch(line, /npm test/);
    }
});

test("a width too small for the clauses leaves exactly the attention text", () => {
    const calls: DigestCall[] = [
        ...done("read", "read", "bash"),
        { name: "bash", status: "failed" },
    ];
    const attention = plain(digestLine(theme(), [{ name: "bash", status: "failed" }]));
    const clauses = plain(digestClauses(theme(), calls));
    const separator = plain(SEPARATOR);
    // Leaves room for the attention text but not for the separator plus a readable clause.
    const width = visibleWidth("1 failed") + 1;
    assert.ok(width < visibleWidth(clauses));
    const actual = plain(digestLine(theme(), calls, "npm test", width));
    assert.equal(actual, "1 failed");
    assert.ok(!actual.startsWith(separator.trim()), "No leading separator");
    assert.doesNotMatch(actual, /…/);
    assert.match(attention, /^.*1 failed$/);
});

test("only exact edit and write calls count as file edits", () => {
    assert.equal(isFileEdit("edit"), true);
    assert.equal(isFileEdit("write"), true);
    assert.equal(isFileEdit("read"), false);
    assert.equal(isFileEdit("fs.edit"), false);
    assert.equal(isFileEdit("multi_edit"), false);
});

test("a settled thought reads as past narration with its duration in seconds", () => {
    const heading = plain(thoughtHeading(theme(), 4200));
    assert.equal(heading, `${THINKING_MARK} Thought for ${formatSeconds(4200)}`);
    assert.match(heading, /Thought for 4\.2s$/);
    const untimed = plain(thoughtHeading(theme()));
    assert.equal(untimed, `${THINKING_MARK} Thought`);
});

test("seconds are formatted with one decimal", () => {
    assert.equal(formatSeconds(0), "0.0s");
    assert.equal(formatSeconds(12400), "12.4s");
});

test("a time reads in minutes once its tenths round to a full minute and in hours past sixty minutes", () => {
    assert.equal(formatSeconds(59_940), "59.9s");
    assert.equal(formatSeconds(59_960), "1m 0s");
    assert.equal(formatSeconds(404_400), "6m 44s");
    assert.equal(formatSeconds(3_600_000), "1h 0m");
    assert.equal(formatSeconds(4_320_000), "1h 12m");
});

test("a live mark replaces the Thought mark and keeps the time and subject", () => {
    const live = `${THINKING_MARK} Pondering`;
    const actual = plain(thoughtHeading(theme(), 3200, "Find the timing", Infinity, live));
    assert.equal(actual, `${live} for ${formatSeconds(3200)} (Find the timing)`);
    assert.doesNotMatch(actual, /Thought/);
});

/** Foreground colours a string sets, in order of appearance. */
const foregrounds = (text: string) => new Set(text.match(/\x1b\[38;[\d;]+m/g) ?? []);
const STAR_GLYPHS = /[·✢✳✶✻✽]/;
const VERB_PERIOD_MS = 3200;

test("a turn heading reads a star and the verb its elapsed time picks", () => {
    const animation = new TurnAnimation();
    TURN_VERBS.forEach((verb, index) => {
        // Half a period past each verb's start is long after it has resolved.
        const actual = plain(
            animation.render(theme(), 0, index * VERB_PERIOD_MS + VERB_PERIOD_MS / 2),
        );
        assert.equal(actual.slice(2), verb);
        assert.match(actual[0]!, STAR_GLYPHS);
        assert.equal(actual[1], " ");
    });
});

test("a turn heading starts over on the first verb after the last one", () => {
    const animation = new TurnAnimation();
    const elapsed = TURN_VERBS.length * VERB_PERIOD_MS + VERB_PERIOD_MS / 2;
    assert.equal(plain(animation.render(theme(), 0, elapsed)).slice(2), TURN_VERBS[0]);
});

test("a turn heading counts a negative elapsed time as none", () => {
    const animation = new TurnAnimation();
    assert.equal(
        plain(animation.render(theme(), 0, -5000)),
        plain(animation.render(theme(), 0, 0)),
    );
    assert.equal(plain(animation.render(theme(), 0, -5000)).slice(2), TURN_VERBS[0]);
});

test("a turn heading scrambles through stars while the next verb resolves", () => {
    const animation = new TurnAnimation();
    // Just after the first change, almost none of the new verb has resolved.
    const actual = plain(animation.render(theme(), 0, VERB_PERIOD_MS + 20)).slice(2);
    const expectedLength = Math.max(TURN_VERBS[0].length, TURN_VERBS[1].length);
    assert.equal([...actual].length, expectedLength);
    assert.match(actual, STAR_GLYPHS);
    assert.notEqual(actual, TURN_VERBS[1]);
});

test("a turn heading wears more than one stage colour across its letters", () => {
    const animation = new TurnAnimation();
    const actual = foregrounds(animation.render(theme(), 0, VERB_PERIOD_MS / 2));
    assert.ok(actual.size > 1, `${actual.size} colours`);
});

test("a right-aligned hint leaves the lead the rest of the row", () => {
    const hint = "[+] more";
    const room = leadRoom(40, hint);
    assert.ok(room > 0 && room < 40 - visibleWidth(hint), "A gap separates lead and hint");
    assert.equal(leadRoom(3, hint), 0, "A row narrower than its hint leaves no room");
});

test("the mode setting accepts narrative and rejects unknown values", () => {
    const defaults = Value.Default(themeSchema, {}) as Record<string, unknown>;
    assert.equal(Value.Check(themeSchema, { ...defaults, mode: "narrative" }), true);
    assert.equal(Value.Check(themeSchema, { ...defaults, mode: "dense" }), false);
});

test("the settings panel offers narrative as a mode choice with a preview", () => {
    const panel = createThemePanel({} as never);
    const mode = panel.fields.find((entry) => entry.path === "mode") as
        | {
              choices: { value: string }[];
              preview: (input: unknown) => { render(w: number): string[] };
          }
        | undefined;
    assert.ok(mode, "mode field exists");
    assert.deepEqual(
        mode.choices.map((choice) => choice.value),
        ["on", "compact", "narrative", "off"],
    );
    const rows = mode
        .preview({ value: "narrative", values: {}, scope: "global", theme: theme() })
        .render(100)
        .map(plain);
    const thought = rows.findIndex((row) => /Thought for/.test(row));
    const read = rows.findIndex((row) => /● Read 2 files \(.+\)/.test(row));
    const ran = rows.findIndex((row) => /● Ran \(.+\)/.test(row));
    const update = rows.findIndex((row) => /● Update\(.+\)/.test(row));
    assert.ok(thought >= 0 && read >= 0 && ran >= 0 && update >= 0, rows.join("\n"));
    assert.ok(
        thought < read && read < ran && ran < update,
        "Thought, ledger rows, then the change",
    );
    assert.ok(rows[update + 1]!.includes(`${RESULT_LEAD}Added 1 line, removed 1 line`));
});

type Block = AssistantMessage["content"][number];
const thinking = (text: string): Block => ({ type: "thinking", thinking: text });
const text = (value: string): Block => ({ type: "text", text: value });
const call: Block = { type: "toolCall", id: "c1", name: "bash", arguments: {} };
const message = (content: Block[], stopReason = "stop") =>
    ({ role: "assistant", content, stopReason, timestamp: 1 }) as unknown as AssistantMessage;

test("a stop notice is due for a length stop, and for an abort or error only without a tool call", () => {
    assert.equal(stopNotice(message([call], "length")), true);
    assert.equal(stopNotice(message([text("hi")], "length")), true);
    assert.equal(stopNotice(message([text("hi")], "aborted")), true);
    assert.equal(stopNotice(message([], "error")), true);
    assert.equal(stopNotice(message([call], "aborted")), false);
    assert.equal(stopNotice(message([call], "error")), false);
    assert.equal(stopNotice(message([text("hi")], "stop")), false);
    assert.equal(stopNotice(message([call], "toolUse")), false);
});

test("a message is wordless without non-empty text or a stop notice, and a missing message is wordless", () => {
    assert.equal(wordless(undefined), true);
    assert.equal(wordless(message([thinking("plan"), call], "toolUse")), true);
    assert.equal(wordless(message([text("  \n\t "), call], "toolUse")), true);
    assert.equal(wordless(message([thinking("plan"), text("hello"), call], "toolUse")), false);
    assert.equal(wordless(message([call], "length")), false);
    assert.equal(wordless(message([thinking("plan")], "aborted")), false);
    assert.equal(wordless(message([call], "aborted")), true);
});

test("a thinking run extends over consecutive thinking blocks and reports whether any holds a thought", () => {
    const run = message([
        thinking(""),
        thinking("idea"),
        thinking("  "),
        text("x"),
        thinking("later"),
    ]);
    assert.deepEqual(runExtent(run, 0), { end: 2, thought: true });
    assert.deepEqual(runExtent(run, 4), { end: 4, thought: true });
    const blank = message([thinking(" \n"), thinking(""), call]);
    assert.deepEqual(runExtent(blank, 0), { end: 1, thought: false });
});

test("a turn lead is the first run with a thought, skipping empty runs and honouring the bound", () => {
    const assistant = {} as Component;
    const other = {} as Component;
    const body = message([thinking(" "), text("x"), thinking("a"), thinking("b"), call]);
    assert.deepEqual(carryLead(assistant, body, undefined), { assistant, start: 2 });
    assert.equal(carryLead(assistant, body, undefined, 2), undefined, "the bound excludes block 2");
    assert.deepEqual(carryLead(assistant, body, undefined, 3), { assistant, start: 2 });
    assert.equal(carryLead(assistant, message([thinking(""), call]), undefined), undefined);
    const lead = { assistant: other, start: 5 };
    assert.equal(carryLead(assistant, body, lead), lead, "an existing lead is returned unchanged");
});

test("a file edit's verb names its change and other tools keep their name", () => {
    assert.equal(fileEditVerb("edit"), "Update");
    assert.equal(fileEditVerb("write"), "Write");
    assert.equal(fileEditVerb("read"), "read");
});

test("a change heading reads Verb(path) after its status mark and the path gives way to the width", () => {
    const change = {
        status: "done",
        verb: "Update",
        stage: "edit",
        path: "src/deep/a.ts",
    } as const;
    assert.match(plain(changeTitle(theme(), change, 80)), /^● Update\(src\/deep\/a\.ts\)$/);
    const narrow = plain(changeTitle(theme(), change, 20));
    assert.ok(visibleWidth(narrow) <= 20, narrow);
    assert.match(narrow, /^● Update\(.*\)$/);
});

test("change counts name added and removed lines, singular or plural, and omit a zero part", () => {
    assert.equal(plain(changeCounts(theme(), 3, 1)), "Added 3 lines, removed 1 line");
    assert.equal(plain(changeCounts(theme(), 1, 2)), "Added 1 line, removed 2 lines");
    assert.equal(plain(changeCounts(theme(), 2, 0)), "Added 2 lines");
    assert.equal(plain(changeCounts(theme(), 0, 5)), "Removed 5 lines");
    assert.equal(changeCounts(theme(), 0, 0), "");
});

test("a write count names the lines written and the path", () => {
    assert.equal(plain(writeCount(theme(), 9, "src/a.ts")), "Wrote 9 lines to src/a.ts");
    assert.equal(plain(writeCount(theme(), 1, "a.ts")), "Wrote 1 line to a.ts");
});

test("a thought heading names its subject and drops it when the width leaves no room", () => {
    const named = plain(thoughtHeading(theme(), 4200, "Find the timing"));
    assert.equal(named, `${THINKING_MARK} Thought for 4.2s (Find the timing)`);
    const bare = `${THINKING_MARK} Thought for 4.2s`;
    assert.equal(
        plain(thoughtHeading(theme(), 4200, "Find the timing", visibleWidth(bare) + 2)),
        bare,
    );
});

test("a first sentence ends at the first stop, drops markdown marks and falls back to the line", () => {
    assert.equal(firstSentence("Find the **timing**. Then fix it."), "Find the timing.");
    assert.equal(firstSentence("## Plan the change\nmore"), "Plan the change more");
    assert.equal(firstSentence("v1.2 stays whole"), "v1.2 stays whole");
});
