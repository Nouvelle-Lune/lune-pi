/**
 * Review notice inside the Lune Core Theme.
 *
 * Both surfaces look the theme up live: the progress row becomes the composer deck's raised banner
 * while the deck is active, and the saved result becomes the theme's record card. Without the theme
 * both keep exactly the standalone rows they had, and the theme component still receives the clicks
 * and invalidations Pi routes to the entry.
 */
import assert from "node:assert/strict";
import test from "node:test";

import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TuiMouseEvent } from "@earendil-works/pi-tui";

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

const COMPOSER_FRAME_SYMBOL = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");
const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");

/** Publish one global handle for the duration of `run`, then restore the previous one. */
function withGlobal<T>(symbol: symbol, value: unknown, run: () => T): T {
    const hosts = globalThis as Record<symbol, unknown>;
    const previous = hosts[symbol];
    hosts[symbol] = value;
    try {
        return run();
    } finally {
        if (previous === undefined) delete hosts[symbol];
        else hosts[symbol] = previous;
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

    const lines = withGlobal(
        COMPOSER_FRAME_SYMBOL,
        {
            version: 1,
            active: true,
            renderAboveBanner: (width: number, bannerTheme: Theme, options: unknown) => {
                calls.push({ width, theme: bannerTheme, options });
                return ["<banner TOOL REVIEW>"];
            },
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

    withGlobal(
        COMPOSER_FRAME_SYMBOL,
        {
            version: 1,
            active: true,
            renderAboveBanner: (_width: number, _theme: Theme, options: unknown) => {
                calls.push(options);
                return ["<banner>"];
            },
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

test("progress: keeps the standalone row while the theme is inactive", () => {
    const theme = plainTheme();
    const widgets = recordWidgets(theme);
    const run = update("chunks", { candidateTools: 2, protectedTools: 1 });
    createReviewNotice(stubPi().pi)(run, context(widgets));
    const view = reviewProgressView(run)!;
    const component = widgets.component()!;

    assert.deepEqual(
        withGlobal(
            COMPOSER_FRAME_SYMBOL,
            { version: 1, active: false, renderAboveBanner: () => ["<banner>"] },
            () => component.render(100),
        ),
        [reviewProgressLine(view, 100, theme)],
    );
    assert.deepEqual(component.render(100), [reviewProgressLine(view, 100, theme)]);
});

/** A click as Pi dispatches it: local and terminal coordinates plus the component bounds. */
function mouseEvent(): TuiMouseEvent {
    return {
        type: "press",
        button: "left",
        x: 3,
        y: 1,
        screenX: 3,
        screenY: 8,
        width: 120,
        height: 2,
        shift: false,
        alt: false,
        ctrl: false,
    };
}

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

    const lines = withGlobal(
        LUNE_THEME_RENDERER,
        {
            version: 1,
            renderRecord: (luneRecord: unknown, options: unknown, givenTheme: Theme) => {
                calls.push({ record: luneRecord, options, theme: givenTheme });
                return inner;
            },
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

test("entry: passes the expand gesture to the theme and keeps its component cached", () => {
    const record = exampleRecord();
    const expanded = renderEntry(record, true, plainTheme());
    const calls: unknown[] = [];
    let renders = 0;
    const inner: Component = {
        render: () => {
            renders += 1;
            return ["<record>"];
        },
        invalidate() {},
    };
    const themeRenderer = {
        version: 1,
        renderRecord: (_record: unknown, options: unknown) => {
            calls.push(options);
            return inner;
        },
    };

    withGlobal(LUNE_THEME_RENDERER, themeRenderer, () => {
        expanded.component.render(120);
        expanded.component.render(120);
    });

    assert.equal(calls.length, 1, "the theme component must be reused across renders");
    assert.equal(renders, 2, "every frame must still be rendered through it");
    assert.deepEqual(calls[0], { expanded: true, key: record });
});

test("entry: forwards invalidation and mouse events to the theme component", () => {
    const record = exampleRecord();
    const { component } = renderEntry(record, false, plainTheme());
    const invalidations: number[] = [];
    const events: TuiMouseEvent[] = [];
    const result = { handled: true as const };
    const inner: Component = {
        render: () => ["<record>"],
        invalidate: () => invalidations.push(invalidations.length),
        handleMouse: (event: TuiMouseEvent) => {
            events.push(event);
            return result;
        },
    };

    withGlobal(LUNE_THEME_RENDERER, { version: 1, renderRecord: () => inner }, () => {
        component.render(120);

        const event = mouseEvent();
        assert.equal(component.handleMouse?.(event), result);
        assert.equal(events[0], event);

        component.invalidate();
        assert.deepEqual(invalidations, [0]);
    });
});

test("entry: keeps the standalone lines without a theme", () => {
    const record = exampleRecord();
    const theme = plainTheme();
    const { component } = renderEntry(record, false, theme);

    const expected = reviewEntryLines(record, 119, theme, false).map((line) => " " + line);

    assert.deepEqual(component.render(120), expected);
    assert.equal(component.handleMouse?.(mouseEvent()), undefined);
});

test("entry: a record renderer that throws falls back to the standalone lines and latches", () => {
    const record = exampleRecord();
    const theme = plainTheme();
    const { component } = renderEntry(record, false, theme);
    const expected = reviewEntryLines(record, 119, theme, false).map((line) => " " + line);
    let builds = 0;
    const broken = {
        version: 1 as const,
        renderRecord: () => {
            builds += 1;
            throw new Error("record failed");
        },
    };

    assert.deepEqual(
        withGlobal(LUNE_THEME_RENDERER, broken, () => component.render(120)),
        expected,
        "a failed card must render exactly the standalone entry",
    );
    assert.equal(builds, 1);

    // Pi redraws the entry on every frame; the same broken renderer is never asked again.
    assert.deepEqual(
        withGlobal(LUNE_THEME_RENDERER, broken, () => component.render(120)),
        expected,
    );
    assert.equal(builds, 1);
});

test("entry: a record card whose render throws falls back instead of escaping the frame", () => {
    const record = exampleRecord();
    const theme = plainTheme();
    const { component } = renderEntry(record, false, theme);
    const expected = reviewEntryLines(record, 119, theme, false).map((line) => " " + line);
    let renders = 0;
    let builds = 0;
    const broken = {
        version: 1 as const,
        renderRecord: () => {
            builds += 1;
            return {
                render: () => {
                    renders += 1;
                    throw new Error("card failed");
                },
                invalidate() {},
            };
        },
    };

    let rendered: readonly string[] = [];
    assert.doesNotThrow(() => {
        rendered = withGlobal(LUNE_THEME_RENDERER, broken, () => component.render(120));
    });
    assert.deepEqual(rendered, expected);
    assert.equal(renders, 1);

    assert.deepEqual(
        withGlobal(LUNE_THEME_RENDERER, broken, () => component.render(120)),
        expected,
        "the latched renderer must not be rebuilt on the next frame",
    );
    assert.equal(builds, 1);
    assert.equal(renders, 1);
});

test("entry: a working renderer recovers after a broken one", () => {
    const record = exampleRecord();
    const theme = plainTheme();
    const { component } = renderEntry(record, false, theme);
    const broken = {
        version: 1 as const,
        renderRecord: () => {
            throw new Error("record failed");
        },
    };

    withGlobal(LUNE_THEME_RENDERER, broken, () => component.render(120));

    const working = {
        version: 1 as const,
        renderRecord: () => ({ render: () => ["<working card>"], invalidate() {} }),
    };

    assert.deepEqual(
        withGlobal(LUNE_THEME_RENDERER, working, () => component.render(120)),
        ["<working card>"],
        "a replaced renderer must be used even though the previous one broke",
    );
});

test("entry: a throwing mouse handler reports nothing instead of failing the frame", () => {
    const record = exampleRecord();
    const { component } = renderEntry(record, false, plainTheme());
    const inner: Component = {
        render: () => ["<record>"],
        invalidate() {},
        handleMouse: () => {
            throw new Error("mouse failed");
        },
    };

    withGlobal(LUNE_THEME_RENDERER, { version: 1, renderRecord: () => inner }, () => {
        component.render(120);
        assert.doesNotThrow(() => component.handleMouse?.(mouseEvent()));
        assert.equal(component.handleMouse?.(mouseEvent()), undefined);
    });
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

    withGlobal(
        COMPOSER_FRAME_SYMBOL,
        {
            version: 1,
            active: true,
            renderAboveBanner: (_width: number, _theme: Theme, options: unknown) => {
                calls.push(options);
                return ["<banner>"];
            },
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

    withGlobal(
        COMPOSER_FRAME_SYMBOL,
        {
            version: 1,
            active: true,
            renderAboveBanner: (_width: number, _theme: Theme, options: unknown) => {
                calls.push(options);
                return ["<banner>"];
            },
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

test("soft compaction entry: uses Core Theme card when available and falls back when renderRecord throws", () => {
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

    const themedLines = withGlobal(
        LUNE_THEME_RENDERER,
        {
            version: 1,
            renderRecord: (luneRecord: unknown, options: unknown) => {
                calls.push({ record: luneRecord, options });
                return { render: (w: number) => [`<soft-card ${w}>`], invalidate() {} };
            },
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

    const fallbackExpected = softCompactionEntryLines(record, 99, theme, false).map(
        (line) => ` ${line}`,
    );
    const fallbackLines = withGlobal(
        LUNE_THEME_RENDERER,
        {
            version: 1,
            renderRecord: () => {
                throw new Error("card exploded");
            },
        },
        () => component.render(100),
    );
    assert.deepEqual(fallbackLines, fallbackExpected);
});
