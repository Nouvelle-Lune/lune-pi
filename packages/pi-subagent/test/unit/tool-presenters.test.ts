import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
    lookupToolPresenter,
    type LuneToolExpandedPresentation,
    type LuneToolHeadingPresentation,
    type LuneToolPresenterContext,
} from "../../src/render/lune-theme.ts";
import { acquireSubagentToolPresenters } from "../../src/render/tool-presenters.ts";
import { SUBAGENT_TOOL_NAMES } from "../../src/tools/subagent-tools.ts";
import type {
    SubagentArchiveDetails,
    SubagentSendDetails,
    SubagentStartDetails,
    SubagentStatusListDetails,
    SubagentStatusOneDetails,
    SubagentStopDetails,
} from "../../src/tools/tool-details.ts";

/** Retains the package presenters for one test and releases them afterwards. */
function present(t: TestContext): void {
    t.after(acquireSubagentToolPresenters());
}

function registeredEverywhere(): void {
    for (const name of SUBAGENT_TOOL_NAMES) {
        assert.equal(lookupToolPresenter(name)?.version, 1, name);
    }
}

function context(
    toolName: string,
    overrides: Partial<LuneToolPresenterContext> = {},
): LuneToolPresenterContext {
    return { toolName, args: {}, isPartial: false, isError: false, ...overrides };
}

function heading(
    toolName: string,
    overrides: Partial<LuneToolPresenterContext> = {},
): LuneToolHeadingPresentation | undefined {
    const presenter = lookupToolPresenter(toolName);

    assert.ok(presenter, `${toolName} has no presenter`);

    return presenter.presentHeading?.(context(toolName, overrides));
}

function expanded(
    toolName: string,
    overrides: Partial<LuneToolPresenterContext> = {},
): LuneToolExpandedPresentation | undefined {
    const presenter = lookupToolPresenter(toolName);

    assert.ok(presenter, `${toolName} has no presenter`);

    return presenter.presentExpanded?.(context(toolName, overrides));
}

function result(details: unknown, text = ""): Partial<LuneToolPresenterContext> {
    return { result: { content: [{ type: "text", text }], details } };
}

function fieldItems(toolName: string, details: unknown): unknown {
    return expanded(toolName, result(details))?.blocks.find((block) => block.kind === "fields");
}

const startDetails: SubagentStartDetails = {
    kind: "subagent_start",
    runId: "aaaa0001",
    title: "Security review",
    agent: "reviewer",
    isolation: "worktree",
    model: "anthropic/claude-opus-5-5",
    thinking: "high",
    task: "Review src/a.ts.",
};

const sendDetails: SubagentSendDetails = {
    kind: "subagent_send",
    runId: "aaaa0001",
    title: "Security review",
    outcome: "steered",
    message: "Check b.ts too.",
};

const statusRuns: SubagentStatusListDetails = {
    kind: "subagent_status_list",
    runs: [
        {
            runId: "aaaa0001",
            title: "Security review",
            agent: "reviewer",
            state: "running",
            isolation: "shared",
            model: "anthropic/claude-opus-5-5",
        },
        {
            runId: "aaaa0002",
            title: "Fix tests",
            state: "idle",
            reportStatus: "needs_input",
            isolation: "shared",
            model: "anthropic/claude-opus-5-5",
        },
    ],
    otherBranches: 0,
    archivedCount: 0,
};

const statusOne: SubagentStatusOneDetails = {
    kind: "subagent_status_one",
    runId: "aaaa0002",
    title: "Fix tests",
    agent: "reviewer",
    state: "idle",
    reportStatus: "needs_input",
    isolation: "shared",
    model: "anthropic/claude-opus-5-5",
    archived: false,
    reportSummary: "Stuck.",
    reportText: "Run aaaa0002: idle\nReport: needs_input",
};

test("acquiring registers the five presenters and releasing removes them", () => {
    const release = acquireSubagentToolPresenters();

    registeredEverywhere();

    release();

    for (const name of SUBAGENT_TOOL_NAMES) {
        assert.equal(lookupToolPresenter(name), undefined, name);
    }
});

test("overlapping acquisitions keep the presenters until the last release", () => {
    const first = acquireSubagentToolPresenters();
    const second = acquireSubagentToolPresenters();

    // Releasing the second load twice must not release the first load's share.
    second();
    second();

    registeredEverywhere();

    first();

    for (const name of SUBAGENT_TOOL_NAMES) {
        assert.equal(lookupToolPresenter(name), undefined, name);
    }

    // A load after every release registers a fresh set.
    const third = acquireSubagentToolPresenters();

    registeredEverywhere();

    third();

    for (const name of SUBAGENT_TOOL_NAMES) {
        assert.equal(lookupToolPresenter(name), undefined, name);
    }
});

test("subagent_start heads with the role, the title and the run on its isolation", (t) => {
    present(t);

    assert.deepEqual(
        heading("subagent_start", {
            args: { task: "Review src/a.ts.", title: "Security review" },
            ...result(startDetails),
        }),
        {
            stage: "agent",
            summary: "reviewer · Security review",
            detail: "#aaaa0001 · worktree",
            detailTone: "muted",
            subjects: [{ id: "aaaa0001", label: "Security review" }],
        },
    );

    // While the model streams its arguments there is no result yet, only the task preview.
    assert.deepEqual(
        heading("subagent_start", { args: { task: "Review\n  src/a.ts." }, isPartial: true }),
        {
            stage: "agent",
            summary: "inline · Review src/a.ts.",
            detailTone: "muted",
            subjects: [],
        },
    );
});

test("subagent_start expands into start values and its task, with the task as full output", (t) => {
    present(t);

    const full = expanded("subagent_start", result(startDetails));

    assert.deepEqual(full, {
        blocks: [
            {
                kind: "meta",
                items: [
                    { label: "role", value: "reviewer" },
                    { label: "id", value: "aaaa0001" },
                    { label: "isolation", value: "worktree" },
                    { label: "model", value: "anthropic/claude-opus-5-5" },
                    { label: "thinking", value: "high" },
                ],
            },
            { kind: "section", title: "task" },
            { kind: "text", text: "Review src/a.ts.", tone: "text" },
        ],
        fullOutput: { title: "Task", text: "Review src/a.ts." },
    });
});

test("a task written as markdown is presented as markdown", (t) => {
    present(t);

    const task = "# Review\n\n- read src/a.ts\n- report findings";
    const taskBlock = expanded("subagent_start", result({ ...startDetails, task }))!.blocks[2];

    assert.deepEqual(taskBlock, { kind: "markdown", text: task });
});

test("subagent_send heads with the run, its title and the message, and marks a steer", (t) => {
    present(t);

    assert.deepEqual(heading("subagent_send", result(sendDetails)), {
        stage: "agent",
        summary: '#aaaa0001 "Security review" · Check b.ts too.',
        detail: "steered",
        detailTone: "accent",
        subjects: [{ id: "aaaa0001", label: "Security review" }],
    });
    assert.deepEqual(heading("subagent_send", result({ ...sendDetails, outcome: "deferred" })), {
        stage: "agent",
        summary: '#aaaa0001 "Security review" · Check b.ts too.',
        detail: "deferred",
        detailTone: "muted",
        subjects: [{ id: "aaaa0001", label: "Security review" }],
    });
});

test("subagent_send expands into its delivery and message", (t) => {
    present(t);

    assert.deepEqual(expanded("subagent_send", result(sendDetails)), {
        blocks: [
            {
                kind: "meta",
                items: [
                    { label: "id", value: "aaaa0001" },
                    { label: "title", value: "Security review" },
                    { label: "delivery", value: "steered" },
                ],
            },
            { kind: "section", title: "message" },
            { kind: "markdown", text: "Check b.ts too." },
        ],
    });
});

test("subagent_status heads a list with the counts and waits when a run needs input", (t) => {
    present(t);

    assert.deepEqual(heading("subagent_status", result(statusRuns)), {
        stage: "read",
        summary: "all runs",
        detail: "1 running · 1 needs input",
        detailTone: "warning",
        status: "waiting",
    });

    const idle: SubagentStatusListDetails = {
        ...statusRuns,
        runs: [
            { runId: "aaaa0003", title: "One", state: "idle" },
            { runId: "aaaa0004", title: "Two", state: "idle", reportStatus: "done" },
        ],
    };

    assert.deepEqual(heading("subagent_status", result(idle)), {
        stage: "read",
        summary: "all runs",
        detail: "2 idle",
        detailTone: "muted",
    });

    const empty: SubagentStatusListDetails = { ...statusRuns, runs: [] };

    assert.deepEqual(heading("subagent_status", result(empty)), {
        stage: "read",
        summary: "all runs",
        detail: "no runs",
        detailTone: "muted",
    });
});

test("subagent_status heads one run with its state, or that it needs input", (t) => {
    present(t);

    assert.deepEqual(heading("subagent_status", result(statusOne)), {
        stage: "read",
        summary: "#aaaa0002 · Fix tests",
        detail: "needs input",
        detailTone: "warning",
        status: "waiting",
        subjects: [
            { id: "aaaa0002", label: "Fix tests", status: "waiting", detail: "needs input" },
        ],
    });

    const failed: SubagentStatusOneDetails = {
        ...statusOne,
        reportStatus: "blocked",
        state: "failed",
    };

    assert.deepEqual(heading("subagent_status", result(failed)), {
        stage: "read",
        summary: "#aaaa0002 · Fix tests",
        detail: "failed",
        detailTone: "error",
        subjects: [{ id: "aaaa0002", label: "Fix tests", status: "failed", detail: "failed" }],
    });
});

test("subagent_status reports a run's state on its subject, and an unknown state as none", (t) => {
    present(t);

    const actual = ["running", "idle", "interrupted", "paused"].map((state) => {
        const details = { ...statusOne, reportStatus: "done", state };

        return heading("subagent_status", result(details))!.subjects![0]!.status;
    });
    const expected = ["running", "done", "cancelled", undefined];

    assert.deepEqual(actual, expected);
});

test("subagent_status of one run expands into its facts and the whole report", (t) => {
    present(t);

    assert.deepEqual(expanded("subagent_status", result(statusOne)), {
        blocks: [
            {
                kind: "meta",
                items: [
                    { label: "id", value: "aaaa0002" },
                    { label: "role", value: "reviewer" },
                    { label: "state", value: "idle" },
                    { label: "report", value: "needs_input" },
                    { label: "isolation", value: "shared" },
                    { label: "model", value: "anthropic/claude-opus-5-5" },
                ],
            },
            { kind: "section", title: "report" },
            { kind: "markdown", text: statusOne.reportText },
        ],
        fullOutput: { title: "#aaaa0002 report", text: statusOne.reportText },
    });
});

test("subagent_status lists every run as a field and counts the branches", (t) => {
    present(t);

    assert.deepEqual(
        expanded("subagent_status", result({ ...statusRuns, otherBranches: 2, archivedCount: 1 })),
        {
            blocks: [
                {
                    kind: "meta",
                    items: [
                        { label: "runs", value: "2" },
                        { label: "archived", value: "1" },
                        { label: "other branches", value: "2" },
                    ],
                },
                {
                    kind: "fields",
                    items: [
                        {
                            label: "#aaaa0001 Security review",
                            value: "running",
                            tone: "accent",
                        },
                        {
                            label: "#aaaa0002 Fix tests",
                            value: "idle · needs_input",
                            tone: "warning",
                        },
                    ],
                },
            ],
        },
    );
});

const stopDetails: SubagentStopDetails = {
    kind: "subagent_stop",
    runId: "aaaa0001",
    title: "Security review",
    stopped: true,
    state: "interrupted",
};

test("subagent_stop heads with the run and how it ended, and expands into its facts", (t) => {
    present(t);

    assert.deepEqual(heading("subagent_stop", result(stopDetails)), {
        stage: "agent",
        summary: "#aaaa0001 · Security review",
        detail: "interrupted",
        detailTone: "warning",
        subjects: [
            {
                id: "aaaa0001",
                label: "Security review",
                status: "cancelled",
                detail: "interrupted",
            },
        ],
    });

    const settled: SubagentStopDetails = { ...stopDetails, stopped: false, state: "idle" };

    assert.deepEqual(heading("subagent_stop", result(settled)), {
        stage: "agent",
        summary: "#aaaa0001 · Security review",
        detail: "not running (idle)",
        detailTone: "muted",
        // A run that was not running is not reported as cancelled.
        subjects: [{ id: "aaaa0001", label: "Security review" }],
    });
    assert.deepEqual(expanded("subagent_stop", result(settled)), {
        blocks: [
            {
                kind: "meta",
                items: [
                    { label: "id", value: "aaaa0001" },
                    { label: "title", value: "Security review" },
                    { label: "state", value: "idle" },
                ],
            },
        ],
    });
});

const archiveDetails: SubagentArchiveDetails = {
    kind: "subagent_archive",
    archived: [
        { runId: "aaaa0001", title: "One" },
        { runId: "aaaa0002", title: "Two" },
        { runId: "aaaa0003", title: "Three" },
        { runId: "aaaa0004", title: "Four" },
    ],
    requested: ["aaaa0001", "aaaa0002", "aaaa0003", "aaaa0004", "nope0000"],
    refused: 1,
};

test("subagent_archive heads with the archived runs and counts the refusals", (t) => {
    present(t);

    assert.deepEqual(heading("subagent_archive", result(archiveDetails)), {
        stage: "agent",
        summary: "aaaa0001, aaaa0002, aaaa0003 +1",
        detail: "4 archived · 1 refused",
        detailTone: "warning",
        subjects: ["One", "Two", "Three", "Four"].map((label, index) => ({
            id: `aaaa000${index + 1}`,
            label,
            detail: "archived",
        })),
    });

    const clean: SubagentArchiveDetails = {
        ...archiveDetails,
        archived: archiveDetails.archived.slice(0, 2),
        requested: ["aaaa0001", "aaaa0002"],
        refused: 0,
    };

    assert.deepEqual(heading("subagent_archive", result(clean)), {
        stage: "agent",
        summary: "aaaa0001, aaaa0002",
        detail: "2 archived",
        detailTone: "muted",
        subjects: [
            { id: "aaaa0001", label: "One", detail: "archived" },
            { id: "aaaa0002", label: "Two", detail: "archived" },
        ],
    });
});

test("subagent_archive expands into each run and the refusals the result text names", (t) => {
    present(t);

    const text = 'Archived aaaa0001 "One".\nNot archived: aaaa0005 is running.';
    const full = expanded("subagent_archive", result(archiveDetails, text));

    assert.deepEqual(full, {
        blocks: [
            {
                kind: "fields",
                items: [
                    { label: "#aaaa0001", value: "One" },
                    { label: "#aaaa0002", value: "Two" },
                    { label: "#aaaa0003", value: "Three" },
                    { label: "#aaaa0004", value: "Four" },
                ],
            },
            { kind: "text", text, tone: "warning" },
        ],
    });
});

test("a model-controlled title reaches no single-line slot as a terminal sequence", (t) => {
    present(t);

    // An OSC 52 clipboard write, a screen clear and line breaks all arrive from the model.
    const title = "audit\n\x1b]52;c;YWJj\x07\x1b[2Jtail";
    const clean = "audit tail";

    const oneHeading = heading("subagent_status", result({ ...statusOne, title }))!;

    assert.equal(oneHeading.summary, `#aaaa0002 · ${clean}`);

    const sendHeading = heading("subagent_send", result({ ...sendDetails, title }))!;

    assert.equal(sendHeading.summary, `#aaaa0001 "${clean}" · Check b.ts too.`);

    const sendMeta = expanded("subagent_send", result({ ...sendDetails, title }))!.blocks[0];

    assert.deepEqual(sendMeta, {
        kind: "meta",
        items: [
            { label: "id", value: "aaaa0001" },
            { label: "title", value: clean },
            { label: "delivery", value: "steered" },
        ],
    });

    const runList = {
        ...statusRuns,
        runs: [{ runId: "aaaa0003", title, state: "idle" }],
    };

    assert.deepEqual(fieldItems("subagent_status", runList), {
        kind: "fields",
        items: [{ label: `#aaaa0003 ${clean}`, value: "idle" }],
    });

    const stopHeading = heading(
        "subagent_stop",
        result({ ...stopDetails, stopped: false, state: "idle\n\x1b[2J" }),
    )!;

    assert.equal(stopHeading.detail, "not running (idle)");
});

test("malformed persisted details never throw and read as absent", (t) => {
    present(t);

    const malformed: Array<[string, unknown]> = [
        [
            "subagent_start",
            {
                kind: "subagent_start",
                runId: null,
                title: 42,
                agent: [],
                isolation: {},
                model: 7,
                thinking: false,
                task: [],
            },
        ],
        ["subagent_send", { kind: "subagent_send", runId: {}, title: [], outcome: 3, message: 4 }],
        [
            "subagent_status",
            { kind: "subagent_status_list", runs: "bad", otherBranches: "x", archivedCount: {} },
        ],
        [
            "subagent_status",
            {
                kind: "subagent_status_one",
                runId: 7,
                title: {},
                state: [],
                reportStatus: 5,
                reportText: 9,
            },
        ],
        [
            "subagent_stop",
            { kind: "subagent_stop", runId: 1, title: [], stopped: "yes", state: {} },
        ],
        [
            "subagent_archive",
            { kind: "subagent_archive", archived: [null], requested: 123, refused: "many" },
        ],
        ["subagent_archive", "not an object"],
        ["subagent_archive", []],
        ["subagent_status", null],
    ];

    for (const [name, details] of malformed) {
        assert.doesNotThrow(() => heading(name, result(details)), `${name} heading`);
        assert.doesNotThrow(() => expanded(name, result(details)), `${name} expanded`);
    }

    // A run list whose entries are not objects reads as an empty list, not a crash.
    assert.deepEqual(
        heading(
            "subagent_status",
            result({ kind: "subagent_status_list", runs: "bad", archivedCount: {} }),
        ),
        { stage: "read", summary: "all runs", detail: "no runs", detailTone: "muted" },
    );

    // A malformed archive request names no run and reports no count.
    assert.deepEqual(
        heading(
            "subagent_archive",
            result({ kind: "subagent_archive", archived: [null], requested: 123, refused: "many" }),
        ),
        {
            stage: "agent",
            summary: "",
            detail: "0 archived",
            detailTone: "muted",
            subjects: [],
        },
    );
    assert.equal(
        expanded(
            "subagent_archive",
            result({ kind: "subagent_archive", archived: [null], requested: 123, refused: 0 }),
        ),
        undefined,
    );
});

test("a result without a usable content list still expands a refusing archive", (t) => {
    present(t);

    const details = {
        kind: "subagent_archive",
        archived: [{ runId: "aaaa0001", title: "One" }],
        requested: ["aaaa0001", "aaaa0002"],
        refused: 1,
    };
    const context: Partial<LuneToolPresenterContext> = {
        result: { content: "not a list" as never, details },
    };

    assert.doesNotThrow(() => expanded("subagent_archive", context));
    assert.deepEqual(expanded("subagent_archive", context), {
        blocks: [
            {
                kind: "fields",
                items: [{ label: "#aaaa0001", value: "One" }],
            },
        ],
    });
});

test("a presenter without a result still answers for the call that is on screen", (t) => {
    present(t);

    assert.deepEqual(heading("subagent_status", { args: {} }), {
        stage: "read",
        summary: "all runs",
    });
    assert.deepEqual(heading("subagent_status", { args: { runId: "aaaa0001" } }), {
        stage: "read",
        summary: "#aaaa0001",
    });
    assert.deepEqual(heading("subagent_send", { args: { runId: "aaaa0001" } }), {
        stage: "agent",
        summary: "#aaaa0001",
        subjects: [{ id: "aaaa0001" }],
    });
    assert.equal(expanded("subagent_status", {}), undefined);
    assert.equal(expanded("subagent_stop", {}), undefined);
    assert.equal(expanded("subagent_archive", {}), undefined);
});
