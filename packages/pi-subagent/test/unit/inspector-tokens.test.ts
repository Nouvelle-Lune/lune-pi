import assert from "node:assert/strict";
import { afterEach, test, type TestContext } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { LuneThemeTokens } from "@lune_99/pi-lune-extensions-core/theme";
import { publishThemeRenderer } from "@lune_99/pi-lune-extensions-core/theme/host";

import { detailRows } from "../../src/inspector/details.ts";
import { SubagentInspector } from "../../src/inspector/inspector.ts";
import { BODY_TOP, paneGeometry } from "../../src/inspector/layout.ts";
import {
    assistantMessage,
    fakeCtx,
    fakeTheme,
    parentSession,
    tempAgentDir,
    turn,
    userMessage,
} from "./support.ts";

/** Zero-width ANSI codes, so a tagged line keeps the columns it had. */
const STAGE = "\x1b[36m";
const INK = "\x1b[37m";
const ACTIVE = "\x1b[48;5;236m";
const RESET_FG = "\x1b[39m";
const RESET_BG = "\x1b[49m";

const releases: (() => void)[] = [];

/** Takes the theme away again, as turning it off does. */
function withdraw(): void {
    for (const release of releases.splice(0)) release();
}

afterEach(withdraw);

function tokens(): LuneThemeTokens {
    return {
        stageColor: () => 0 as never,
        stageText: (_stage, text) => `${STAGE}${text}${RESET_FG}`,
        inkColor: () => 0 as never,
        inkText: (text) => `${INK}${text}${RESET_FG}`,
        controlBorderColor: () => 0 as never,
        surface: () => "selectedBg",
        paintRow: (line) => `${ACTIVE}${line.replaceAll(`\x1b[0m`, `\x1b[0m${ACTIVE}`)}${RESET_BG}`,
    };
}

function publish(crate: (theme: Theme) => LuneThemeTokens): void {
    releases.push(
        publishThemeRenderer({
            version: 1,
            renderActivity: () => ({ render: () => [], invalidate() {} }),
            tokens: crate,
        }),
    );
}

const WIDTH = 140;
const ROWS = 24;

/** One titled run in a real manager, opened in an inspector over `theme`. */
function panel(t: TestContext, theme: Theme) {
    const agentDir = tempAgentDir(t);
    const session = parentSession(t, agentDir);

    session.spawn("aaaa0001", {
        snapshot: { name: "reviewer", title: "Security review", model: "test/model" },
        messages: [userMessage("Review the diff."), assistantMessage("Looking now.")],
        turns: [turn({ report: { status: "done", summary: "ok" } })],
    });

    const { ctx } = fakeCtx({ sessionManager: session.sessionManager, theme });
    const manager = session.manager();
    const inspector = new SubagentInspector(
        { ctx, manager, onSeen: () => undefined },
        () => undefined,
        () => undefined,
        () => ROWS,
    );

    t.after(() => inspector.dispose());

    const left = (line: string): string => line.split("│")[1] ?? "";

    return {
        inspector,
        run: manager.branchRuns()[0]!,
        left,
        lines: (width = WIDTH): string[] => inspector.render(width),
    };
}

test("with Core Theme's tokens the inspector heads with its stage and ink colors", (t) => {
    publish(() => tokens());

    const { lines } = panel(t, fakeTheme());
    const screen = lines().join("\n");

    assert.ok(screen.includes(`${STAGE}Subagents${RESET_FG}`), "header");
    assert.ok(screen.includes(`${INK}Security review${RESET_FG}`), "run title");
});

test("the details view heads its sections in the agent stage color", (t) => {
    publish(() => tokens());

    const { inspector, run } = panel(t, fakeTheme());

    inspector.handleInput("d");

    const screen = inspector.render(WIDTH).join("\n");

    // The details view follows its newest rows, so the usage section is the first one on screen.
    assert.ok(screen.includes(`${STAGE}USAGE${RESET_FG} `), "usage section");

    const rows = detailRows(run, fakeTheme(), 60);

    assert.ok(rows.some((row) => row.startsWith(`${STAGE}RUN${RESET_FG} `)));
});

test("the selected run is painted on Core Theme's active surface", (t) => {
    publish(() => tokens());

    const { inspector, left } = panel(t, fakeTheme());
    const rows = inspector
        .render(WIDTH)
        .slice(BODY_TOP, BODY_TOP + paneGeometry(WIDTH, ROWS).bodyHeight);

    const selected = rows.filter((line) => left(line).includes("›"));

    assert.equal(selected.length, 1);
    assert.ok(left(selected[0]!).startsWith(ACTIVE), selected[0]);
    assert.ok(left(selected[0]!).includes("Security review"), selected[0]);
});

test("without Core Theme the inspector keeps its plain heading and sections", (t) => {
    const { inspector, lines, run } = panel(t, fakeTheme());

    const screen = lines().join("\n");

    assert.match(screen, /Subagents {2}1 on this branch/);
    assert.ok(!screen.includes(STAGE));

    inspector.handleInput("d");

    assert.ok(!inspector.render(WIDTH).join("\n").includes(STAGE));

    const rows = detailRows(run, fakeTheme({ tag: true }), 60);

    assert.ok(rows.some((row) => row.startsWith("<muted:RUN> ")));
});

test("the tokens are looked up per frame, so switching the theme needs no reopen", (t) => {
    const { inspector } = panel(t, fakeTheme());

    assert.ok(!inspector.render(WIDTH).join("\n").includes(`${STAGE}Subagents${RESET_FG}`));

    publish(() => tokens());

    assert.ok(inspector.render(WIDTH).join("\n").includes(`${STAGE}Subagents${RESET_FG}`));

    withdraw();

    assert.ok(!inspector.render(WIDTH).join("\n").includes(`${STAGE}Subagents${RESET_FG}`));
});

test("token styling never changes a rendered row's width", (t) => {
    const plain = panel(t, fakeTheme());
    const plainLines = plain.lines();

    publish(() => tokens());

    const styled = panel(t, fakeTheme());
    const styledLines = styled.lines();

    assert.equal(styledLines.length, plainLines.length);

    for (const [index, line] of styledLines.entries()) {
        assert.equal(visibleWidth(line), visibleWidth(plainLines[index]!), `row ${index}`);
    }
});
