/**
 * Review notice inside the Lune Core Theme.
 *
 * The progress row becomes the composer deck's raised banner and the saved result becomes the
 * theme's record card. These tests cover what is handed to the theme and the standalone rows without
 * it.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import type { ComposerFrameHost, LuneThemeRenderer } from "@lune_99/pi-lune-extensions-core/theme";
import {
    compactionProgress,
    publishComposerFrame,
    publishThemeRenderer,
} from "@lune_99/pi-lune-extensions-core/theme/host";

import type { CompactionRunUpdate, CompactionStage } from "../../src/compaction-controller.ts";
import type { ResultChunk } from "../../src/tool-review/candidates.ts";
import type { ToolReviewReport } from "../../src/tool-review/review.ts";
import type { SoftCompactionRecord } from "../../src/soft-compaction.ts";
import { SOFT_COMPACTION_ENTRY_TYPE } from "../../src/soft-compaction.ts";
import {
    REVIEW_ENTRY_TYPE,
    createReviewNotice,
    reviewEntryLines,
    reviewProgressLine,
    reviewProgressView,
    softCompactionEntryLines,
    type ToolReviewRecord,
} from "../../src/ui/review-notice.ts";
import { plainTheme, recordWidgets } from "../harness/widget-ui.ts";

/** Draw with a composer frame that takes banners, for the duration of `run`. */
function withFrame<T>(
    renderAboveBanner: NonNullable<ComposerFrameHost["renderAboveBanner"]>,
    run: () => T,
): T {
    const release = publishComposerFrame({ version: 1, active: true, renderAboveBanner });
    try {
        return run();
    } finally {
        release();
    }
}

/** Draw with a theme that renders records, for the duration of `run`. */
function withRecords<T>(
    renderRecord: NonNullable<LuneThemeRenderer["renderRecord"]>,
    run: () => T,
): T {
    const release = publishThemeRenderer({
        version: 1,
        renderActivity: () => ({ render: () => [], invalidate() {} }),
        renderRecord,
    });
    try {
        return run();
    } finally {
        release();
    }
}

interface Piece {
    readonly pi: ExtensionAPI;
    readonly renderers: Map<string, (...args: never[]) => unknown>;
}

function stubPi(): Piece {
    const renderers = new Map<string, (...args: never[]) => unknown>();
    const pi = {
        registerEntryRenderer: (type: string, renderer: (...args: never[]) => unknown) => {
            renderers.set(type, renderer);
        },
        appendEntry: () => undefined,
    } as unknown as ExtensionAPI;
    return { pi, renderers };
}

function context(widgets: { setWidget: (...args: never[]) => void }): ExtensionContext {
    return { hasUI: true, ui: { setWidget: widgets.setWidget } } as unknown as ExtensionContext;
}

function update(
    stage: CompactionStage,
    overrides: Partial<CompactionRunUpdate> = {},
): CompactionRunUpdate {
    return { runId: 1, stage, completedBatches: 0, totalBatches: 0, ...overrides };
}

/** One call whose second result chunk survives; the first is a dropped fragment. */
function report(): ToolReviewReport {
    const chunks: ResultChunk[] = [
        { id: "r1-c0", toolCallId: "r1", blockIndex: 0, start: 0, end: 10, text: "r1-c0" },
        { id: "r1-c1", toolCallId: "r1", blockIndex: 0, start: 10, end: 20, text: "r1-c1" },
    ];
    return {
        model: "provider/jev-latest",
        pricingKnown: true,
        protectedTools: [{ id: "w", reasons: ["tool-not-deletable"] }],
        candidateTools: 1,
        chunks,
        chunkDecisions: [
            { chunkId: "r1-c0", probability: 1, action: "drop" },
            { chunkId: "r1-c1", probability: 0, action: "keep" },
        ],
        removedCalls: [],
        oversizedRequests: 0,
        requests: 2,
        requestBudget: 1000,
        budgetFallbacks: [],
        usage: [],
        charsBefore: 120_000,
        charsAfterTruncation: 80_000,
        charsAfter: 30_000,
    };
}

/** The saved result behind the entry examples: 33 calls, 12 reviewed, 989k to 515k. */
function exampleRecord(): ToolReviewRecord {
    return {
        version: 1,
        model: "provider/jev-latest",
        candidateTools: 12,
        protectedTools: 21,
        protectedReasons: [
            { category: "nested", count: 16 },
            { category: "recent", count: 4 },
            { category: "error", count: 1 },
        ],
        removedCalls: 3,
        droppedFragments: 13,
        placeholders: 0,
        unreviewed: 0,
        charsBefore: 989_000,
        charsAfterTruncation: 546_000,
        charsAfter: 515_000,
    };
}

test("progress: the active composer deck draws the notice as its raised banner", () => {
    const theme = plainTheme();
    const widgets = recordWidgets(theme);
    createReviewNotice(stubPi().pi)(
        update("chunks", {
            candidateTools: 2,
            protectedTools: 1,
            completedBatches: 3,
            totalBatches: 4,
        }),
        context(widgets),
    );
    const component = widgets.component()!;
    const calls: { width: number; theme: Theme; options: unknown }[] = [];

    const lines = withFrame(
        (width: number, bannerTheme: Theme, options: unknown) => {
            calls.push({ width, theme: bannerTheme, options });
            return ["<banner TOOL REVIEW>"];
        },
        () => component.render(100),
    );

    assert.deepEqual(lines, ["<banner TOOL REVIEW>"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.width, 100);
    assert.equal(calls[0]!.theme, theme);
    assert.deepEqual(calls[0]!.options, {
        glyph: "◐",
        label: "TOOL REVIEW",
        body: "3 calls · 2 in review",
        right: "3/4 requests",
        stage: "thinking",
        maxLines: 1,
    });
});

test("progress: the applied result becomes the banner body", () => {
    const widgets = recordWidgets();
    createReviewNotice(stubPi().pi)(
        update("summarizing", { candidateTools: 1, protectedTools: 1, jev: report() }),
        context(widgets),
    );
    const calls: unknown[] = [];

    withFrame(
        (_width: number, _theme: Theme, options: unknown) => {
            calls.push(options);
            return ["<banner>"];
        },
        () => widgets.component()!.render(80),
    );

    assert.deepEqual(calls, [
        {
            glyph: "◐",
            label: "TOOL REVIEW",
            body: "summarizing · −1 fragment · 120k → 30k",
            stage: "thinking",
            maxLines: 1,
        },
    ]);
});

test("progress: keeps the standalone row without the theme", () => {
    const theme = plainTheme();
    const widgets = recordWidgets(theme);
    const run = update("chunks", { candidateTools: 2, protectedTools: 1 });
    createReviewNotice(stubPi().pi)(run, context(widgets));
    const view = reviewProgressView(run)!;

    const actual = widgets.component()!.render(100);

    assert.deepEqual(actual, [reviewProgressLine(view, 100, theme)]);
});

test("progress: a theme that fails to draw the banner leaves the standalone row on screen", async () => {
    const theme = plainTheme();
    const widgets = recordWidgets(theme);
    const notifications: string[] = [];
    const ctx = {
        hasUI: true,
        ui: {
            setWidget: widgets.setWidget,
            notify: (message: string) => notifications.push(message),
        },
    } as unknown as ExtensionContext;
    const run = update("chunks", { candidateTools: 2, protectedTools: 1 });
    createReviewNotice(stubPi().pi)(run, ctx);
    const component = widgets.component()!;
    const expected = [reviewProgressLine(reviewProgressView(run)!, 100, theme)];

    const actual = withFrame(
        () => {
            throw new Error("banner failed");
        },
        () => component.render(100),
    );
    // Removing the notice and telling the user would happen on a microtask.
    await Promise.resolve();

    assert.deepEqual(actual, expected);
    assert.equal(widgets.component(), component);
    assert.deepEqual(notifications, []);
});

/** Mount the saved-result entry the way Pi does when it draws the transcript. */
function renderEntry(
    record: ToolReviewRecord,
    expanded: boolean,
    theme: Theme,
): { component: Component; renderers: Piece["renderers"] } {
    const { pi, renderers } = stubPi();
    createReviewNotice(pi);

    const renderer = renderers.get(REVIEW_ENTRY_TYPE)! as (
        entry: { data: ToolReviewRecord },
        options: { expanded: boolean },
        theme: Theme,
    ) => Component;

    const component = renderer({ data: record }, { expanded }, theme);

    return { component, renderers };
}

test("entry: draws the saved result as the theme's record card", () => {
    const record = exampleRecord();
    const theme = plainTheme();
    const { component } = renderEntry(record, false, theme);
    const calls: { record: unknown; options: unknown; theme: Theme }[] = [];
    const inner: Component = {
        render: (width: number) => [`<record ${width}>`],
        invalidate() {},
    };

    const lines = withRecords(
        (luneRecord, options, givenTheme) => {
            calls.push({ record: luneRecord, options, theme: givenTheme });
            return inner;
        },
        () => component.render(120),
    );

    assert.deepEqual(lines, ["<record 120>"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.theme, theme, "the entry theme must reach the theme component");
    assert.deepEqual(calls[0]!.record, {
        title: "Tool review",
        stage: "thinking",
        status: "done",
        summary: "−3 calls · −13 fragments · 989k → 515k",
        detail: "provider/jev-latest",
        detailTone: "dim",
        blocks: [
            {
                kind: "meta",
                items: [
                    { label: "model", value: "provider/jev-latest" },
                    { label: "reviewed", value: "12/33" },
                    { label: "protected", value: "21" },
                ],
            },
            {
                kind: "fields",
                items: [
                    { label: "edits", value: "−3 calls · −13 fragments" },
                    {
                        label: "size",
                        value: "989k → 515k (truncation −443k, classifier −31k)",
                    },
                    { label: "protected", value: "16 nested · 4 recent · 1 error" },
                ],
            },
        ],
    });
    assert.deepEqual(calls[0]!.options, { expanded: false, key: record });
});

test("entry: passes the expand gesture to the theme", () => {
    const record = exampleRecord();
    const { component } = renderEntry(record, true, plainTheme());
    const calls: unknown[] = [];

    withRecords(
        (_record, options) => {
            calls.push(options);
            return { render: () => ["<record>"], invalidate() {} };
        },
        () => component.render(120),
    );

    assert.deepEqual(calls, [{ expanded: true, key: record }]);
});

test("entry: keeps the standalone lines without a theme", () => {
    const record = exampleRecord();
    const theme = plainTheme();
    const { component } = renderEntry(record, false, theme);

    const expected = reviewEntryLines(record, 119, theme, false).map((line) => " " + line);

    assert.deepEqual(component.render(120), expected);
});

test("progress: retry status appears in the composer banner body during summarizing", () => {
    const widgets = recordWidgets();
    createReviewNotice(stubPi().pi)(
        update("summarizing", {
            retryAttempt: 2,
            retryMaxAttempts: 3,
            jev: report(),
        }),
        context(widgets),
    );
    const calls: unknown[] = [];

    withFrame(
        (_width: number, _theme: Theme, options: unknown) => {
            calls.push(options);
            return ["<banner>"];
        },
        () => widgets.component()!.render(80),
    );

    assert.deepEqual(calls, [
        {
            glyph: "◐",
            label: "TOOL REVIEW",
            body: "summarizing · retrying 2/3 · −1 fragment · 120k → 30k",
            stage: "thinking",
            maxLines: 1,
        },
    ]);
});

test("progress: retry status appears in the composer banner body during reviewing", () => {
    const widgets = recordWidgets();
    createReviewNotice(stubPi().pi)(
        update("chunks", {
            candidateTools: 2,
            protectedTools: 1,
            completedBatches: 3,
            totalBatches: 4,
            retryAttempt: 1,
            retryMaxAttempts: 2,
        }),
        context(widgets),
    );
    const calls: unknown[] = [];

    withFrame(
        (_width: number, _theme: Theme, options: unknown) => {
            calls.push(options);
            return ["<banner>"];
        },
        () => widgets.component()!.render(80),
    );

    assert.deepEqual(calls, [
        {
            glyph: "◐",
            label: "TOOL REVIEW",
            body: "retrying 1/2 · 3 calls · 2 in review",
            right: "3/4 requests",
            stage: "thinking",
            maxLines: 1,
        },
    ]);
});

test("soft compaction entry: draws the saved result as the theme's record card", () => {
    const { pi, renderers } = stubPi();
    createReviewNotice(pi);
    const renderer = renderers.get(SOFT_COMPACTION_ENTRY_TYPE)! as (
        entry: { data: SoftCompactionRecord },
        options: { expanded: boolean },
        theme: Theme,
    ) => Component;

    const record: SoftCompactionRecord = {
        version: 1,
        mode: "jev",
        model: "provider/jev-latest",
        maskedCalls: 3,
        keptCandidates: 2,
        protectedCalls: 4,
        tokensBefore: 170_000,
        tokensAfter: 80_000,
        reclaimedTokens: 90_000,
        triggerTokens: 170_000,
        passNumber: 1,
    };
    const theme = plainTheme();
    const component = renderer({ data: record }, { expanded: false }, theme);
    const calls: { record: unknown; options: unknown }[] = [];

    const themedLines = withRecords(
        (luneRecord, options) => {
            calls.push({ record: luneRecord, options });
            return { render: (w: number) => [`<soft-card ${w}>`], invalidate() {} };
        },
        () => component.render(100),
    );
    assert.deepEqual(themedLines, ["<soft-card 100>"]);
    assert.deepEqual(calls[0]!.options, { expanded: false, key: record });
    assert.deepEqual(calls[0]!.record, {
        title: "Soft compact",
        stage: "thinking",
        status: "done",
        summary: "−3 calls · 170k → 80k tok",
        detail: "jev · provider/jev-latest",
        detailTone: "dim",
        blocks: [
            {
                kind: "meta",
                items: [
                    { label: "mode", value: "jev · provider/jev-latest" },
                    { label: "masked", value: "3" },
                    { label: "kept", value: "2" },
                    { label: "protected", value: "4" },
                    { label: "pass", value: "1" },
                ],
            },
            {
                kind: "fields",
                items: [
                    { label: "size", value: "170k → 80k tok" },
                    { label: "reclaimed", value: "−90k tok" },
                ],
            },
        ],
    });

    const actual = component.render(100);
    const expected = softCompactionEntryLines(record, 99, theme, false).map((line) => ` ${line}`);
    assert.deepEqual(actual, expected);
});

const CHUNKS = {
    candidateTools: 2,
    protectedTools: 1,
    completedBatches: 3,
    totalBatches: 4,
} as const;

test("edge: the mounted widget publishes the review and retracts it when the run settles", (t) => {
    const widgets = recordWidgets();
    const listener = createReviewNotice(stubPi().pi);
    const ctx = context(widgets);
    t.after(() => listener(update("cancelled"), ctx));
    const published = (run: CompactionRunUpdate) => {
        listener(run, ctx);
        return compactionProgress();
    };

    assert.deepEqual(published(update("preparing")), {
        version: 1,
        task: { label: "Reviewing tool calls", completed: 0, total: 0 },
    });
    assert.deepEqual(published(update("chunks", CHUNKS)), {
        version: 1,
        task: { label: "Reviewing 2 calls", completed: 3, total: 4 },
    });
    assert.deepEqual(
        published(update("chunks", { ...CHUNKS, retryAttempt: 1, retryMaxAttempts: 3 })),
        {
            version: 1,
            task: { label: "Reviewing 2 calls", completed: 3, total: 4 },
            note: "retry 1/3",
        },
    );
    assert.equal(published(update("summarizing")), undefined);
    assert.deepEqual(published(update("summarizing", { retryAttempt: 2, retryMaxAttempts: 3 })), {
        version: 1,
        note: "retry 2/3",
    });
    assert.equal(published(update("complete")), undefined);
});

test("edge: disposing the widget retracts what it published", () => {
    const widgets = recordWidgets();
    createReviewNotice(stubPi().pi)(update("chunks", CHUNKS), context(widgets));
    assert.ok(compactionProgress());

    widgets.component()!.dispose!();

    assert.equal(compactionProgress(), undefined);
});

test("edge: no banner is drawn while the frame draws the compaction, asked on each frame", (t) => {
    const theme = plainTheme();
    const widgets = recordWidgets(theme);
    const listener = createReviewNotice(stubPi().pi);
    const ctx = context(widgets);
    t.after(() => listener(update("cancelled"), ctx));
    const run = update("chunks", CHUNKS);
    listener(run, ctx);
    const component = widgets.component()!;
    const row = [reviewProgressLine(reviewProgressView(run)!, 100, theme)];
    const renderAboveBanner = () => ["<banner>"];
    const drawn = (drawsCompaction?: boolean) => {
        const release = publishComposerFrame({
            version: 1,
            active: true,
            renderAboveBanner,
            ...(drawsCompaction && { drawsCompaction }),
        });
        try {
            return component.render(100);
        } finally {
            release();
        }
    };

    assert.deepEqual(drawn(true), []);
    assert.deepEqual(drawn(), ["<banner>"], "a theme without the flag keeps the banner");
    assert.deepEqual(drawn(true), []);
    assert.deepEqual(component.render(100), row, "without the theme the row is back");
});

test("edge: a subagent's review, whose UI ignores widgets, publishes nothing", (t) => {
    const widgets = recordWidgets();
    const main = createReviewNotice(stubPi().pi);
    const mainContext = context(widgets);
    t.after(() => main(update("cancelled"), mainContext));
    const subagent = createReviewNotice(stubPi().pi);
    const subagentContext = context({ setWidget() {} });
    t.after(() => subagent(update("cancelled"), subagentContext));

    subagent(update("chunks", CHUNKS), subagentContext);
    assert.equal(compactionProgress(), undefined);

    main(update("preparing"), mainContext);
    const expected = compactionProgress();
    subagent(update("chunks", CHUNKS), subagentContext);
    subagent(update("complete"), subagentContext);

    assert.equal(compactionProgress(), expected);
});
