/**
 * Telemetry tray surface of the attached dock deck.
 *
 * While the composer deck is attached the tray is the one painted band in the footer, so it has to
 * follow the Lune palette's real `surfaceRaised` when the theme publishes it, and Pi's
 * `userMessageBg` - the token the theme falls back to - when it does not. The handle is read on every
 * frame, so a theme that is reloaded, disabled or malformed cannot leave a stale palette behind.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

import { DockFooter, type DockFooterInput } from "../../src/dock-footer.ts";
import { createLayout, createStatus, identityTheme, textSnapshot } from "../harness.ts";

const COMPOSER_FRAME_SYMBOL = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");
const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");

const SURFACE_RAISED = "\x1b[48;5;236m";
const RESET_BG = "\x1b[49m";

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

interface TokenCalls {
    readonly calls: { line: string; layer: string }[];
    readonly tokens: { paintRow(line: string, layer: string): string };
}

function recordingTokens(): TokenCalls {
    const calls: { line: string; layer: string }[] = [];
    return {
        calls,
        tokens: {
            paintRow(line: string, layer: string) {
                calls.push({ line, layer });
                return `${SURFACE_RAISED}${line}${RESET_BG}`;
            },
        },
    };
}

interface BgCalls {
    readonly theme: Theme;
    readonly calls: { color: string; text: string }[];
}

function recordingTheme(): BgCalls {
    const calls: { color: string; text: string }[] = [];
    return {
        calls,
        theme: {
            ...identityTheme,
            bg: (color: string, text: string) => {
                calls.push({ color, text });
                return text;
            },
        } as unknown as Theme,
    };
}

function input(): DockFooterInput {
    return {
        entries: [{ id: "shells", snapshot: textSnapshot("shells") }],
        status: createStatus(),
        selectedId: undefined,
        mode: "detail",
        layout: createLayout({ style: "boxed" }),
    };
}

/** The attached deck is drawn only while the composer frame owns the editor. */
function attached<T>(run: () => T): T {
    return withGlobal(COMPOSER_FRAME_SYMBOL, { version: 1, active: true }, run);
}

describe("dock telemetry tray surface", () => {
    it("paints the tray with the theme's raised surface", () => {
        const tokens = recordingTokens();
        const theme = recordingTheme();

        const deck = attached(() =>
            withGlobal(LUNE_THEME_RENDERER, { version: 1, tokens: () => tokens.tokens }, () =>
                new DockFooter().render(80, theme.theme, input()),
            ),
        );

        assert.equal(deck.length, 3);
        assert.equal(tokens.calls.length, 1, "one painted tray per frame");
        assert.equal(tokens.calls[0]!.layer, "surfaceRaised");
        assert.ok(tokens.calls[0]!.line.includes("25k/200k"), tokens.calls[0]!.line);
        assert.ok(deck[1]!.startsWith(` ${SURFACE_RAISED}`) || deck[1]!.includes(SURFACE_RAISED));
        assert.equal(deck[1]!.includes(RESET_BG), true);
        assert.deepEqual(
            theme.calls,
            [],
            "a published palette owns the surface instead of Pi's userMessageBg",
        );
        for (const line of deck) {
            assert.equal(visibleWidth(line), 80, `"${stripTerminalSequences(line)}"`);
        }
    });

    it("falls back to Pi's userMessageBg without a theme", () => {
        const theme = recordingTheme();

        const deck = attached(() => new DockFooter().render(80, theme.theme, input()));

        assert.ok(
            theme.calls.some(
                (call) => call.color === "userMessageBg" && call.text.includes("25k/200k"),
            ),
            "the standalone tray keeps its userMessageBg paint",
        );
        assert.equal(stripTerminalSequences(deck[1]!).includes("25k/200k"), true);
        for (const line of deck) {
            assert.equal(visibleWidth(line), 80);
        }
    });

    it("ignores a foreign protocol version, an inactive frame and a malformed palette", () => {
        const tokens = recordingTokens();
        const theme = recordingTheme();
        const render = (renderer: unknown, active = true): string[] =>
            withGlobal(COMPOSER_FRAME_SYMBOL, { version: 1, active }, () =>
                withGlobal(LUNE_THEME_RENDERER, renderer, () =>
                    new DockFooter().render(80, theme.theme, input()),
                ),
            );

        render({ version: 2, tokens: () => tokens.tokens });
        assert.equal(tokens.calls.length, 0, "an unknown protocol version must be ignored");

        render({
            version: 1,
            tokens: () => {
                throw new Error("malformed palette");
            },
        });
        assert.equal(tokens.calls.length, 0, "a throwing palette must fall back");
        assert.ok(theme.calls.some((call) => call.color === "userMessageBg"));

        // The handle is read per frame: the same footer picks the palette up once it appears.
        render(undefined);
        const painted = render({ version: 1, tokens: () => tokens.tokens });
        assert.equal(tokens.calls.length, 1);
        assert.ok(painted[1]!.includes(SURFACE_RAISED));
    });
});
