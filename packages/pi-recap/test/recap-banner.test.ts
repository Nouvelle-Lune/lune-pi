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
import type { Component } from "@earendil-works/pi-tui";

import { showRecap } from "../src/runtime.ts";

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
function mountRecap(text = "done"): Component {
    let component: Component | undefined;
    const ctx = {
        ui: {
            setWidget: (
                _key: string,
                factory?: (_tui: unknown, theme: Theme) => Component,
            ): void => {
                component = factory?.({}, markerTheme);
            },
        },
    } as unknown as ExtensionContext;

    showRecap(ctx, text);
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
                    maxLines: 2,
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
});
