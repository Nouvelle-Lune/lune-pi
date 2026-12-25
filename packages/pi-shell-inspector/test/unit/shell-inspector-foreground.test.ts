/**
 * Foreground rows of the shell inspector.
 *
 * A foreground `bash` call that ran past the hint delay is listed ahead of the background shells.
 * Its pane has no output; the `b` key moves it into a background shell (the job keeps the id, so the
 * selection stays on it) and answers in the footer with a success or a failure notice. Kill, clear
 * and scroll keys do nothing on such a row. The runs use a fake execution backend and mock hint
 * timers; the manager is real.
 */
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it, mock } from "node:test";

import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";

import { ForegroundRuns } from "../../src/shell/foreground-runs.ts";
import { renderFooter } from "../../src/shell/inspector/frame.ts";
import { statusColor } from "../../src/shell/inspector/job-format.ts";
import { formatKeyLabel } from "../../src/shell/key-label.ts";
import { ShellInspector } from "../../src/shell/shell-inspector.ts";
import { ShellManager } from "../../src/shell/shell-manager.ts";
import {
    createFakeBashOperations,
    type FakeBashOperations,
} from "../helpers/fake-bash-operations.ts";

const WIDTH = 110;
const HINT_DELAY_MS = 1_000;
const MOVE_KEY = "ctrl+b";
const SHIFT_UP = "\x1b[1;2A";
const HOME = "\x1b[H";

interface FgCall {
    color: string;
    text: string;
}

function createStubTheme() {
    const fgCalls: FgCall[] = [];
    const theme = {
        fg: (color: string, text: string) => {
            fgCalls.push({ color, text });
            return text;
        },
        bg: (_color: string, text: string) => text,
        bold: (text: string) => text,
    } as unknown as Theme;
    return { theme, fgCalls };
}

describe("shell inspector foreground rows", () => {
    let manager: ShellManager;
    let backend: FakeBashOperations;
    let runs: ForegroundRuns;
    let inspector: ShellInspector;
    let stub: ReturnType<typeof createStubTheme>;

    beforeEach(() => {
        mock.timers.enable({ apis: ["setTimeout"] });
        manager = new ShellManager();
        backend = createFakeBashOperations();
        runs = new ForegroundRuns({
            manager,
            moveKey: MOVE_KEY,
            hintDelayMs: HINT_DELAY_MS,
            operations: backend,
        });
        stub = createStubTheme();
        inspector = new ShellInspector(
            { ui: { theme: stub.theme } } as unknown as ExtensionContext,
            manager,
            () => {},
            () => {},
            () => 40,
            stub.theme,
            runs,
        );
    });

    afterEach(() => {
        inspector.dispose();
        runs.clear();
        manager.clearAllJobs();
        mock.timers.reset();
    });

    /** Begin a foreground run whose process started; long-running once the delay passed. */
    function startForeground(id: string, command: string, options: { long?: boolean } = {}) {
        const handle = runs.begin({ id, command, cwd: "/work" });
        void handle.operations.exec(command, "/work", { onData: () => {} }).catch(() => undefined);
        if (options.long ?? true) mock.timers.tick(HINT_DELAY_MS);
        return handle;
    }

    function startShell(id: string, command: string): void {
        manager.startJob({ id, command, cwd: "/work", controller: new AbortController() });
    }

    function frame() {
        stub.fgCalls.length = 0;
        const lines = inspector.render(WIDTH);
        return { lines, text: lines.join("\n"), fgCalls: [...stub.fgCalls] };
    }

    it("lists a long-running foreground command ahead of the background shells", () => {
        startShell("bg", "background-cmd");
        startForeground("long", "long-cmd");

        const { text } = frame();

        assert.ok(text.includes("long-cmd"));
        assert.ok(text.indexOf("long-cmd") < text.indexOf("background-cmd"));
    });

    it("does not list a foreground command that has not run long enough", () => {
        startForeground("short", "short-cmd", { long: false });

        const { text } = frame();

        assert.equal(text.includes("short-cmd"), false);
    });

    it("selects the foreground row first and shows its details with the move key label", () => {
        startShell("bg", "background-cmd");
        startForeground("fg", "long-cmd");

        const { text } = frame();

        const occurrences = text.split("long-cmd").length - 1;
        assert.ok(occurrences >= 2, "the command shows in the list and in the details pane");
        assert.ok(text.includes(formatKeyLabel(MOVE_KEY)));
    });

    it("counts foreground commands in the header and draws their status in the foreground color", () => {
        startForeground("fg", "long-cmd");

        const { fgCalls } = frame();

        assert.ok(fgCalls.some((call) => call.color === statusColor("foreground")));
        assert.ok(fgCalls.some((call) => call.color === "accent" && /1/.test(call.text)));
    });

    it("shows the foreground key hints in the footer while a foreground row is selected", () => {
        startForeground("fg", "long-cmd");
        const expected = renderFooter(stub.theme, WIDTH - 2, undefined, true).trim();
        const background = renderFooter(stub.theme, WIDTH - 2, undefined, false).trim();

        const { text } = frame();

        assert.notEqual(expected, background);
        assert.ok(text.includes(expected));
    });

    it("moves the command on `b`, keeps the selection on the same id and reports success", () => {
        startForeground("fg", "long-cmd");
        frame();

        inspector.handleInput("b");
        const after = frame();

        const job = manager.getJob("fg");
        assert.ok(job);
        assert.equal(job.status, "running");
        assert.deepEqual(runs.listLong(), []);
        assert.ok(after.fgCalls.some((call) => call.color === "success"));
        const occurrences = after.text.split("long-cmd").length - 1;
        assert.ok(occurrences >= 2, "the selection stays on the moved command: list and details");
    });

    it("reports a failure notice and moves nothing when the move is refused", () => {
        // A job under the same id makes the registry refuse the move.
        startShell("fg", "other-job");
        startForeground("fg", "long-cmd");
        const before = frame();
        const knownAccent = new Set(
            before.fgCalls.filter((c) => c.color === "accent").map((c) => c.text),
        );

        inspector.handleInput("b");
        const after = frame();

        assert.equal(manager.getJob("fg")?.command, "other-job");
        assert.equal(runs.listLong().length, 1);
        assert.equal(
            after.fgCalls.some((call) => call.color === "success"),
            false,
        );
        assert.ok(
            after.fgCalls.some((call) => call.color === "accent" && !knownAccent.has(call.text)),
            "a notice in the failure color replaces the key hints",
        );
    });

    it("ignores kill, clear and scroll keys on a foreground row", () => {
        startShell("bg", "background-cmd");
        startForeground("fg", "long-cmd");
        frame();

        for (const key of ["x", "c", SHIFT_UP, HOME]) inspector.handleInput(key);

        assert.equal(manager.getJob("bg")?.status, "running");
        assert.equal(runs.listLong().length, 1);
        assert.ok(manager.getJob("bg"), "nothing was cleared");
    });

    it("drops the row when the command ends", () => {
        const handle = startForeground("fg", "long-cmd");
        assert.ok(frame().text.includes("long-cmd"));

        handle.end();

        assert.equal(frame().text.includes("long-cmd"), false);
    });

    it("asks for a redraw when the set of long runs changes", () => {
        let renders = 0;
        const own = new ShellInspector(
            { ui: { theme: stub.theme } } as unknown as ExtensionContext,
            manager,
            () => {
                renders++;
            },
            () => {},
            () => 40,
            stub.theme,
            runs,
        );
        try {
            startForeground("fg", "long-cmd", { long: false });
            const before = renders;

            mock.timers.tick(HINT_DELAY_MS);

            assert.ok(renders > before);
        } finally {
            own.dispose();
        }
    });
});
