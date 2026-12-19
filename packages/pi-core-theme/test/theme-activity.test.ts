import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
    getThemeByName,
    setThemeInstance,
} from "../../../node_modules/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js";
import { config, DEFAULT_CONFIG, setConfig } from "../src/config/config.ts";
import {
    LUNE_THEME_RENDERER,
    publishThemeRenderer,
    type LuneActivity,
    type LuneActivityEntry,
    type LuneStage,
    type LuneThemeRenderer,
} from "../src/protocol.ts";
import { ActivityCard, ActivityInteraction } from "../src/renderer/activity-card.ts";
import { HIDDEN_OUTPUT, RESULT_INDENT, RESULT_LEAD } from "../src/renderer/cards.ts";
import { SPINE_GUTTER, spineRail, withSpineSlot, type SpineSlot } from "../src/renderer/spine.ts";
import { ExpansionState } from "../src/ui/expansion.ts";
import { HoverState } from "../src/ui/hover.ts";
import { SHOW_MORE } from "../src/ui/style.ts";
import { nestedArgs, nestedCalls, overallStatus } from "../src/renderer/tool/activity.ts";
import { attentionCounts, callCounts } from "../src/renderer/tool/presentation.ts";
import { stageText } from "../src/ui/style.ts";
import { enableBoldStyling } from "./harness/theme.ts";

const globals = globalThis as Record<symbol, unknown>;

function renderer(): LuneThemeRenderer {
    return {
        version: 1,
        renderActivity: () => ({ render: () => [], invalidate() {} }),
    };
}

function protocolFixture(t: TestContext) {
    // Another test file in the same process may leave a host mounted; start from a clean slate.
    const previous = Object.getOwnPropertyDescriptor(globals, LUNE_THEME_RENDERER);
    delete globals[LUNE_THEME_RENDERER];
    t.after(() => {
        delete globals[LUNE_THEME_RENDERER];
        if (previous) Object.defineProperty(globals, LUNE_THEME_RENDERER, previous);
    });
}

test("the published renderer is found under the shared symbol and the release removes it", (t) => {
    protocolFixture(t);
    const published = renderer();

    const release = publishThemeRenderer(published);
    const whilePublished = globals[LUNE_THEME_RENDERER];
    release();

    assert.equal(LUNE_THEME_RENDERER, Symbol.for("@lune_99/pi-core-theme/renderer/v1"));
    assert.equal(whilePublished, published);
    assert.equal(LUNE_THEME_RENDERER in globals, false);
});

test("an older release leaves a newer publisher in place and is safe to call twice", (t) => {
    protocolFixture(t);
    const older = renderer();
    const newer = renderer();
    const releaseOlder = publishThemeRenderer(older);
    const releaseNewer = publishThemeRenderer(newer);

    releaseOlder();
    releaseOlder();
    const afterOlderRelease = globals[LUNE_THEME_RENDERER];
    releaseNewer();

    assert.equal(afterOlderRelease, newer);
    assert.equal(LUNE_THEME_RENDERER in globals, false);
});

test("a stale release does not remove a renderer published again after it was released", (t) => {
    protocolFixture(t);
    const first = renderer();
    const second = renderer();
    const releaseFirst = publishThemeRenderer(first);
    releaseFirst();
    const releaseSecond = publishThemeRenderer(second);

    releaseFirst();

    assert.equal(globals[LUNE_THEME_RENDERER], second);
    releaseSecond();
    assert.equal(LUNE_THEME_RENDERER in globals, false);
});

const EXPAND = "ctrl+o";
let entryCount = 0;
function cardFixture(t: TestContext, previewLines = 3) {
    const previous = { ...config, excludeRenderers: [...config.excludeRenderers] };
    initTheme("dark");
    const theme = getThemeByName("dark")!;
    setThemeInstance(theme);
    setConfig({ ...DEFAULT_CONFIG, mode: "on", previewLines });
    t.after(() => setConfig(previous));
    return theme;
}

function activity(entries: LuneActivityEntry[], extra: Partial<LuneActivity> = {}): LuneActivity {
    return { title: "Agents", entries, ...extra };
}
function entry(overrides: Partial<LuneActivityEntry> = {}): LuneActivityEntry {
    return { name: `tool${entryCount++}`, status: "done", ...overrides };
}
function numbered(count: number) {
    return Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");
}
function card(theme: Theme, value: LuneActivity, expanded: boolean, key = () => EXPAND) {
    return new ActivityCard(value, expanded, theme, key);
}
function plain(rows: string[]) {
    return rows.map(stripVTControlCharacters);
}

test("collapsed header joins the summary with only non-zero attention counts", (t) => {
    const theme = cardFixture(t);
    const value = activity(
        [
            entry({ status: "running" }),
            entry({ status: "running" }),
            entry({ status: "failed" }),
            entry({ status: "cancelled" }),
            entry({ status: "done" }),
        ],
        { summary: "5 tasks" },
    );

    const actual = plain(card(theme, value, false).render(120))[0];

    assert.equal(actual, "● Agents  5 tasks · 2 running · 1 failed · 1 cancelled");
});

test("the header has no trailing separator when nothing needs attention and no summary is given", (t) => {
    const theme = cardFixture(t);
    const value = activity([entry(), entry({ status: "done" })]);

    const actual = plain(card(theme, value, false).render(120))[0];

    assert.equal(actual, "● Agents");
});

test("a background shell activity inherits the run stage from its bash entries", (t) => {
    const theme = cardFixture(t);
    enableBoldStyling(t, theme);
    const value = activity(
        [
            entry({ name: "bash", summary: "first job" }),
            entry({ name: "bash", summary: "second job" }),
        ],
        { title: "background shell" },
    );
    const expected = theme.bold(stageText(theme, "run", value.title));
    const regularName = stageText(theme, "run", "bash");
    const boldName = theme.bold(regularName);

    for (const expanded of [false, true]) {
        const [heading, ...rows] = card(theme, value, expanded).render(120);
        assert.ok(heading?.includes(expected), `staged heading with expanded=${expanded}`);
        assert.equal(rows.length, value.entries.length);
        for (const row of rows) {
            assert.ok(row.includes(regularName), "entry uses the run stage");
            assert.ok(!row.includes(boldName), "entry stays regular weight");
        }
    }
});

test("explicit entry stages override name inference and can set the activity heading color", (t) => {
    const theme = cardFixture(t);
    enableBoldStyling(t, theme);
    const value = activity(
        [entry({ name: "worker", stage: "agent" }), entry({ name: "bash", stage: "agent" })],
        { title: "subagent" },
    );
    const expected = theme.bold(stageText(theme, "agent", value.title));

    const [heading, worker, bash] = card(theme, value, false).render(120);
    assert.ok(heading?.includes(expected), "entry overrides produce a common agent stage");
    assert.ok(worker?.includes(stageText(theme, "agent", "worker")));
    assert.ok(bash?.includes(stageText(theme, "agent", "bash")));
});

test("mixed activity stages use toolTitle until an explicit activity stage takes precedence", (t) => {
    const theme = cardFixture(t);
    enableBoldStyling(t, theme);
    const mixed = activity([entry({ name: "read" }), entry({ name: "bash" })]);
    const genericTitle = theme.bold(theme.fg("toolTitle", mixed.title));
    const agentTitle = theme.bold(stageText(theme, "agent", mixed.title));

    const [generic] = card(theme, mixed, false).render(120);
    const [explicit, read, bash] = card(theme, { ...mixed, stage: "agent" }, false).render(120);
    assert.ok(generic?.includes(genericTitle), "mixed stages use the generic heading color");
    assert.ok(explicit?.includes(agentTitle), "the explicit activity stage colors the heading");
    assert.ok(read?.includes(stageText(theme, "read", "read")));
    assert.ok(bash?.includes(stageText(theme, "run", "bash")));
});

test("unknown activity and entry stages fall back to the inferred stage or toolTitle", (t) => {
    const theme = cardFixture(t);
    enableBoldStyling(t, theme);
    const stage = "unknown-stage" as unknown as LuneStage;
    const bash = entry({ name: "bash", stage });
    const worker = entry({ name: "worker", stage });
    const fromName = activity([bash], { stage });
    const noStage = activity([bash, worker], { stage });

    const [stagedTitle, stagedRow] = card(theme, fromName, false).render(120);
    const [genericTitle, , genericRow] = card(theme, noStage, false).render(120);
    assert.ok(stagedTitle?.includes(theme.bold(stageText(theme, "run", fromName.title))));
    assert.ok(stagedRow?.includes(stageText(theme, "run", bash.name)));
    assert.ok(genericTitle?.includes(theme.bold(theme.fg("toolTitle", noStage.title))));
    assert.ok(genericRow?.includes(theme.fg("toolTitle", worker.name)));
});

test("collapsed rows are indented three columns and use a closing branch for the last entry", (t) => {
    const theme = cardFixture(t);
    const value = activity([
        entry({ name: "first", summary: "alpha", durationMs: 1200 }),
        entry({ name: "second", status: "failed", detail: "exit 1" }),
        entry({ name: "third", status: "cancelled" }),
    ]);

    const actual = plain(card(theme, value, false).render(120));

    const expected = [
        "● Agents  1 failed · 1 cancelled",
        "   ├ ● first  alpha · 1.2s",
        "   ├ ● second · exit 1",
        "   └ ○ third",
    ];
    assert.deepEqual(actual, expected);
});

test("collapsed output keeps the last preview lines and reports how many earlier lines are hidden", (t) => {
    const theme = cardFixture(t, 3);
    const value = activity([entry({ name: "run", output: numbered(5) })]);

    const actual = plain(card(theme, value, false).render(120));

    const expected = [
        "● Agents",
        "   └ ● run",
        "       line 3",
        "       line 4",
        "       line 5",
        "       [+] 2 earlier lines · ctrl+o to expand",
    ];
    assert.deepEqual(actual, expected);
});

test("the hidden-line hint is singular for one earlier line and absent when everything fits", (t) => {
    const theme = cardFixture(t, 3);
    const oneHidden = activity([entry({ output: numbered(4) })]);
    const fits = activity([entry({ output: numbered(3) })]);

    const hint = plain(card(theme, oneHidden, false).render(120)).at(-1);
    const fitting = plain(card(theme, fits, false).render(120)).join("\n");

    assert.equal(hint, "       [+] 1 earlier line · ctrl+o to expand");
    assert.doesNotMatch(fitting, /\[\+\]|to expand/);
});

test("with no preview lines the hint counts all lines without saying earlier", (t) => {
    const theme = cardFixture(t, 0);
    const many = activity([entry({ name: "run", output: numbered(4) })]);
    const single = activity([entry({ name: "run", output: "only" })]);

    const manyRows = plain(card(theme, many, false).render(120));
    const singleRows = plain(card(theme, single, false).render(120));

    assert.deepEqual(manyRows.slice(2), ["       [+] 4 lines · ctrl+o to expand"]);
    assert.deepEqual(singleRows.slice(2), ["       [+] 1 line · ctrl+o to expand"]);
});

test("the hint names the key supplied by the caller each time it renders", (t) => {
    const theme = cardFixture(t, 0);
    let key = "ctrl+o";
    const value = activity([entry({ output: "text" })]);
    const first = card(theme, value, false, () => key);
    const before = plain(first.render(120)).at(-1);

    key = "alt+e";
    first.invalidate();
    const after = plain(first.render(120)).at(-1);

    assert.equal(before, "       [+] 1 line · ctrl+o to expand");
    assert.equal(after, "       [+] 1 line · alt+e to expand");
});

test("output wrapped by a narrow width counts wrapped lines and keeps the wrapped tail", (t) => {
    const theme = cardFixture(t, 2);
    // A 51-column row leaves 43 for the body after the scrollbar and both indents.
    const value = activity([entry({ output: `${"a".repeat(43)}${"b".repeat(43)}cccc` })]);

    const actual = plain(card(theme, value, false).render(51));

    const expected = [
        "● Agents",
        `   └ ● ${value.entries[0]!.name}`,
        `       ${"b".repeat(43)}`,
        "       cccc",
        "       [+] 1 earlier line · ctrl+o to expand",
    ];
    assert.deepEqual(actual, expected);
});

test("errors are shown under their row in the error colour ahead of the output, even without preview lines", (t) => {
    const theme = cardFixture(t, 0);
    const value = activity([
        entry({ name: "broken", status: "failed", error: "boom\nsecond", output: "tail" }),
    ]);

    const rendered = card(theme, value, false).render(120);

    const actual = plain(rendered);
    assert.deepEqual(actual, [
        "● Agents  1 failed",
        "   └ ● broken",
        "       boom",
        "       second",
        "       [+] 1 line · ctrl+o to expand",
    ]);
    assert.ok(rendered[2]!.includes(theme.fg("error", "boom")));
    assert.ok(rendered[3]!.includes(theme.fg("error", "second")));
});

test("preview output uses the tool output colour and the hint uses the dim colour", (t) => {
    const theme = cardFixture(t, 1);
    const value = activity([entry({ output: "one\ntwo" })]);

    const rendered = card(theme, value, false).render(120);

    assert.ok(rendered[2]!.includes(theme.fg("toolOutput", "two")));
    assert.ok(rendered[3]!.includes(theme.fg("dim", "[+] 1 earlier line · ctrl+o to expand")));
});

test("terminal control sequences and trailing blank lines are stripped from output", (t) => {
    const theme = cardFixture(t, 5);
    const value = activity([entry({ output: "\x1b[31mred\x1b[0m\r\nnext\n\n" })]);

    const actual = plain(card(theme, value, false).render(120)).slice(2);

    assert.deepEqual(actual, ["       red", "       next"]);
});

test("expanded cards show every output line without a hint and frame every row", (t) => {
    const theme = cardFixture(t, 2);
    const value = activity([entry({ name: "run", output: numbered(6), error: "bad" })], {
        summary: "1 task",
    });

    const rows = plain(card(theme, value, true).render(40));

    const expected = [
        "● Agents  1 task",
        "└ ● run",
        "    bad",
        ...Array.from({ length: 6 }, (_, index) => `    line ${index + 1}`),
    ].map((row) => `│ ${row.padEnd(37)} `);
    assert.deepEqual(rows, expected);
});

test("expanded cards keep tree branches for several entries", (t) => {
    const theme = cardFixture(t);
    const value = activity([entry({ name: "a" }), entry({ name: "b" })]);

    const actual = plain(card(theme, value, true).render(30)).map((row) => row.trimEnd());

    assert.deepEqual(actual, ["│ ● Agents", "│ ├ ● a", "│ └ ● b"]);
});

test("collapsed rows reserve a scrollbar column and expanded rows fit the full width", (t) => {
    const theme = cardFixture(t, 3);
    const value = activity(
        [
            entry({
                name: "运行命令",
                summary: "一个很长的说明 ".repeat(8),
                status: "failed",
                detail: "exit 127",
                durationMs: 65_000,
                error: "错误信息 ".repeat(6),
                output: `${"x".repeat(90)}\n${"宽字符".repeat(20)}\n${numbered(8)}`,
            }),
            entry({ name: "second-with-a-very-long-name", status: "running" }),
            entry({ status: "cancelled", summary: "tail" }),
        ],
        { title: "A deliberately long activity title", summary: "3 tasks in total" },
    );
    const widths = [...Array.from({ length: 20 }, (_, index) => index + 1), 30, 40, 80, 120];

    for (const expanded of [false, true]) {
        for (const width of widths) {
            const rows = card(theme, value, expanded).render(width);
            const limit = expanded || width === 1 ? width : width - 1;
            for (const row of rows)
                assert.ok(
                    visibleWidth(row) <= limit,
                    `expanded=${expanded} width=${width}: ${JSON.stringify(stripVTControlCharacters(row))} is ${visibleWidth(row)} columns`,
                );
        }
    }
});

test("an activity without entries renders only its heading", (t) => {
    const theme = cardFixture(t);

    const actual = plain(card(theme, activity([], { title: "Idle" }), false).render(80));

    assert.equal(actual.length, 1);
    assert.match(actual[0]!, /^. Idle/);
});

test("repeated renders at the same width reuse the lines until invalidated or configuration changes", (t) => {
    const theme = cardFixture(t, 3);
    const subject = card(theme, activity([entry({ output: numbered(6) })]), false);

    const first = subject.render(80);
    const second = subject.render(80);
    const otherWidth = subject.render(60);
    const sameWidthAgain = subject.render(80);
    subject.invalidate();
    const afterInvalidate = subject.render(80);
    setConfig({ ...config, previewLines: 1 });
    const afterConfig = subject.render(80);

    assert.equal(second, first);
    assert.notEqual(otherWidth, first);
    assert.notEqual(sameWidthAgain, first);
    assert.notEqual(afterInvalidate, sameWidthAgain);
    assert.deepEqual(afterInvalidate, sameWidthAgain);
    assert.equal(plain(afterConfig).filter((row) => /line \d/.test(row)).length, 1);
});

test("attention counts list only running, failed and cancelled calls, and call counts lead with the total", (t) => {
    const theme = cardFixture(t);
    const statuses = ["done", "running", "failed", "failed", "cancelled", "done"] as const;
    const settled = ["done", "done"] as const;

    const attention = plain(attentionCounts(theme, statuses)).filter(Boolean);
    const settledAttention = plain(attentionCounts(theme, settled)).filter(Boolean);
    const totals = plain([callCounts(theme, statuses), callCounts(theme, ["done"])]);

    assert.deepEqual(attention, ["1 running", "2 failed", "1 cancelled"]);
    assert.deepEqual(settledAttention, []);
    assert.deepEqual(totals, ["6 calls · 1 running · 2 failed · 1 cancelled", "1 call"]);
});

test("waiting status has lower priority than running and failed, higher than cancelled and done, and reports waiting counts", (t) => {
    const theme = cardFixture(t, 2);
    assert.equal(overallStatus(["failed", "running", "waiting", "cancelled", "done"]), "failed");
    assert.equal(overallStatus(["running", "waiting", "cancelled", "done"]), "running");
    assert.equal(overallStatus(["waiting", "cancelled", "done"]), "waiting");
    assert.equal(overallStatus(["cancelled", "done"]), "cancelled");
    assert.equal(overallStatus(["done"]), "done");

    const statuses = ["done", "running", "waiting", "waiting", "failed", "cancelled"] as const;
    const attention = attentionCounts(theme, statuses).filter(Boolean);
    assert.deepEqual(attention, [
        theme.fg("muted", "1 running"),
        theme.fg("warning", "2 waiting"),
        theme.fg("error", "1 failed"),
        "1 cancelled",
    ]);

    const waitingCard = card(
        theme,
        activity([
            entry({ name: "ask", status: "waiting", detail: "awaiting reply", output: "line 1" }),
            entry({ name: "done", status: "done" }),
        ]),
        false,
    );
    const rendered = waitingCard.render(120);
    assert.deepEqual(plain(rendered), [
        "? Agents  1 waiting",
        "   ├ ? ask · awaiting reply",
        "       line 1",
        "   └ ● done",
    ]);
    assert.ok(rendered[0]!.includes(theme.fg("warning", "?")));
    assert.ok(rendered[0]!.includes(theme.fg("warning", "1 waiting")));
    assert.ok(rendered[1]!.includes(theme.fg("warning", "?")));
    assert.doesNotMatch(plain(rendered).join("\n"), /\[\?\]|\[X\]|· waiting/);

    const normalized = nestedCalls(
        {},
        {
            calls: [
                { name: "ask_user_questions", status: "waiting" },
                { name: "goal_wait", status: "needs_input" },
            ],
        },
        [],
        false,
        false,
    );
    assert.deepEqual(
        normalized.map((call) => call.status),
        ["waiting", "waiting"],
    );
});

test("expanded activity output uses body text color", (t) => {
    const theme = cardFixture(t, 2);
    const rendered = card(theme, activity([entry({ output: "expanded-line" })]), true).render(80);
    assert.ok(rendered.some((row) => row.includes(theme.fg("text", "expanded-line"))));
});

test("clipped nested arguments keep the fields before the clip and plain text yields none", () => {
    const call = (args: unknown) => ({ name: "bash", args, status: "done" as const });
    const clippedCommand = nestedArgs(call(`{"command":"python3 - <<'PY'\\nprint(1)\\nprint(2...`));
    assert.equal(typeof clippedCommand?.command, "string");
    assert.ok((clippedCommand!.command as string).startsWith("python3"));
    assert.deepEqual(nestedArgs(call('{"path":"a","limit":null,"offset":nul...')), {
        path: "a",
        limit: null,
    });
    assert.equal(nestedArgs(call("not json")), undefined);
    assert.deepEqual(nestedArgs(call('{"path":"a"}')), { path: "a" });
    assert.deepEqual(nestedArgs(call({ path: "a" })), { path: "a" });
});

test("a narrative collapsed activity hangs each entry on one result line without output", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const value = activity([
        entry({ name: "first", summary: "alpha", output: numbered(5) }),
        entry({ name: "second", status: "failed", detail: "exit 1", output: numbered(5) }),
    ]);

    const actual = plain(card(theme, value, false).render(120));

    assert.equal(actual.length, 3, "Heading plus one line per entry");
    assert.match(actual[0]!, /^● Agents/);
    assert.ok(actual[1]!.startsWith(`${RESULT_LEAD}`), actual[1]);
    assert.match(actual[1]!, /first\s+alpha/);
    assert.ok(actual[2]!.startsWith(RESULT_INDENT), actual[2]);
    assert.ok(!actual[2]!.startsWith(RESULT_LEAD));
    assert.match(actual[2]!, /second.*exit 1/);
    assert.doesNotMatch(actual.join("\n"), /line \d|\[\+\]|ctrl\+o/);
});

test("a narrative activity keeps its framed rows and output once expanded", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const value = activity([entry({ name: "first", output: numbered(2) })]);

    const actual = plain(card(theme, value, true).render(120));

    assert.ok(actual.some((row) => row.includes("line 2")));
    assert.ok(!actual.some((row) => row.startsWith(RESULT_LEAD)));
});

// A notice seats its card in the spine slot the transcript opens around its render.
const slotOf = (theme: Theme, continued: boolean): SpineSlot => ({
    lead: continued ? spineRail(theme) : " ".repeat(SPINE_GUTTER),
    continued,
    seated: false,
});
const seat = <T>(slot: SpineSlot, draw: () => T) => withSpineSlot(slot, draw);
const TOLD = { verb: "Finished", one: "shell" } as const;

test("a narrative collapsed activity seated on the spine is one ledger row led by its told verb", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const value = activity(
        [
            entry({ name: "bash", summary: "npm test" }),
            entry({ name: "bash", summary: "npm run build" }),
        ],
        { told: TOLD },
    );
    const slot = slotOf(theme, true);

    const actual = plain(seat(slot, () => card(theme, value, false).render(120)));

    assert.equal(actual.length, 1);
    assert.ok(actual[0]!.startsWith(plain([slot.lead])[0]!), "the row starts with the spine lead");
    assert.ok(actual[0]!.includes(TOLD.verb), actual[0]);
    assert.ok(actual[0]!.includes(`2 ${TOLD.one}s`), actual[0]);
    assert.ok(actual[0]!.includes("npm test, npm run build"), actual[0]);
    assert.equal(slot.seated, true);
});

test("a seated activity names each entry before its summary when told asks for it", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const value = activity([entry({ name: "reviewer", summary: "check the diff" })], {
        told: { ...TOLD, named: true },
    });

    const actual = plain(seat(slotOf(theme, true), () => card(theme, value, false).render(120)));

    assert.ok(actual[0]!.includes("reviewer: check the diff"), actual[0]);
});

test("a seated activity without told leads its row with its title and counts nothing", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const value = activity([entry({ summary: "one" }), entry({ summary: "two" })], {
        title: "Reports",
    });

    const actual = plain(seat(slotOf(theme, true), () => card(theme, value, false).render(120)));

    assert.equal(actual.length, 1);
    assert.ok(actual[0]!.includes(value.title), actual[0]);
    assert.doesNotMatch(actual[0]!, /\b2\b/);
});

test("a seated activity row stays within its width and keeps its [+] more hint", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const value = activity([entry({ name: "bash", summary: "x".repeat(200) })], { told: TOLD });
    const interaction = new ActivityInteraction(new HoverState(), new ExpansionState(), () => {});

    const rendered = seat(slotOf(theme, true), () =>
        new ActivityCard(value, false, theme, () => EXPAND, { key: {}, interaction }).render(60),
    );

    assert.equal(rendered.length, 1);
    assert.ok(visibleWidth(rendered[0]!) <= 59, "one column stays free for Pi's scrollbar");
    assert.ok(plain(rendered)[0]!.endsWith(SHOW_MORE));
});

test("an activity outside a spine slot, or outside narrative mode, keeps its heading card", (t) => {
    const theme = cardFixture(t);
    const value = activity([entry({ name: "bash", summary: "a" })], { told: TOLD });
    setConfig({ ...config, mode: "narrative" });
    const noSlot = plain(card(theme, value, false).render(120));
    setConfig({ ...config, mode: "on" });
    const slot = slotOf(theme, true);
    const notNarrative = plain(seat(slot, () => card(theme, value, false).render(120)));

    assert.match(noSlot[0]!, /^● Agents/);
    assert.match(notNarrative[0]!, /Agents/);
    assert.equal(slot.seated, false);
});

test("an open activity continuing a turn hangs its box from the rail, and one opening a stretch does not seat", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const value = activity([entry({ name: "first", output: numbered(2) })], { told: TOLD });
    const plainBox = plain(card(theme, value, true).render(120));
    const continued = slotOf(theme, true);
    const standalone = slotOf(theme, false);

    const seated = seat(continued, () => card(theme, value, true).render(120));
    const unseated = plain(seat(standalone, () => card(theme, value, true).render(120)));

    // The box is the usual one drawn in the room the prefix leaves.
    const narrower = plain(card(theme, value, true).render(120 - SPINE_GUTTER));
    const prefix = visibleWidth(continued.lead);
    assert.equal(prefix, SPINE_GUTTER);
    assert.deepEqual(
        plain(seated).map((row) => row.slice(prefix)),
        narrower,
    );
    assert.ok(plain(seated)[0]!.startsWith(plain([continued.lead])[0]!));
    assert.ok(seated.every((row) => visibleWidth(row) <= 120));
    assert.equal(continued.seated, true);
    assert.equal(standalone.seated, false, "an open card outside a turn draws as usual");
    assert.deepEqual(unseated, plainBox);
});

test("a seated collapsed activity opens from its row's hint", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const value = activity([entry({ name: "bash", summary: "a" })], { told: TOLD });
    const interaction = new ActivityInteraction(new HoverState(), new ExpansionState(), () => {});
    const seated = new ActivityCard(value, false, theme, () => EXPAND, { key: {}, interaction });
    const row = plain(seat(slotOf(theme, true), () => seated.render(120)))[0]!;
    const column = row.indexOf(SHOW_MORE);
    assert.ok(column > 0, row);

    const event = (x: number) =>
        ({
            type: "click",
            button: "left",
            x,
            y: 0,
            screenX: x,
            screenY: 0,
            width: 120,
            height: 1,
        }) as never;
    const result = seated.handleMouse(event(column));

    assert.deepEqual(result, { handled: true, render: true });
    const open = plain(seat(slotOf(theme, true), () => seated.render(120)));
    assert.ok(open.length > 1, "the card now draws its box");
});

test("clicking the hidden-output row of a seated open activity opens the full output", (t) => {
    const theme = cardFixture(t);
    setConfig({ ...config, mode: "narrative" });
    const opened: string[] = [];
    const interaction = new ActivityInteraction(new HoverState(), new ExpansionState(), (title) =>
        opened.push(title),
    );
    const value = activity([entry({ name: "bash", output: numbered(20) })], { told: TOLD });
    const seated = new ActivityCard(value, true, theme, () => EXPAND, { key: {}, interaction });
    const rows = plain(seat(slotOf(theme, true), () => seated.render(120)));
    const y = rows.findIndex((row) => row.includes(HIDDEN_OUTPUT));
    assert.ok(y >= 0, rows.join("\n"));
    const x = rows[y]!.indexOf(HIDDEN_OUTPUT);

    seated.handleMouse({
        type: "click",
        button: "left",
        x,
        y,
        screenX: x,
        screenY: y,
        width: 120,
        height: rows.length,
    } as never);

    assert.equal(opened.length, 1);
});
