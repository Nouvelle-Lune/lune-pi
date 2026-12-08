/**
 * Palette integration of the `/shell` inspector with the Lune Core Theme.
 *
 * Core Theme publishes a token handle on a versioned global symbol; without it the inspector has to
 * look exactly as it does standalone, so every scenario here is checked against both paths. Token
 * text carries real SGR sequences, which keeps the frame's column arithmetic honest: the styles must
 * not change the layout, only the colors.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import { ShellInspector } from "../../src/shell/shell-inspector.ts";
import { ShellManager } from "../../src/shell/shell-manager.ts";
import { readJobScreen } from "../harness.ts";

const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");

/** Run stage hue, ink, and the raised selection surface the tokens resolve to. */
const STAGE_RUN = "\x1b[36m";
const INK = "\x1b[38;5;252m";
const SURFACE_ACTIVE = "\x1b[48;5;236m";
const RESET_FG = "\x1b[39m";
const RESET_BG = "\x1b[49m";

const WIDTH = 110;
const TERMINAL_ROWS = 40;

/** Publish one renderer for the duration of `run`, then restore whatever was there before. */
function withThemeRenderer<T>(value: unknown, run: () => T): T {
    const hosts = globalThis as Record<symbol, unknown>;
    const previous = hosts[LUNE_THEME_RENDERER];
    hosts[LUNE_THEME_RENDERER] = value;
    try {
        return run();
    } finally {
        if (previous === undefined) delete hosts[LUNE_THEME_RENDERER];
        else hosts[LUNE_THEME_RENDERER] = previous;
    }
}

interface ThemeCalls {
    readonly theme: Theme;
    readonly fg: { color: string; text: string }[];
    readonly bg: { color: string; text: string }[];
}

/** Records every colour request and leaves the text plain, so rows stay measurable. */
function recordingTheme(): ThemeCalls {
    const fg: { color: string; text: string }[] = [];
    const bg: { color: string; text: string }[] = [];
    const theme = {
        fg: (color: string, text: string) => {
            fg.push({ color, text });
            return text;
        },
        bg: (color: string, text: string) => {
            bg.push({ color, text });
            return text;
        },
        bold: (text: string) => text,
    } as unknown as Theme;

    return { theme, fg, bg };
}

function themeTokens() {
    return {
        stageText: (_stage: string, text: string) => `${STAGE_RUN}${text}${RESET_FG}`,
        inkText: (text: string) => `${INK}${text}${RESET_FG}`,
        paintRow: (line: string, layer: string) =>
            `${layer === "surfaceActive" ? SURFACE_ACTIVE : "\x1b[48;5;235m"}${line}${RESET_BG}`,
    };
}

let manager: ShellManager;

beforeEach(() => {
    manager = new ShellManager();
});

afterEach(() => {
    manager.clearAllJobs();
});

async function addJob(id: string, command: string, output: string): Promise<void> {
    manager.startJob({ id, command, cwd: "/work", controller: new AbortController() });
    manager.appendOutput(id, output);
    await readJobScreen(manager, id);
}

function inspector(theme: Theme): ShellInspector {
    return new ShellInspector(
        { ui: { theme } } as unknown as ExtensionContext,
        manager,
        () => undefined,
        () => undefined,
        () => TERMINAL_ROWS,
        theme,
    );
}

describe("shell inspector palette tokens", () => {
    it("styles the title with the run stage and the selected row with the theme surface", async () => {
        const calls = recordingTheme();
        const drawn = inspector(calls.theme);

        try {
            await addJob("job-1", "echo first", "hi\n");

            const lines = withThemeRenderer({ version: 1, tokens: () => themeTokens() }, () =>
                drawn.render(WIDTH),
            );

            assert.ok(
                lines[1]!.includes(`${STAGE_RUN}Shell inspector${RESET_FG}`),
                "the header title must wear the run stage hue",
            );
            assert.ok(
                lines[3]!.includes(`${SURFACE_ACTIVE}`) &&
                    lines[3]!.includes(`${INK}echo first${RESET_FG}`),
                "the selected row and its command must use the theme's ink and active surface",
            );
            assert.ok(
                !calls.fg.some((call) => call.color === "text" && call.text === "Shell inspector"),
                "a published theme owns the title colour",
            );
            assert.deepEqual(
                calls.bg,
                [],
                "the theme paints the selection instead of the theme bg",
            );
            assert.ok(
                lines.every((line) => visibleWidth(line) === WIDTH),
                "token styles must not change the frame layout",
            );
        } finally {
            drawn.dispose();
        }
    });

    it("falls back to Pi's text colour and userMessageBg without a theme", async () => {
        const calls = recordingTheme();
        const drawn = inspector(calls.theme);

        try {
            await addJob("job-1", "echo first", "hi\n");

            const lines = drawn.render(WIDTH);

            assert.ok(
                calls.fg.some((call) => call.color === "text" && call.text === "Shell inspector"),
            );
            assert.ok(
                calls.bg.some(
                    (call) => call.color === "userMessageBg" && call.text.includes("echo first"),
                ),
                "the standalone selected row keeps painting its text",
            );
            assert.ok(lines.every((line) => visibleWidth(line) === WIDTH));
        } finally {
            drawn.dispose();
        }
    });

    it("ignores a renderer of another version and a token lookup that throws", async () => {
        const calls = recordingTheme();
        const drawn = inspector(calls.theme);

        try {
            await addJob("job-1", "echo first", "hi\n");

            const otherVersion = withThemeRenderer(
                { version: 2, tokens: () => themeTokens() },
                () => drawn.render(WIDTH),
            );
            assert.ok(otherVersion[1]!.includes("Shell inspector"));
            assert.equal(
                otherVersion[1]!.includes(STAGE_RUN),
                false,
                "only the published protocol version may style the frame",
            );

            calls.fg.length = 0;
            const broken = withThemeRenderer(
                {
                    version: 1,
                    tokens: () => {
                        throw new Error("malformed theme");
                    },
                },
                () => drawn.render(WIDTH),
            );
            assert.ok(
                calls.fg.some((call) => call.color === "text" && call.text === "Shell inspector"),
                "a malformed theme must leave the standalone title in place",
            );
            assert.equal(broken[1]!.includes(STAGE_RUN), false);
        } finally {
            drawn.dispose();
        }
    });
});
