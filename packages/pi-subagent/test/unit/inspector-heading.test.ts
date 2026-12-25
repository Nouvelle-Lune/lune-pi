import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi, type TuiMouseEvent } from "@earendil-works/pi-tui";

import { SubagentInspector } from "../../src/inspector/inspector.ts";
import { BODY_TOP, paneGeometry } from "../../src/inspector/layout.ts";
import { definitionsDir, runSessionFile } from "../../src/paths.ts";
import { openRunFile } from "../../src/run/run-file.ts";
import {
    assistantMessage,
    fakeCtx,
    fakeTheme,
    parentSession,
    tempAgentDir,
    turn,
    userMessage,
    type RunFileSpec,
} from "./support.ts";

const ROWS = 24;
const done = { status: "done", summary: "ok" } as const;

/** One run in a real manager, opened in an inspector over a plain theme. */
function panel(
    t: TestContext,
    spec: RunFileSpec,
    options: {
        damage?: (file: string) => void;
        otherBranch?: boolean;
        /** Started from a definition file of this scope. */
        agent?: { name: string; scope: "user" | "project" };
        tag?: boolean;
    } = {},
) {
    const agentDir = tempAgentDir(t);
    const session = parentSession(t, agentDir);

    const { agent } = options;

    session.spawn(
        "aaaa0001",
        agent
            ? {
                  ...spec,
                  snapshot: {
                      ...spec.snapshot,
                      definition: {
                          name: agent.name,
                          body: "Review.",
                          file:
                              agent.scope === "user"
                                  ? join(definitionsDir(agentDir), `${agent.name}.md`)
                                  : `/work/.pi/lune-subagents/${agent.name}.md`,
                      },
                  },
              }
            : spec,
    );
    options.damage?.(runSessionFile(session.parentId, "aaaa0001", agentDir));

    const { ctx } = fakeCtx({
        sessionManager: session.sessionManager,
        theme: fakeTheme({ tag: options.tag }),
    });
    const manager = session.manager();

    if (options.otherBranch) {
        // An empty leaf puts every run on another branch.
        session.sessionManager.resetLeaf();
    }

    const inspector = new SubagentInspector(
        { ctx, manager, onSeen: () => undefined },
        () => undefined,
        () => undefined,
        () => ROWS,
    );

    t.after(() => inspector.dispose());

    return {
        inspector,
        run: manager.branchRuns()[0]!,
        /** The right pane's body rows, without borders and padding. */
        right(width: number): string[] {
            const geometry = paneGeometry(width, ROWS);
            const lines = inspector.render(width);

            return lines
                .slice(BODY_TOP, BODY_TOP + geometry.bodyHeight)
                .map((line) => line.split("│")[2]!.trim());
        },
        rightWidth: (width: number) => paneGeometry(width, ROWS).rightWidth,
    };
}

function named(name: string, model = "anthropic/claude-opus-5-5"): RunFileSpec {
    return {
        snapshot: { name, model, thinking: "high" },
        messages: [userMessage("Review the diff."), assistantMessage("Looking now.")],
        turns: [turn({ report: done })],
    };
}

test("a wide pane shows the full title and the labelled model row below it", (t) => {
    const { right } = panel(t, named("security-reviewer"));
    const rows = right(140);

    assert.equal(rows[0], "security-reviewer · aaaa0001 · idle · done");
    assert.equal(rows[1], "Model anthropic/claude-opus-5-5 · high");
});

test("the details view adds a label to the title", (t) => {
    const { inspector, right } = panel(t, named("security-reviewer"));

    inspector.handleInput("d");

    assert.equal(right(140)[0], "security-reviewer · aaaa0001 · idle · done · details");
});

test("a narrow pane drops the Model label first", (t) => {
    const { right } = panel(t, named("security-reviewer"));
    const rows = right(60);

    assert.equal(rows[1], "anthropic/claude-opus-5-5 · high");
});

test("the title drops the id, then the report, then the state, and always keeps the name", (t) => {
    const cases: Array<[name: string, expected: string]> = [
        ["a".repeat(30), `${"a".repeat(30)} · idle · done`],
        ["b".repeat(36), `${"b".repeat(36)} · idle`],
        ["c".repeat(42), "c".repeat(42)],
    ];

    for (const [name, expected] of cases) {
        const { right } = panel(t, named(name));

        assert.equal(right(72)[0], expected);
    }
});

test("a long model gets its own wrapped rows, then a level row, and nothing is cut", (t) => {
    const model = "provider-with-a-long-name/model-with-an-extremely-long-identifier-v2-20260101";
    const { right, rightWidth } = panel(t, named("security-reviewer", model));
    const rows = right(72);
    const contentWidth = rightWidth(72) - 2;
    const wrapped = wrapTextWithAnsi(model, contentWidth);

    assert.ok(wrapped.length >= 2);
    assert.deepEqual(rows.slice(1, 1 + wrapped.length), wrapped);
    assert.equal(rows[1 + wrapped.length], "high");
    assert.equal(rows.slice(1, 1 + wrapped.length).join(""), model);

    for (const row of rows) {
        assert.ok(visibleWidth(row) <= contentWidth, row);
    }
});

test("a run whose file cannot be read has a title and no model row", (t) => {
    const { right } = panel(t, named("security-reviewer"), {
        damage: (file) => writeFileSync(file, "{not json at all\n"),
    });
    const rows = right(140);

    assert.equal(rows[0], "aaaa0001 · failed");
    assert.doesNotMatch(rows.slice(1).join("\n"), /Model/);
});

test("the transcript keeps its rows below a model heading that wraps", (t) => {
    const model = "provider-with-a-long-name/model-with-an-extremely-long-identifier-v2-20260101";
    const wide = panel(t, named("security-reviewer"));
    const narrow = panel(t, named("security-reviewer", model));
    const first = (rows: string[]) => rows.findIndex((row) => row.includes("Review the diff."));

    // Narrow: title, two model rows, level row; wide: title and one model row.
    assert.equal(first(narrow.right(72)) - first(wide.right(140)), 2);
});

test("presses on the transcript are not claimed, whatever row they hit", (t) => {
    const model = "provider-with-a-long-name/model-with-an-extremely-long-identifier-v2-20260101";
    const { inspector, right } = panel(t, {
        snapshot: { name: "security-reviewer", model, thinking: "high" },
        messages: [userMessage("Review the diff."), assistantMessage("Looking now.")],
        turns: [turn({ report: done })],
    });
    const geometry = paneGeometry(72, ROWS);
    const rows = right(72);
    const press = (row: number): ReturnType<SubagentInspector["handleMouse"]> =>
        inspector.handleMouse({
            type: "press",
            button: "left",
            x: geometry.rightStart + 3,
            y: BODY_TOP + row,
        } as TuiMouseEvent);
    const firstTranscriptRow = rows.findIndex((row) => row.includes("Review the diff."));

    // Title, two wrapped model rows, the level row and the message header come first.
    assert.equal(firstTranscriptRow, 5);

    for (let row = 0; row < rows.length; row++) {
        assert.equal(press(row), undefined, `row ${row}`);
    }
});

test("a run of another branch is labelled after its report", (t) => {
    const { right } = panel(t, named("security-reviewer"), { otherBranch: true });

    assert.equal(right(140)[0], "security-reviewer · aaaa0001 · idle · done · other branch");
});

test("a turn without a report shows done when idle and only its state when it failed or was cut short", (t) => {
    const cases: Array<[label: string, listed: string, spec: RunFileSpec]> = [
        ["idle · done", "done", { ...named("reviewer"), turns: [turn()] }],
        ["idle", "idle", { ...named("reviewer"), turns: [turn({ cutShort: true })] }],
        [
            "failed",
            "failed",
            { ...named("reviewer"), turns: [turn({ state: "failed", error: "boom" })] },
        ],
    ];

    for (const [label, listed, spec] of cases) {
        const { inspector, right } = panel(t, spec);
        const screen = inspector.render(140).join("\n");

        assert.equal(right(140)[0], `reviewer · aaaa0001 · ${label}`);
        // Only padding separates title and status, so "idle done" cannot pass for either.
        assert.match(screen, new RegExp(`● reviewer +${listed} │`));
        assert.doesNotMatch(screen, /unreported/i);
    }
});

test("a restored run with messages after its last idle turn shows interrupted, never done", (t) => {
    const { inspector, right, run } = panel(
        t,
        { ...named("reviewer"), turns: [turn()] },
        {
            // A message after the last turn record: the parent stopped before the turn was recorded.
            damage: (file) => {
                openRunFile(file).appendMessage(
                    userMessage("Continue.") as Parameters<SessionManager["appendMessage"]>[0],
                );
            },
        },
    );
    const screen = inspector.render(140).join("\n");

    // Guard the fixture: the only recorded turn ended idle, so the cut-off one must replace it.
    assert.equal(run.state, "interrupted");
    assert.equal(run.turns, 1);
    assert.equal(run.lastTurn?.stoppedBy, "shutdown");
    assert.equal(right(140)[0], "reviewer · aaaa0001 · interrupted");
    assert.match(screen, /○ reviewer +interrupted │/);
    assert.doesNotMatch(screen, /done/);
});

/** A transcript longer than the body, scrolled up by one row so one newer row is hidden. */
function scrolledUp(t: TestContext, name: string) {
    const messages: AgentMessage[] = Array.from({ length: 40 }, (_, index) =>
        assistantMessage(`Step ${index}.`),
    );
    const fx = panel(t, { ...named(name), messages });

    fx.right(140);
    fx.inspector.handleInput("K");

    return fx;
}

test("scrolling up shows how many newer rows are hidden, after every other label", (t) => {
    const { right } = scrolledUp(t, "security-reviewer");

    assert.equal(right(140)[0], "security-reviewer · aaaa0001 · idle · done · ↓ 1 newer · End");
});

test("a narrow title keeps the newer-rows label after the id and the report are gone", (t) => {
    const name = "d".repeat(20);
    const { right } = scrolledUp(t, name);

    assert.equal(right(72)[0], `${name} · idle · ↓ 1 newer · End`);
});

// The auto mark on the model row

function autoRun(
    autoModel: unknown,
    model = "anthropic/claude-opus-5-5",
    thinking = "high",
): RunFileSpec {
    return {
        snapshot: { name: "security-reviewer", model, thinking, autoModel } as never,
        messages: [userMessage("Review the diff."), assistantMessage("Looking now.")],
        turns: [turn({ report: done })],
    };
}

const tierRating = (overrides: Record<string, unknown> = {}) => ({
    by: "rating",
    classifier: "c/j",
    tier: {
        rated: "complex",
        used: "complex",
        confidence: 0.8,
        probabilities: { light: 0.04, standard: 0.12, complex: 0.71, deep: 0.13 },
        ...overrides,
    },
    modelFrom: "complex",
    thinking: { rated: "high", used: "high", confidence: 0.9, probabilities: {} },
});

test("the model row of an auto run ends with the tier used and its share", (t) => {
    const { right } = panel(t, autoRun(tierRating()));

    assert.equal(right(140)[1], "Model anthropic/claude-opus-5-5 · high · auto complex 71%");
});

test("an unsure rating moved up shows the tier used without a share", (t) => {
    const { right } = panel(
        t,
        autoRun(tierRating({ rated: "standard", used: "complex", confidence: 0.4 })),
    );

    assert.equal(right(140)[1], "Model anthropic/claude-opus-5-5 · high · auto complex");
});

test("a rating without shares shows the tier used alone", (t) => {
    const { right } = panel(t, autoRun(tierRating({ probabilities: {} })));

    assert.equal(right(140)[1], "Model anthropic/claude-opus-5-5 · high · auto complex");
});

test("an auto run without a rating shows a plain auto mark", (t) => {
    for (const autoModel of [{ by: "no-classifier" }, { by: "nothing-to-rate" }]) {
        const { right } = panel(t, autoRun(autoModel));

        assert.equal(right(140)[1], "Model anthropic/claude-opus-5-5 · high · auto");
    }
});

test("a run without an auto choice has no auto mark", (t) => {
    const { right } = panel(t, autoRun(undefined));

    assert.equal(right(140)[1], "Model anthropic/claude-opus-5-5 · high");
});

test("the auto mark stays with the thinking: after the model, then on its own row, also under a long model", (t) => {
    const narrow = panel(t, autoRun(tierRating()));
    const model = "provider-with-a-long-name/model-with-an-extremely-long-identifier-v2-20260101";
    const long = panel(t, autoRun(tierRating(), model));
    const rows = long.right(72);
    const wrapped = wrapTextWithAnsi(model, long.rightWidth(72) - 2);

    assert.equal(narrow.right(80)[1], "anthropic/claude-opus-5-5 · high · auto complex 71%");
    assert.deepEqual(narrow.right(70).slice(1, 3), [
        "anthropic/claude-opus-5-5",
        "high · auto complex 71%",
    ]);
    assert.deepEqual(rows.slice(1, 1 + wrapped.length), wrapped);
    assert.equal(rows[1 + wrapped.length], "high · auto complex 71%");
});

const failedClassifier = {
    by: "classifier-failed",
    classifier: "c/j",
    error: "The auto classifier c/j is unavailable.",
};

test("the model row of a run whose classifier failed ends with auto failed", (t) => {
    const wide = panel(t, autoRun(failedClassifier));
    const narrow = panel(t, autoRun(failedClassifier));

    assert.equal(wide.right(140)[1], "Model anthropic/claude-opus-5-5 · high · auto failed");
    assert.equal(narrow.right(76)[1], "anthropic/claude-opus-5-5 · high · auto failed");
    assert.deepEqual(narrow.right(70).slice(1, 3), [
        "anthropic/claude-opus-5-5",
        "high · auto failed",
    ]);
});

test("the auto failed mark uses the warning color", (t) => {
    const agentDir = tempAgentDir(t);
    const session = parentSession(t, agentDir);

    session.spawn("aaaa0001", autoRun(failedClassifier));

    const { ctx } = fakeCtx({
        sessionManager: session.sessionManager,
        theme: fakeTheme({ tag: true }),
    });
    const inspector = new SubagentInspector(
        { ctx, manager: session.manager(), onSeen: () => undefined },
        () => undefined,
        () => undefined,
        () => ROWS,
    );

    t.after(() => inspector.dispose());

    assert.match(inspector.render(140).join("\n"), /<warning:auto failed>/);
});

const riskyRating = (risk: Record<string, unknown>) => ({ ...tierRating(), risk });
const HIGH = { probability: 0.72, threshold: 0.4, high: true, floor: "deep" };

test("a task rated high risk adds a high risk part to the model row", (t) => {
    const { right } = panel(t, autoRun(riskyRating(HIGH)));

    assert.equal(
        right(140)[1],
        "Model anthropic/claude-opus-5-5 · high · auto complex 71% · high risk",
    );
});

test("a task that is not high risk, or has no risk rating, has no high risk part", (t) => {
    const calm = panel(t, autoRun(riskyRating({ probability: 0.1, threshold: 0.4, high: false })));
    const older = panel(t, autoRun(tierRating()));

    assert.equal(calm.right(140)[1], "Model anthropic/claude-opus-5-5 · high · auto complex 71%");
    assert.equal(older.right(140)[1], "Model anthropic/claude-opus-5-5 · high · auto complex 71%");
});

test("the high risk part uses the warning color", (t) => {
    const agentDir = tempAgentDir(t);
    const session = parentSession(t, agentDir);

    session.spawn("aaaa0001", autoRun(riskyRating(HIGH)));

    const { ctx } = fakeCtx({
        sessionManager: session.sessionManager,
        theme: fakeTheme({ tag: true }),
    });
    const inspector = new SubagentInspector(
        { ctx, manager: session.manager(), onSeen: () => undefined },
        () => undefined,
        () => undefined,
        () => ROWS,
    );

    t.after(() => inspector.dispose());

    assert.match(inspector.render(140).join("\n"), /<warning:high risk>/);
});

test("the settings stay on the model row while they fit, then go below it as whole parts", (t) => {
    const model = "anthropic/claude-opus-5-5";
    const { right } = panel(t, autoRun(riskyRating(HIGH)));

    // The label is dropped first, then the settings move below the model together.
    assert.equal(right(100)[1], `${model} · high · auto complex 71% · high risk`);
    assert.deepEqual(right(90).slice(1, 3), [model, "high · auto complex 71% · high risk"]);
    assert.deepEqual(right(70).slice(1, 3), [model, "high · auto complex 71% · high risk"]);
});

test("in a pane too narrow for all settings on one row the parts that do not fit go on the next row", (t) => {
    const model = "anthropic/claude-opus-5-5";
    const { right, rightWidth } = panel(t, autoRun(riskyRating(HIGH)));

    for (const width of [60, 52]) {
        const rows = right(width).slice(1, 4);

        assert.deepEqual(rows, [model, "high · auto complex 71%", "high risk"], `${width}`);
        assert.ok(rows.every((row) => visibleWidth(row) <= rightWidth(width) - 2));
    }
});

// The heading and the Agent row of a custom agent's run

const user = { name: "test-writer", scope: "user" } as const;
const project = { name: "test-writer", scope: "project" } as const;
const titled = (): RunFileSpec => ({
    ...named("test-writer"),
    snapshot: {
        name: "test-writer",
        title: "Security review",
        model: "anthropic/claude-opus-5-5",
        thinking: "high",
    },
});
/** Long enough that the narrowest pane cannot hold `Agent <name> · project` on one row. */
const LONG_AGENT = { name: "a".repeat(40), scope: "project" } as const;

/** The widths at which the right pane's content is `content` columns wide. */
function widthWithContent(content: number): number {
    for (let width = 72; width <= 200; width++) {
        if (paneGeometry(width, ROWS).rightWidth - 2 === content) {
            return width;
        }
    }

    throw new Error(`No overlay width gives a right pane content of ${content} columns.`);
}

test("the heading of a custom agent's run is the heading of an inline run, with no agent name, diamond or scope", (t) => {
    const inline = panel(t, titled());
    const expected = "Security review · aaaa0001 · idle · done";

    for (const agent of [user, project]) {
        const { right } = panel(t, titled(), { agent });
        const actual = right(140)[0]!;

        assert.equal(inline.right(140)[0], expected);
        assert.equal(actual, expected);
        assert.doesNotMatch(actual, /◆|\(project\)|test-writer/);
    }
});

test("an untitled custom agent's run is headed by its name like an inline run", (t) => {
    const { right } = panel(t, named("test-writer"), { agent: project });

    assert.equal(right(140)[0], "test-writer · aaaa0001 · idle · done");
});

test("a custom agent's run of another branch has the inline heading with the other branch label", (t) => {
    const { right } = panel(t, titled(), { agent: project, otherBranch: true });

    assert.equal(right(140)[0], "Security review · aaaa0001 · idle · done · other branch");
});

test("a user agent's run has an Agent row right below the heading and above the Model row", (t) => {
    const { right } = panel(t, titled(), { agent: user });
    const rows = right(140);

    assert.equal(rows[1], "Agent test-writer");
    assert.equal(rows[2], "Model anthropic/claude-opus-5-5 · high");
});

test("a project agent's run adds the project scope after the name", (t) => {
    const { right } = panel(t, titled(), { agent: project });
    const rows = right(140);

    assert.equal(rows[1], "Agent test-writer · project");
    assert.equal(rows[2], "Model anthropic/claude-opus-5-5 · high");
});

test("an untitled agent run still has the Agent row", (t) => {
    const { right } = panel(t, named("test-writer"), { agent: project });
    const rows = right(140);

    assert.equal(rows[0], "test-writer · aaaa0001 · idle · done");
    assert.equal(rows[1], "Agent test-writer · project");
});

test("a run that is not from a custom agent has no Agent row", (t) => {
    const { right } = panel(t, titled());
    const rows = right(140);

    assert.doesNotMatch(rows.join("\n"), /Agent|test-writer/);
    assert.equal(rows[1], "Model anthropic/claude-opus-5-5 · high");
});

test("the Agent row colors the label muted, the name text, the separator dim and the scope muted", (t) => {
    const projectRun = panel(t, titled(), { agent: project, tag: true });
    const userRun = panel(t, titled(), { agent: user, tag: true });

    // Tagged borders break the pane split, so the whole rendered screen is searched.
    assert.match(
        projectRun.inspector.render(140).join("\n"),
        /<muted:Agent> <text:test-writer><dim: · ><muted:project> /,
    );
    assert.match(
        userRun.inspector.render(140).join("\n"),
        /<muted:Agent> <text:test-writer> +<border:/,
    );
});

test("header running count uses warning while details, auto tier, newer indicator, and chat prompt use neutral text/muted tokens", (t) => {
    const { inspector, run } = panel(t, autoRun(tierRating()), { tag: true });
    run.state = "running";
    inspector.handleInput("d");

    const screen = inspector.render(140).join("\n");
    assert.match(
        screen,
        /<text:Subagents> {2}<muted:1 on this branch><dim: · ><warning:1 running>/,
    );
    assert.match(screen, /<muted:details>/);
    assert.match(screen, /<muted:auto complex 71%>/);

    // Scroll up while in details view to trigger the newer indicator, then open chat prompt.
    inspector.handleInput("\x1b[1;2A");
    const scrolledScreen = inspector.render(140).join("\n");
    assert.match(scrolledScreen, /<text:↓ \d+ newer · End>/);

    inspector.handleInput("\r");
    const chatScreen = inspector.render(140).join("\n");
    assert.match(chatScreen, /<text:To security-reviewer: >/);
});

test("a narrow pane drops the Agent label, then puts the scope on its own row, and never cuts", (t) => {
    const name = LONG_AGENT.name;
    const { right, rightWidth } = panel(t, titled(), { agent: LONG_AGENT });
    // Content widths: 56 holds the full row, 50 only the row without the label, 45 neither.
    const cases: Array<[content: number, expected: string[]]> = [
        [56, [`Agent ${name} · project`]],
        [50, [`${name} · project`]],
        [45, [name, "project"]],
    ];

    for (const [content, expected] of cases) {
        const width = widthWithContent(content);
        const rows = right(width);

        assert.equal(rightWidth(width) - 2, content);
        assert.deepEqual(rows.slice(1, 1 + expected.length), expected, `${content}`);
        assert.match(rows[1 + expected.length]!, /^Model|^anthropic/, `${content}`);
        assert.doesNotMatch(rows.join("\n"), /…/, `${content}`);
    }
});

test("a name wider than the pane wraps whole and a user agent has no scope row", (t) => {
    const name = "b".repeat(50);
    const projectRun = panel(t, titled(), { agent: { name, scope: "project" } });
    const userRun = panel(t, titled(), { agent: { name, scope: "user" } });
    const width = widthWithContent(45);
    const wrapped = wrapTextWithAnsi(name, 45);

    assert.ok(wrapped.length >= 2);
    assert.deepEqual(projectRun.right(width).slice(1, 2 + wrapped.length), [...wrapped, "project"]);
    assert.deepEqual(userRun.right(width).slice(1, 1 + wrapped.length), wrapped);
    assert.doesNotMatch(userRun.right(width).join("\n"), /project|…/);
});

test("the Agent row takes a transcript row so the frame keeps its height", (t) => {
    const inline = panel(t, named("test-writer"));
    const agent = panel(t, named("test-writer"), { agent: project });
    const first = (rows: string[]) => rows.findIndex((row) => row.includes("Review the diff."));

    assert.equal(agent.inspector.render(140).length, inline.inspector.render(140).length);
    assert.equal(first(agent.right(140)) - first(inline.right(140)), 1);
    assert.equal(agent.right(140).length, inline.right(140).length);
});

test("a scope row of a narrow pane takes a second transcript row", (t) => {
    const inline = panel(t, named("test-writer"));
    const agent = panel(t, named("test-writer"), { agent: LONG_AGENT });
    const width = widthWithContent(45);
    const first = (rows: string[]) => rows.findIndex((row) => row.includes("Review the diff."));

    assert.equal(first(agent.right(width)) - first(inline.right(width)), 2);
    assert.equal(agent.inspector.render(width).length, inline.inspector.render(width).length);
});
