/**
 * Recap notice integration with the Lune Core Theme composer frame.
 *
 * The theme is another package, so the widget reads its versioned global handle on every frame:
 * while the composer deck is active the recap is its raised banner, and with the theme absent,
 * disabled or broken the widget must render exactly the standalone `☾ RECAP · ...` row it always did.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, type Component } from "@earendil-works/pi-tui";

import { recapSchema } from "../src/settings.ts";
import { showRecap } from "../src/runtime.ts";

/** TypeBox keeps the bounds on the schema object; the static type only models the value. */
const maxLinesSchema = recapSchema.properties.maxLines as unknown as {
    default: number;
    minimum: number;
    maximum: number;
};

const COMPOSER_FRAME_SYMBOL = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");

const FALLBACK = "<dim>☾</dim> <muted>RECAP</muted><dim> · </dim><muted>done</muted>";

/** Names the colour it was asked for, so a fallback row is readable as text. */
const markerTheme = {
    fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
} as unknown as Theme;

/** Publish one composer frame for the duration of `run`, then restore the previous handle. */
function withFrame<T>(value: unknown, run: () => T): T {
    const hosts = globalThis as Record<symbol, unknown>;
    const previous = hosts[COMPOSER_FRAME_SYMBOL];
    hosts[COMPOSER_FRAME_SYMBOL] = value;
    try {
        return run();
    } finally {
        if (previous === undefined) delete hosts[COMPOSER_FRAME_SYMBOL];
        else hosts[COMPOSER_FRAME_SYMBOL] = previous;
    }
}

/** Mount the recap widget the way Pi does and keep the live component. */
function mountRecap(
    text = "done",
    maxLines: () => number = () => maxLinesSchema.default,
    theme: Theme = markerTheme,
): Component {
    let component: Component | undefined;
    const ctx = {
        ui: {
            setWidget: (
                _key: string,
                factory?: (_tui: unknown, theme: Theme) => Component,
            ): void => {
                component = factory?.({}, theme);
            },
        },
    } as unknown as ExtensionContext;

    showRecap(ctx, text, maxLines);
    assert.ok(component, "showRecap must mount its widget");

    return component;
}

describe("recap banner", () => {
    it("hands the notice to the active composer banner", () => {
        const calls: unknown[] = [];
        const widget = mountRecap();
        const frame = {
            version: 1,
            active: true,
            renderAboveBanner: (width: number, theme: Theme, options: unknown) => {
                calls.push({ width, theme, options });
                return ["<banner RECAP>"];
            },
        };

        const rendered = withFrame(frame, () => widget.render(80));

        assert.deepEqual(rendered, ["<banner RECAP>"]);
        assert.deepEqual(calls, [
            {
                width: 80,
                theme: markerTheme,
                options: {
                    glyph: "☾",
                    label: "RECAP",
                    body: "done",
                    stage: "thinking",
                    maxLines: maxLinesSchema.default,
                },
            },
        ]);
    });

    it("keeps the standalone row while the theme is inactive or has no banner", () => {
        const widget = mountRecap();
        const banner = () => ["<banner RECAP>"];

        assert.deepEqual(
            withFrame({ version: 1, active: false, renderAboveBanner: banner }, () =>
                widget.render(80),
            ),
            [FALLBACK],
        );
        assert.deepEqual(
            withFrame({ version: 1, active: true }, () => widget.render(80)),
            [FALLBACK],
        );
        assert.deepEqual(
            withFrame({ version: 2, active: true, renderAboveBanner: banner }, () =>
                widget.render(80),
            ),
            [FALLBACK],
            "a foreign protocol version must not be used",
        );
    });

    it("re-reads the live frame on every render", () => {
        const widget = mountRecap();

        assert.deepEqual(
            withFrame(undefined, () => widget.render(80)),
            [FALLBACK],
        );

        assert.deepEqual(
            withFrame({ version: 1, active: true, renderAboveBanner: () => ["<banner>"] }, () =>
                widget.render(80),
            ),
            ["<banner>"],
        );

        assert.deepEqual(
            withFrame(undefined, () => widget.render(80)),
            [FALLBACK],
            "a theme switched off mid-frame must fall back immediately",
        );
    });

    it("keeps the recap visible when the banner fails, without writing to stderr", () => {
        const widget = mountRecap();
        let calls = 0;
        const broken = {
            version: 1,
            active: true,
            renderAboveBanner: () => {
                calls += 1;
                throw new Error("broken banner");
            },
        };
        const written: unknown[][] = [];
        const original = console.error;
        // A widget renders inside the live TUI, where anything written to stderr corrupts the screen.
        console.error = (...args: unknown[]) => {
            written.push(args);
        };

        try {
            assert.deepEqual(
                withFrame(broken, () => widget.render(80)),
                [FALLBACK],
            );

            // The failed host is latched: the next frame falls back without calling it again.
            assert.deepEqual(
                withFrame(broken, () => widget.render(80)),
                [FALLBACK],
            );
            assert.equal(calls, 1, "a latched banner host must not be retried");
            assert.deepEqual(written, [], "a render path must not write to stderr");
        } finally {
            console.error = original;
        }

        // A different handle still takes over once the theme is replaced.
        assert.deepEqual(
            withFrame({ version: 1, active: true, renderAboveBanner: () => ["<recovered>"] }, () =>
                widget.render(80),
            ),
            ["<recovered>"],
            "a replaced frame must be used even though the previous one broke",
        );
    });

    it("passes the configured limit to the banner and re-reads it on every render", () => {
        let limit = 4;
        const seen: unknown[] = [];
        const widget = mountRecap("done", () => limit);
        const frame = {
            version: 1,
            active: true,
            renderAboveBanner: (_width: number, _theme: Theme, options: { maxLines?: number }) => {
                seen.push(options.maxLines);
                return ["<banner>"];
            },
        };

        withFrame(frame, () => widget.render(80));
        limit = 7;
        withFrame(frame, () => widget.render(80));

        assert.deepEqual(seen, [4, 7]);
    });

    describe("standalone row line limit", () => {
        const plainTheme = { fg: (_color: string, text: string) => text } as unknown as Theme;
        const long = "word ".repeat(40).trim();

        it("returns exactly the limit, ending the last row with an ellipsis that fits the width", () => {
            const widget = mountRecap(long, () => 2, plainTheme);

            const rows = widget.render(30);

            assert.equal(rows.length, 2);
            assert.ok(rows[1]!.endsWith("…"));
            assert.ok(rows.every((row) => visibleWidth(row) <= 30));
        });

        it("leaves text that fits within the limit unchanged", () => {
            const widget = mountRecap("done", () => 1, plainTheme);

            assert.deepEqual(widget.render(80), ["☾ RECAP · done"]);
        });

        it("follows a limit change between renders", () => {
            let limit = 1;
            const widget = mountRecap(long, () => limit, plainTheme);

            const before = widget.render(30);
            limit = 3;
            const after = widget.render(30);

            assert.deepEqual([before.length, after.length], [1, 3]);
            assert.ok(after[2]!.endsWith("…"));
        });
    });
});
