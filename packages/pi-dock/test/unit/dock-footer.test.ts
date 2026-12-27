import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

import {
    DOCK_STYLES,
    DockFooter,
    replacesFooter,
    type DockFooterInput,
    type DockLayout,
} from "../../src/dock-footer.ts";
import {
    createLayout,
    createRecordingTheme,
    createStatus,
    identityTheme,
    textComponent,
    textSnapshot,
    withGlobal,
} from "../harness.ts";

const HINT_FULL = "←→ select  enter open  esc back";
const HINT_SHORT = "enter open  esc back";
const HINT_MINIMAL = "enter open";

function cells(...ids: string[]): DockFooterInput["entries"] {
    return ids.map((id) => ({ id, snapshot: textSnapshot(id) }));
}

/** Width-agnostic labels: each publishes one column, whatever allocation it is asked for. */
function shortLabels(count: number): DockFooterInput["entries"] {
    return Array.from({ length: count }, (_, index) => ({
        id: `label-${index}`,
        snapshot: { base: { render: () => ["x"], invalidate() {} } },
    }));
}

function input(overrides: Partial<DockFooterInput> = {}): DockFooterInput {
    return {
        entries: cells("shells", "questions"),
        status: createStatus(),
        selectedId: undefined,
        mode: "detail",
        layout: createLayout(),
        ...overrides,
    };
}

function render(width: number, overrides: Partial<DockFooterInput> = {}): string[] {
    return new DockFooter()
        .render(width, identityTheme, input(overrides))
        .map(stripTerminalSequences);
}

const rule = (width: number) => "─".repeat(width);

/** The terminal column of every bar, so a model that does not sit on a statistics bar shows as a missing column. */
function barColumns(row: string): number[] {
    const columns: number[] = [];
    let column = 0;
    for (const char of row) {
        if (char === "│") columns.push(column);
        column += visibleWidth(char);
    }
    return columns;
}

describe("dock footer", () => {
    it("rules off the dock row, the info row and the block", () => {
        const lines = render(80);

        assert.equal(lines.length, 5);
        assert.equal(lines[0], rule(80));
        assert.match(lines[1]!, /^ shells │ questions/);
        assert.equal(lines[2], rule(80), "an unfocused dock draws a plain rule under its cells");
        assert.match(lines[3]!, /…\/project/);
        assert.equal(lines[4], rule(80));
    });

    it("puts the model's divider on a bar of the info row, so the two rows share it", () => {
        // The divider lands on the cache-hit slot, whose bar is drawn once the provider reports cache traffic.
        const [, dockRow, , infoRow] = render(80, {
            status: createStatus({ usage: { cost: 0.12, cacheRead: 3000, cacheHitRate: 50 } }),
        });

        const modelBar = barColumns(dockRow!).at(-1)!;

        assert.equal(visibleWidth(dockRow!), 80);
        assert.match(dockRow!, / │ +claude-test · high$/);
        assert.ok(barColumns(infoRow!).includes(modelBar), `no info row bar at column ${modelBar}`);
    });

    it("ends the model and its speed at the dock edge while keeping its divider on a statistics bar", () => {
        const status = createStatus({
            tokenSpeed: { tokensPerSecond: 55.8, generating: false },
            usage: { input: 1500, output: 20, cost: 0.12 },
        });
        const suffix = "claude-test · high · 55.8 tok/s";

        const [, ruledRow, , infoRow] = render(120, { status });
        const [, boxedRow] = render(120, {
            status,
            layout: createLayout({ style: "boxed" }),
        });

        assert.equal(visibleWidth(ruledRow!), 120);
        assert.ok(ruledRow!.endsWith(suffix), JSON.stringify(ruledRow));
        assert.ok(barColumns(infoRow!).includes(barColumns(ruledRow!).at(-1)!));
        assert.equal(visibleWidth(boxedRow!), 120);
        assert.ok(boxedRow!.endsWith(`${suffix} │`), JSON.stringify(boxedRow));
    });

    it("takes the rightmost bar that leaves room for the whole model", () => {
        const status = createStatus({ autoCompact: true });
        const withProvider = createStatus({ autoCompact: true, showProvider: true });

        const bare = barColumns(render(120, { status })[1]!).at(-1);
        const named = barColumns(render(120, { status: withProvider })[1]!).at(-1);

        // Context and (auto) take 29 columns from the divider prefix, the cost 10 more. The bare
        // model spans 18 and fits the context slot; the provider moves it to the cost slot.
        assert.deepEqual([bare, named], [120 - 29 + 1, 120 - 39 + 1]);
    });

    it("keeps the model where it is as usage arrives", () => {
        const fresh = render(120, { status: createStatus({ autoCompact: true }) })[1];
        const used = render(120, {
            status: createStatus({
                autoCompact: true,
                usage: {
                    input: 1500,
                    output: 20,
                    cacheRead: 3000,
                    cacheWrite: 400,
                    cost: 0.12,
                    cacheHitRate: 50,
                },
            }),
        })[1];

        assert.equal(used, fresh);
    });

    it("drops the provider before it leaves the bars, once the named model fits no bar within half the row", () => {
        // At 80 columns the widest bar within half the row spans 27 columns: the bare model fits, the named one does not.
        const [, dockRow] = render(80, { status: createStatus({ showProvider: true }) });

        assert.match(dockRow!, / │ +claude-test · high$/);
        assert.doesNotMatch(dockRow!, /anthropic/);
    });

    it("names the provider only when Pi names it", () => {
        const withProvider = render(120, { status: createStatus({ showProvider: true }) })[1]!;
        const without = render(120, { status: createStatus({ showProvider: false }) })[1]!;

        assert.match(withProvider, /\(anthropic\) claude-test · high$/);
        assert.doesNotMatch(without, /anthropic/);
    });

    it("drops the provider first when the model does not fit half the row", () => {
        const model = { provider: "anthropic", id: "x".repeat(30), thinking: "high" };

        const [, dockRow] = render(80, { status: createStatus({ showProvider: true, model }) });

        assert.match(dockRow!, new RegExp(` │ ${model.id} · high$`));
        assert.doesNotMatch(dockRow!, /anthropic/);
    });

    it("truncates a model name that cannot fit even without the provider", () => {
        const model = { provider: "anthropic", id: "y".repeat(80), thinking: "high" };

        const [, dockRow] = render(80, { status: createStatus({ model }) });

        assert.equal(visibleWidth(dockRow!), 80);
        assert.match(dockRow!, / │ y+\.\.\.$/, "the cells keep their half of the row");
        assert.match(dockRow!, /^ shells │ questions/);
    });

    it("draws no model below 40 columns, so the cells keep the whole row", () => {
        const narrow = render(39);
        const wide = render(40);

        assert.doesNotMatch(narrow[1]!, /claude-test/);
        assert.match(wide[1]!, /claude-test/);
    });

    it("right-aligns the model alone when there are no cells", () => {
        const lines = render(60, { entries: [] });

        assert.equal(lines.length, 5);
        assert.equal(visibleWidth(lines[1]!), 60);
        assert.match(lines[1]!, /^ +claude-test · high$/);
        assert.doesNotMatch(lines[1]!, /│/);
        assert.equal(lines[2], rule(60));
    });

    it("omits the dock row and the rule under it with neither cells nor model", () => {
        const lines = render(39, { entries: [] });

        assert.equal(lines.length, 3);
        assert.equal(lines[0], rule(39));
        assert.match(
            lines[1]!,
            / 25k\/200k · 12\.3%$/,
            "the context slot keeps its whole reservation",
        );
        assert.doesNotMatch(lines[1]!, /project/, "the directory gives way to the context slot");
        assert.equal(visibleWidth(lines[1]!), 39);
        assert.equal(lines[2], rule(39));
    });

    it("keeps the info row when there is no model at all", () => {
        const lines = render(80, { entries: [], status: createStatus({ model: undefined }) });

        assert.match(lines[1]!, /no-model *$/);
        assert.match(lines[3]!, /…\/project/);
    });

    it("marks only the selected cell and leaves an unfocused dock unmarked", () => {
        const focused = render(80, { selectedId: "questions" })[1]!;
        const unfocused = render(80)[1]!;

        assert.match(
            focused,
            /^ shells │❯questions/,
            "the mark replaces the separator's blank column",
        );
        assert.equal(focused.replace("❯", " "), unfocused, "the mark must not add a column");
        assert.doesNotMatch(unfocused, /❯/, "a blurred dock draws no pointer");
    });

    describe("key hints", () => {
        it("ride the rule under the cells while the dock is focused", () => {
            const lines = render(120, { selectedId: "shells" });

            assert.equal(lines[0], rule(120), "the rule above the cells stays plain");
            assert.match(lines[2]!, new RegExp(`^─+ ${HINT_FULL} ─$`));
            assert.equal(visibleWidth(lines[2]!), 120);
            assert.equal(lines.filter((line) => line.includes("enter open")).length, 1);
        });

        it("never take width from the cells or the model", () => {
            const plain = render(120)[1];
            const focused = render(120, { selectedId: "shells" })[1];

            assert.equal(focused?.replace("❯", " "), plain);
        });

        it("degrade to shorter hints as the rule narrows", () => {
            assert.match(
                render(30, { selectedId: "shells" })[2]!,
                new RegExp(`^─+ ${HINT_SHORT} ─$`),
            );
            assert.match(
                render(20, { selectedId: "shells" })[2]!,
                new RegExp(`^─+ ${HINT_MINIMAL} ─$`),
            );
        });

        it("leave a plain rule when no hint fits", () => {
            assert.equal(render(10, { selectedId: "shells" })[2], rule(10));
        });

        it("are never drawn for an unfocused dock", () => {
            for (const width of [10, 20, 30, 80, 120]) {
                const text = render(width).join("\n");
                assert.doesNotMatch(text, /enter open/, `width ${width}`);
            }
        });

        it("are not drawn when the dock row is absent", () => {
            const lines = render(39, { entries: [], selectedId: "shells" });

            assert.doesNotMatch(lines.join("\n"), /enter open/);
        });
    });

    describe("extension statuses", () => {
        it("follow the info row on their own row before the closing rule", () => {
            const lines = render(80, {
                status: createStatus({ extensionStatuses: ["alpha", "beta"] }),
            });

            assert.equal(lines.length, 6);
            assert.match(lines[3]!, /…\/project/);
            assert.equal(lines[4], " alpha beta");
            assert.equal(lines[5], rule(80));
        });

        it("add no row when there are none", () => {
            assert.equal(render(80).length, 5);
        });

        it("are dropped whole to fit the width and replaced by a count", () => {
            const status = createStatus({ extensionStatuses: ["a-status-that-is-far-too-long"] });

            const lines = render(20, { status });

            assert.ok(lines.every((line) => visibleWidth(line) <= 20));
            assert.match(lines.join("\n"), /\+1/);
            assert.doesNotMatch(lines.join("\n"), /…|a-status/);
        });
    });

    it("renders nothing without width", () => {
        assert.deepEqual(render(0), []);
    });

    it("keeps one scroll window across renders", () => {
        const footer = new DockFooter();
        const entries = cells("item-0", "item-1", "item-2", "item-3", "item-4", "item-5");
        const dockRow = (selectedId: string) =>
            stripTerminalSequences(
                footer.render(39, identityTheme, input({ entries, selectedId }))[1]!,
            );

        assert.match(dockRow("item-5"), /^‹3 {2}item-3 │ item-4 │❯item-5/);

        assert.match(
            dockRow("item-4"),
            /^‹3 {2}item-3 │❯item-4 │ item-5/,
            "selecting inside the window must not scroll it",
        );
    });
});

const WIDE_CELLS = ["中文🙂 shell", "问题🙂", "目标"].map((text, index) => ({
    id: `wide-${index}`,
    snapshot: { base: textComponent(text) },
}));

const WIDE_STATUS = createStatus({
    cwd: "/工作/项目",
    branch: "分支🙂",
    sessionName: "会话🙂",
    model: { provider: "供应商", id: "模型🙂-1", thinking: "high" },
    showProvider: true,
    usage: {
        input: 1500,
        output: 20,
        cacheRead: 3000,
        cacheWrite: 400,
        cost: 1.5,
        cacheHitRate: 50,
    },
    autoCompact: true,
    extensionStatuses: ["状态🙂 ok"],
});

/** Classic draws no statistics, so it is given none, as the controller does. */
function renderStyle(
    style: DockLayout["style"],
    width: number,
    overrides: Partial<DockFooterInput> = {},
    layout: Partial<DockLayout> = {},
): string[] {
    return render(width, {
        layout: createLayout({ style, ...layout }),
        status: replacesFooter(style) ? createStatus({ showProvider: true }) : undefined,
        ...overrides,
    });
}

/** Short cells take only the width they need, so the leftover columns can carry a hint. */
function assertClassicShortLabels(width: number, labels: number, hint: string): void {
    const entries = shortLabels(labels);
    const selectedId = entries[0]!.id;
    const focused = renderStyle("classic", width, { entries, selectedId })[0]!;
    const blurred = renderStyle("classic", width, { entries })[0]!;

    assert.ok(
        visibleWidth(focused) <= width,
        `focused row at ${width}: ${JSON.stringify(focused)}`,
    );
    assert.match(focused, new RegExp(` {3}${hint}$`), "the hint takes the leftover width");
    assert.equal((focused.match(/x/g) ?? []).length, labels, "every label must stay visible");
    assert.doesNotMatch(focused, /[‹›]/, "no label may be scrolled away");
    assert.equal((focused.match(/❯/g) ?? []).length, 1, "one cell carries the pointer");
    assert.equal(
        focused.slice(0, blurred.length).replace("❯", " "),
        blurred,
        "the pointer must not add or move a column",
    );
    assert.equal(focused.indexOf("❯"), focused.indexOf("x") - 1, "the pointer abuts the label");
    assert.equal(visibleWidth(focused), width);
    assert.doesNotMatch(blurred, /❯|enter open/, "a blurred dock draws no pointer or hint");
}

describe("dock footer styles", () => {
    it("takes over Pi's footer for every style except classic", () => {
        const actual = DOCK_STYLES.filter(replacesFooter);

        assert.deepEqual(actual, ["ruled", "boxed", "compact", "minimal"]);
    });

    it("never exceeds the requested width, including with wide characters", () => {
        const footer = new DockFooter();
        const switches = [true, false].flatMap((showModel) =>
            [true, false].flatMap((showWorkspace) =>
                [true, false].map((showUsage) => ({ showModel, showWorkspace, showUsage })),
            ),
        );

        for (const style of DOCK_STYLES) {
            for (const layout of switches) {
                for (const entries of [WIDE_CELLS, []]) {
                    for (const selectedId of [undefined, "wide-2"]) {
                        for (let width = 1; width <= 160; width++) {
                            const lines = footer.render(width, identityTheme, {
                                entries,
                                status: replacesFooter(style) ? WIDE_STATUS : undefined,
                                selectedId,
                                mode: "detail",
                                layout: createLayout({ style, ...layout }),
                            });
                            for (const line of lines) {
                                assert.ok(
                                    visibleWidth(line) <= width,
                                    `${style} ${JSON.stringify(layout)} width ${width} line is wider than the terminal: ${JSON.stringify(line)}`,
                                );
                            }
                        }
                    }
                }
            }
        }
    });

    it("renders nothing without width in every style", () => {
        for (const style of DOCK_STYLES) {
            assert.deepEqual(renderStyle(style, 0), [], style);
        }
    });

    describe("ruled", () => {
        it("lets the rule under the cells close the block when no other row follows", () => {
            const layout = { showWorkspace: false, showUsage: false };

            const unfocused = renderStyle("ruled", 80, {}, layout);
            const focused = renderStyle("ruled", 80, { selectedId: "shells" }, layout);

            assert.equal(unfocused.length, 3);
            assert.equal(unfocused[0], rule(80));
            assert.equal(unfocused[2], rule(80));
            assert.equal(focused.length, 3);
            assert.match(focused[2]!, new RegExp(`^─+ ${HINT_FULL} ─$`));
        });

        it("keeps only the info row between the rules when there are no cells and no model room", () => {
            const lines = renderStyle("ruled", 39, { entries: [] });

            assert.equal(lines.length, 3);
            assert.match(
                lines[1]!,
                / 25k\/200k · 12\.3%$/,
                "the context slot keeps its whole reservation",
            );
            assert.doesNotMatch(
                lines[1]!,
                /project/,
                "the directory gives way to the context slot",
            );
            assert.equal(visibleWidth(lines[1]!), 39);
        });

        it("keeps only the statuses row when nothing else is drawn", () => {
            const lines = renderStyle(
                "ruled",
                30,
                { entries: [], status: createStatus({ extensionStatuses: ["x"] }) },
                { showWorkspace: false, showUsage: false },
            );

            assert.deepEqual(lines, [rule(30), " x", rule(30)]);
        });

        it("renders nothing when nothing is drawable", () => {
            const lines = renderStyle(
                "ruled",
                30,
                { entries: [] },
                { showWorkspace: false, showUsage: false },
            );

            assert.deepEqual(lines, []);
        });
    });

    describe("boxed", () => {
        it("frames every row in a rounded box exactly as wide as the terminal", () => {
            const lines = renderStyle("boxed", 80, {
                status: createStatus({
                    extensionStatuses: ["alpha"],
                    usage: { cost: 0.12, cacheRead: 3000, cacheHitRate: 50 },
                }),
            });

            assert.equal(lines.length, 6);
            assert.match(lines[0]!, /^╭─+╮$/);
            assert.match(lines[1]!, /^│ shells │ questions .* │ +claude-test · high │$/);
            assert.ok(
                barColumns(lines[3]!).includes(barColumns(lines[1]!).at(-2)!),
                "the model bar continues an info row bar",
            );
            assert.match(lines[2]!, /^├─+┤$/);
            assert.match(lines[3]!, /^│ .*\/work\/project.* │$/);
            assert.match(lines[4]!, /^│ alpha +│$/);
            assert.match(lines[5]!, /^╰─+╯$/);
            for (const line of lines) assert.equal(visibleWidth(line), 80, line);
        });

        it("marks the selected cell inside the border", () => {
            const [, dockRow] = renderStyle("boxed", 80, { selectedId: "shells" });

            assert.match(dockRow!, /^│❯shells │ questions/);
        });

        it("draws the key hints on the rule under the cells while focused", () => {
            const unfocused = renderStyle("boxed", 80);
            const focused = renderStyle("boxed", 80, { selectedId: "shells" });

            assert.match(focused[2]!, new RegExp(`^├─+ ${HINT_FULL} ─┤$`));
            assert.equal(unfocused[2], `├${rule(78)}┤`);
        });

        it("draws the key hints on the bottom border when no row follows the cells", () => {
            const layout = { showWorkspace: false, showUsage: false };

            const focused = renderStyle("boxed", 80, { selectedId: "shells" }, layout);
            const unfocused = renderStyle("boxed", 80, {}, layout);

            assert.equal(focused.length, 3);
            assert.match(focused[2]!, new RegExp(`^╰─+ ${HINT_FULL} ─╯$`));
            assert.equal(unfocused[2], `╰${rule(78)}╯`);
        });

        it("degrades the hint as the box narrows", () => {
            assert.match(
                renderStyle("boxed", 34, { selectedId: "shells" })[2]!,
                new RegExp(`^├─+ ${HINT_SHORT} ─┤$`),
            );
            assert.match(
                renderStyle("boxed", 28, { selectedId: "shells" })[2]!,
                new RegExp(`^├─+ ${HINT_SHORT} ─┤$`),
            );
            assert.match(
                renderStyle("boxed", 24, { selectedId: "shells" })[2]!,
                new RegExp(`^├─+ ${HINT_MINIMAL} ─┤$`),
            );
            assert.match(
                renderStyle("boxed", 24, { selectedId: "shells" })[2]!,
                new RegExp(`^├─+ ${HINT_MINIMAL} ─┤$`),
            );
        });

        it("boxes the info row alone when there are no cells", () => {
            const lines = renderStyle("boxed", 30, { entries: [] });

            assert.equal(lines.length, 3);
            assert.match(lines[0]!, /^╭─+╮$/);
            assert.match(lines[1]!, /^│ .* │$/);
            assert.match(lines[2]!, /^╰─+╯$/);
        });

        it("renders nothing when nothing is drawable", () => {
            const lines = renderStyle(
                "boxed",
                30,
                { entries: [] },
                { showWorkspace: false, showUsage: false },
            );

            assert.deepEqual(lines, []);
        });

        it("falls back to the compact style below 24 columns", () => {
            for (const selectedId of [undefined, "shells"]) {
                assert.deepEqual(
                    renderStyle("boxed", 23, { selectedId }),
                    renderStyle("compact", 23, { selectedId }),
                );
            }
            assert.match(renderStyle("boxed", 24)[0]!, /^╭─+╮$/, "24 columns is the narrowest box");
        });
    });

    describe("compact", () => {
        it("draws the cells and the info row without any frame", () => {
            const lines = renderStyle("compact", 120);

            assert.equal(lines.length, 2);
            assert.match(lines[0]!, /^ shells │ questions .* │ +\(anthropic\) claude-test · high$/);
            assert.match(lines[1]!, /\/work\/project/);
            assert.doesNotMatch(lines.join("\n"), /[─╭╰├]/);
        });

        it("adds the statuses row last", () => {
            const lines = renderStyle("compact", 80, {
                status: createStatus({ extensionStatuses: ["alpha"] }),
            });

            assert.equal(lines.length, 3);
            assert.equal(lines[2], " alpha");
        });

        it("shows the key hint in place of the model while focused", () => {
            const focused = renderStyle("compact", 100, { selectedId: "shells" });
            const unfocused = renderStyle("compact", 100);

            assert.match(focused[0]!, new RegExp(`^❯shells.* │ ${HINT_FULL}$`));
            assert.doesNotMatch(focused[0]!, /claude-test/);
            assert.match(unfocused[0]!, /claude-test/);
            assert.doesNotMatch(unfocused[0]!, /enter open/);
        });

        it("degrades the hint to fit half the row", () => {
            assert.match(
                renderStyle("compact", 60, { selectedId: "shells" })[0]!,
                new RegExp(`${HINT_SHORT}$`),
            );
            assert.match(
                renderStyle("compact", 30, { selectedId: "shells" })[0]!,
                new RegExp(`${HINT_MINIMAL}$`),
            );
            assert.doesNotMatch(
                renderStyle("compact", 22, { selectedId: "shells" })[0]!,
                /enter open/,
            );
        });

        it("shows the hint even when the model is hidden", () => {
            const lines = renderStyle(
                "compact",
                100,
                { selectedId: "shells" },
                { showModel: false },
            );

            assert.match(lines[0]!, new RegExp(`${HINT_FULL}$`));
        });

        it("renders nothing when nothing is drawable", () => {
            const lines = renderStyle(
                "compact",
                30,
                { entries: [] },
                { showWorkspace: false, showUsage: false },
            );

            assert.deepEqual(lines, []);
        });
    });

    describe("minimal", () => {
        it("draws one row of cells, model and context use, and no info row", () => {
            const lines = renderStyle("minimal", 100, {
                status: createStatus({ showProvider: false }),
            });

            assert.equal(lines.length, 1);
            assert.match(
                lines[0]!,
                /^ shells │ questions .* │ claude-test · high │ {2}25k\/200k · 12\.3%$/,
            );
            assert.doesNotMatch(lines[0]!, /project/);
        });

        it("adds the statuses row below the dock row", () => {
            const lines = renderStyle("minimal", 100, {
                status: createStatus({ extensionStatuses: ["alpha"] }),
            });

            assert.equal(lines.length, 2);
            assert.equal(lines[1], " alpha");
        });

        it("names the provider when there is room", () => {
            const [row] = renderStyle("minimal", 120);

            assert.match(row!, / │ \(anthropic\) claude-test · high │ {2}25k\/200k · 12\.3%$/);
        });

        it("drops the provider before the context use", () => {
            const [row] = renderStyle("minimal", 70);

            assert.match(row!, / │ claude-test · high │ {2}25k\/200k · 12\.3%$/);
            assert.doesNotMatch(row!, /anthropic/);
        });

        it("drops the speed before the context use", () => {
            const [row] = renderStyle("minimal", 70, {
                status: createStatus({
                    showProvider: false,
                    tokenSpeed: { tokensPerSecond: 55.8, generating: false },
                }),
            });

            assert.match(row!, / │ claude-test · high │ {2}25k\/200k · 12\.3%$/);
            assert.doesNotMatch(row!, /tok\/s/);
        });

        it("shows only the model when usage is hidden", () => {
            const [row] = renderStyle("minimal", 100, {}, { showUsage: false });

            assert.match(row!, /\(anthropic\) claude-test · high$/);
            assert.doesNotMatch(row!, /12\.3%/);
        });

        it("shows only the context use when the model is hidden", () => {
            const [row] = renderStyle("minimal", 100, {}, { showModel: false });

            assert.match(row!, / │ {2}25k\/200k · 12\.3%$/);
            assert.doesNotMatch(row!, /claude-test/);
        });

        it("draws only the cells when both the model and usage are hidden", () => {
            const [row] = renderStyle("minimal", 100, {}, { showModel: false, showUsage: false });

            assert.doesNotMatch(row!, /claude-test|12\.3%/);
            assert.equal(row!.trimEnd(), " shells │ questions");
        });

        it("shows the key hint in place of the model and context while focused", () => {
            const [row] = renderStyle("minimal", 100, { selectedId: "shells" });

            assert.match(row!, new RegExp(`^❯shells.* │ ${HINT_FULL}$`));
            assert.doesNotMatch(row!, /claude-test|12\.3%/);
        });

        it("keeps the right-hand block where it is as the context share grows", () => {
            const rowFor = (percent: number | null) =>
                renderStyle("minimal", 100, {
                    status: createStatus({
                        showProvider: false,
                        context: { tokens: 25_000, percent, window: 256_000 },
                    }),
                })[0]!;
            const columns = (row: string) => {
                const found: number[] = [];
                let column = 0;
                for (const char of row) {
                    if (char === "│") found.push(column);
                    column += visibleWidth(char);
                }
                return found;
            };

            const rows = [9.9, 12.3, 99.95, 100, null].map(rowFor);

            const [first, ...others] = rows.map(columns);
            assert.equal(first!.length, 3, "cells, model and context are separated by bars");
            for (const other of others) assert.deepEqual(other, first);
            assert.deepEqual(
                rows.map((row) => row.slice(-17)),
                [
                    " 25k/256k · 9.9% ",
                    " 25k/256k · 12.3%",
                    " 25k/256k · 100% ",
                    " 25k/256k · 100% ",
                    " 25k/256k · ?    ",
                ],
            );
        });

        it("lets the model claim 60 percent of the row where other styles allow 50", () => {
            const status = createStatus({ showProvider: false });
            const minimalRow = renderStyle("minimal", 40, { status })[0]!;
            const compactRow = renderStyle("compact", 40, { status })[0]!;

            assert.match(minimalRow, / │ claude-test · high$/);
            assert.doesNotMatch(
                compactRow,
                / │ claude-test · high$/,
                "half the row cannot hold the whole model",
            );
            assert.match(compactRow, /claude-test/);
        });
    });

    describe("classic", () => {
        it("draws only the cells, with no frame and no statistics", () => {
            const lines = renderStyle("classic", 80);

            assert.deepEqual(lines, [" shells │ questions"]);
        });

        it("right-aligns the key hint to the full width while focused", () => {
            const lines = renderStyle("classic", 100, { selectedId: "shells" });

            assert.equal(lines.length, 1);
            assert.match(lines[0]!, new RegExp(`^❯shells │ questions +${HINT_FULL}$`));
            assert.equal(visibleWidth(lines[0]!), 100);
        });

        it("moves the mark with the selection and keeps the hint right-aligned", () => {
            const blurred = renderStyle("classic", 80)[0]!;
            const focused = renderStyle("classic", 80, { selectedId: "questions" })[0]!;

            assert.equal(blurred, " shells │ questions", "the cells take only their own width");
            assert.match(
                focused,
                /^ shells │❯questions/,
                "the mark replaces the separator's blank column",
            );
            assert.equal(focused.slice(0, blurred.length).replace("❯", " "), blurred);
            assert.match(focused, new RegExp(` {3}${HINT_FULL}$`), "the hint stays right-aligned");
            assert.equal(visibleWidth(focused), 80);
            assert.deepEqual(
                barColumns(focused),
                barColumns(blurred),
                "focus must not move a cell",
            );
        });

        it("degrades the hint and drops it when it leaves less than a gap of three", () => {
            assert.match(
                renderStyle("classic", 50, { selectedId: "shells" })[0]!,
                new RegExp(`${HINT_SHORT}$`),
            );
            assert.match(
                renderStyle("classic", 40, { selectedId: "shells" })[0]!,
                new RegExp(`${HINT_MINIMAL}$`),
            );
            assert.doesNotMatch(
                renderStyle("classic", 30, { selectedId: "shells" })[0]!,
                /enter open/,
            );
        });

        it("adds the short hint to two short labels at 34 columns", () => {
            assertClassicShortLabels(34, 2, HINT_SHORT);
        });

        it("adds the short hint to three short labels at 40 columns", () => {
            assertClassicShortLabels(40, 3, HINT_SHORT);
        });

        it("adds the full hint to six short labels at 80 columns", () => {
            assertClassicShortLabels(80, 6, HINT_FULL);
        });

        it("never draws a hint for an unfocused dock", () => {
            assert.doesNotMatch(renderStyle("classic", 100)[0]!, /enter open/);
        });

        it("ignores the model, directory and usage switches", () => {
            const hidden = renderStyle(
                "classic",
                80,
                {},
                { showModel: false, showWorkspace: false, showUsage: false },
            );

            assert.deepEqual(hidden, renderStyle("classic", 80));
        });

        it("renders nothing without cells", () => {
            assert.deepEqual(renderStyle("classic", 80, { entries: [] }), []);
        });
    });

    describe("display switches", () => {
        it("hide the model beside the cells", () => {
            const [, dockRow] = renderStyle("ruled", 80, {}, { showModel: false });

            assert.doesNotMatch(dockRow!, /claude-test/);
            assert.match(dockRow!, /^ shells │ questions +$/);
        });

        it("omit the dock row when there are neither cells nor a model to show", () => {
            const lines = renderStyle("ruled", 80, { entries: [] }, { showModel: false });

            assert.equal(lines.length, 3);
            assert.match(lines[1]!, /…\/project/);
        });

        it("hide the directory but keep the statistics right-aligned", () => {
            const lines = renderStyle("ruled", 80, {}, { showWorkspace: false });

            assert.doesNotMatch(lines.join("\n"), /project/);
            assert.match(lines[3]!, /^ + 25k\/200k · 12\.3%$/);
            assert.equal(visibleWidth(lines[3]!), 80);
        });

        it("hide the statistics but keep the directory", () => {
            const lines = renderStyle("ruled", 80, {}, { showUsage: false });

            assert.match(lines[3]!, /^ \S {2}\/work\/project {2}\S \(main\) *$/);
            assert.doesNotMatch(lines.join("\n"), /12\.3%/);
        });

        it("omit the info row when both are hidden", () => {
            const lines = renderStyle("ruled", 80, {}, { showWorkspace: false, showUsage: false });

            assert.equal(lines.length, 3);
            assert.doesNotMatch(lines.join("\n"), /project|12\.3%/);
        });
    });
});

describe("dock key hint caps", () => {
    // Zero-width escapes: each color name gets its own code, so roles read back from the raw row.
    const FG: Record<string, string> = { text: "\x1b[31m", muted: "\x1b[32m" };
    const BG: Record<string, string> = { userMessageBg: "\x1b[41m" };
    const ANY_BG = /\x1b\[4\dm/;
    const markedTheme = {
        fg: (color: string, text: string) => `${FG[color] ?? "\x1b[37m"}${text}\x1b[39m`,
        bg: (color: string, text: string) => `${BG[color] ?? "\x1b[47m"}${text}\x1b[49m`,
        bold: (text: string) => text,
        style: (text: string) => text,
    } as unknown as typeof identityTheme;
    const cap = (key: string, action: string) =>
        `${FG.text}${key}\x1b[39m ${FG.muted}${action}\x1b[39m`;

    const classicRow = (width: number) =>
        new DockFooter().render(
            width,
            markedTheme,
            input({
                entries: shortLabels(2),
                selectedId: "label-0",
                layout: createLayout({ style: "classic" }),
            }),
        )[0]!;

    it("draws each key as unpadded body text with no background and its action in muted", () => {
        const row = classicRow(100);
        const hint = row.slice(row.indexOf(cap("←→", "select")));

        assert.ok(row.includes(cap("←→", "select")), JSON.stringify(row));
        assert.ok(row.includes(cap("enter", "open")), JSON.stringify(row));
        assert.ok(row.includes(cap("esc", "back")), JSON.stringify(row));
        assert.doesNotMatch(hint, ANY_BG, "the key hint paints no background");
    });

    it("chooses the richest hint that fits and drops whole hints as the rule narrows", () => {
        const plainRow = (width: number) => stripTerminalSequences(classicRow(width));

        assert.ok(plainRow(100).endsWith(HINT_FULL));
        assert.ok(plainRow(30).endsWith(HINT_SHORT));
        const narrowest = plainRow(22);
        assert.ok(narrowest.endsWith(HINT_MINIMAL), narrowest);
        assert.ok(!narrowest.includes("back"));
    });

    it("does not draw the hint at all when the dock has no focus", () => {
        const row = new DockFooter().render(
            100,
            markedTheme,
            input({ layout: createLayout({ style: "classic" }) }),
        )[0]!;

        assert.ok(!row.includes("enter"));
    });

    it("draws cell separators and ruled borders in borderMuted", () => {
        const fgRequests: { color: string; text: string }[] = [];
        const recordingTheme = {
            fg: (color: string, text: string) => {
                fgRequests.push({ color, text });
                return text;
            },
            bg: (_color: string, text: string) => text,
            bold: (text: string) => text,
            style: (text: string) => text,
        } as unknown as typeof identityTheme;

        new DockFooter().render(
            100,
            recordingTheme,
            input({
                entries: shortLabels(2),
                status: createStatus(),
                layout: createLayout({ style: "ruled" }),
            }),
        );

        const bars = fgRequests.filter((r) => r.text === " │ ").map((r) => r.color);
        const rules = fgRequests.filter((r) => /^─+$/.test(r.text)).map((r) => r.color);
        assert.ok(bars.length > 0 && bars.every((c) => c === "borderMuted"), String(bars));
        assert.ok(rules.length > 0 && rules.every((c) => c === "borderMuted"), String(rules));
    });
});

describe("attached composer deck", () => {
    const COMPOSER_FRAME_SYMBOL = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");

    function withComposerFrame(value: unknown, run: () => void): void {
        const globals = globalThis as Record<symbol, unknown>;
        const hadOwn = Object.prototype.hasOwnProperty.call(globals, COMPOSER_FRAME_SYMBOL);
        const previous = globals[COMPOSER_FRAME_SYMBOL];
        if (value === undefined) delete globals[COMPOSER_FRAME_SYMBOL];
        else globals[COMPOSER_FRAME_SYMBOL] = value;
        try {
            run();
        } finally {
            if (hadOwn) globals[COMPOSER_FRAME_SYMBOL] = previous;
            else delete globals[COMPOSER_FRAME_SYMBOL];
        }
    }

    it("renders boxed as the unified lower deck with dock row, telemetry tray, and unbroken ╰───╯ across widths", () => {
        withComposerFrame({ version: 1, active: true }, () => {
            for (const width of [120, 80, 48, 24]) {
                const lines = new DockFooter().render(
                    width,
                    identityTheme,
                    input({
                        layout: createLayout({ style: "boxed" }),
                        status: createStatus({ sessionName: "deck" }),
                    }),
                );

                assert.equal(lines.length, 3, `boxed at width ${width}`);
                for (const line of lines) {
                    assert.equal(visibleWidth(line), width, `width ${width}: "${line}"`);
                }
                assert.match(lines[0]!, /^ │ .* │ $/);
                if (width >= 80) assert.ok(lines[0]!.includes("shells │ questions"));
                else assert.ok(lines[0]!.includes("shells"));
                if (width >= 48) {
                    assert.ok(lines[0]!.includes("claude-test · high │ "));
                    assert.doesNotMatch(lines[0]!, /│ +claude-test · high/);
                }
                assert.match(lines[1]!, /^ │ .*25k\/200k · 12\.3% │ $/);
                assert.equal(lines[2], ` ╰${"─".repeat(width - 4)}╯ `);
            }
        });
    });

    it("colors outer border with frame.borderColor (or theme border), paints telemetry tray with userMessageBg, and forwards renderHintRule color", () => {
        const FG: Record<string, string> = {
            border: "\x1b[38;5;1m",
            borderMuted: "\x1b[38;5;2m",
            text: "\x1b[38;5;3m",
            muted: "\x1b[38;5;4m",
            dim: "\x1b[38;5;5m",
        };
        const BG: Record<string, string> = { userMessageBg: "\x1b[48;5;236m" };
        const tagTheme = {
            ...identityTheme,
            fg: (color: string, text: string) => `${FG[color] ?? ""}${text}\x1b[39m`,
            bg: (color: string, text: string) => `${BG[color] ?? ""}${text}\x1b[49m`,
        } as unknown as typeof identityTheme;

        const customBorder = (text: string) => `\x1b[38;5;9m${text}\x1b[39m`;
        withComposerFrame({ version: 1, active: true, borderColor: customBorder }, () => {
            const footer = new DockFooter();
            const deck = footer.render(
                80,
                tagTheme,
                input({ layout: createLayout({ style: "boxed" }) }),
            );
            assert.equal(deck.length, 3);
            assert.doesNotMatch(stripTerminalSequences(deck.join("\n")), /[├┤]/);
            assert.ok(deck[0]!.startsWith(" \x1b[38;5;9m│\x1b[39m "));
            assert.ok(deck[0]!.endsWith(" \x1b[38;5;9m│\x1b[39m "));
            assert.ok(deck[1]!.includes(BG.userMessageBg!));
            assert.equal(
                deck[2],
                ` \x1b[38;5;9m╰\x1b[39m\x1b[38;5;9m${"─".repeat(76)}\x1b[39m\x1b[38;5;9m╯\x1b[39m `,
            );
        });

        withComposerFrame({ version: 1, active: true }, () => {
            const footer = new DockFooter();
            const deck = footer.render(
                80,
                tagTheme,
                input({ layout: createLayout({ style: "boxed" }) }),
            );
            assert.ok(deck[0]!.startsWith(` ${FG.border}│\x1b[39m `));
            assert.equal(
                deck[2],
                ` ${FG.border}╰\x1b[39m${FG.border}${"─".repeat(76)}\x1b[39m${FG.border}╯\x1b[39m `,
            );

            const defaultHint = footer.renderHintRule(76, tagTheme);
            assert.ok(defaultHint.startsWith(FG.borderMuted!));
            assert.match(
                stripTerminalSequences(defaultHint),
                /^─+ ←→ select {2}enter open {2}esc back ─$/,
            );
            assert.equal(visibleWidth(defaultHint), 76);

            const customHint = footer.renderHintRule(20, tagTheme, customBorder);
            assert.ok(customHint.startsWith("\x1b[38;5;9m─"));
            assert.match(stripTerminalSequences(customHint), /^─+ enter open ─$/);
            assert.equal(visibleWidth(customHint), 20);
        });
    });

    it("frames extension statuses inside │...│ and omits the telemetry tray when info is hidden", () => {
        withComposerFrame({ version: 1, active: true }, () => {
            const fourRows = new DockFooter().render(
                80,
                identityTheme,
                input({
                    status: createStatus({ extensionStatuses: ["lint ok", "mcp ready"] }),
                    layout: createLayout({ style: "boxed" }),
                }),
            );
            assert.equal(fourRows.length, 4);
            assert.match(fourRows[0]!, /^ │ {2}shells │ questions/);
            assert.match(fourRows[1]!, /^ │ lint ok mcp ready +│ $/);
            assert.match(fourRows[2]!, /^ │ .*25k\/200k · 12\.3% │ $/);
            assert.equal(fourRows[3], ` ╰${"─".repeat(76)}╯ `);

            const twoRows = new DockFooter().render(
                80,
                identityTheme,
                input({
                    entries: [],
                    status: createStatus({ extensionStatuses: ["lint ok", "mcp ready"] }),
                    layout: createLayout({
                        style: "boxed",
                        showModel: false,
                        showWorkspace: false,
                        showUsage: false,
                    }),
                }),
            );
            assert.equal(twoRows.length, 2);
            assert.match(twoRows[0]!, /^ │ lint ok mcp ready +│ $/);
            assert.equal(twoRows[1], ` ╰${"─".repeat(76)}╯ `);
            for (const line of twoRows) assert.equal(visibleWidth(line), 80);
        });
    });

    it("has ruled skip only its top rule beneath an active composer frame, and honors attached: false", () => {
        withComposerFrame({ version: 1, active: true }, () => {
            const ruled = new DockFooter().render(
                80,
                identityTheme,
                input({ layout: createLayout({ style: "ruled" }) }),
            );
            assert.equal(ruled.length, 4, "dock row, divider rule, info row, bottom rule");
            assert.match(ruled[0]!, /^ shells │ questions/);
            assert.equal(ruled[1], "─".repeat(80));
            assert.match(ruled[2]!, /25k\/200k/);
            assert.equal(ruled[3], "─".repeat(80));

            const emptyRuled = new DockFooter().render(
                80,
                identityTheme,
                input({
                    entries: [],
                    status: createStatus({ extensionStatuses: [] }),
                    layout: createLayout({
                        style: "ruled",
                        showModel: false,
                        showWorkspace: false,
                        showUsage: false,
                    }),
                }),
            );
            assert.deepEqual(emptyRuled, []);

            const unattachedBoxed = new DockFooter().render(
                80,
                identityTheme,
                input({ layout: createLayout({ style: "boxed" }), attached: false }),
            );
            assert.match(unattachedBoxed[0]!, /^╭─+╮$/);

            const unattachedRuled = new DockFooter().render(
                80,
                identityTheme,
                input({ layout: createLayout({ style: "ruled" }), attached: false }),
            );
            assert.equal(unattachedRuled[0], "─".repeat(80));
            assert.equal(unattachedRuled.length, 5);
        });
    });

    it("keeps compact, minimal, classic, narrow < 24, and inactive composer hosts standalone", () => {
        withComposerFrame({ version: 1, active: true }, () => {
            for (const style of ["compact", "minimal", "classic"] as const) {
                const lines = new DockFooter().render(
                    80,
                    identityTheme,
                    input({ layout: createLayout({ style }) }),
                );
                assert.doesNotMatch(lines.join("\n"), /[├╰]/, `${style} must remain standalone`);
            }

            const narrowRuled = new DockFooter().render(
                23,
                identityTheme,
                input({ layout: createLayout({ style: "ruled" }) }),
            );
            assert.match(narrowRuled[0]!, /^ shells 1›/);

            const narrowBoxed = new DockFooter().render(
                23,
                identityTheme,
                input({ layout: createLayout({ style: "boxed" }) }),
            );
            assert.doesNotMatch(narrowBoxed.join("\n"), /[├╰╭]/);
        });

        for (const frame of [
            undefined,
            { version: 1, active: false },
            { version: 2, active: true },
        ]) {
            withComposerFrame(frame, () => {
                const ruled = new DockFooter().render(
                    80,
                    identityTheme,
                    input({ layout: createLayout({ style: "ruled" }) }),
                );
                assert.equal(ruled[0], "─".repeat(80));
                assert.doesNotMatch(ruled.join("\n"), /[├╰]/);

                const boxed = new DockFooter().render(
                    80,
                    identityTheme,
                    input({ layout: createLayout({ style: "boxed" }) }),
                );
                assert.match(boxed[0]!, /^╭─+╮$/);
            });
        }
    });
});

describe("a footer used frame after frame", () => {
    const COMPOSER_FRAME = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");
    const THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");
    const frame = { version: 1, active: true };

    function inFrame<T>(attached: boolean, run: () => T): T {
        return withGlobal(COMPOSER_FRAME, attached ? frame : undefined, run);
    }

    /** Every way to draw the footer: each style, and the deck attached to the input box. */
    const PLACEMENTS = [
        ...DOCK_STYLES.map((style) => ({ style, attached: false })),
        { style: "boxed" as const, attached: true },
    ];

    it("draws what a new footer draws for the same input, whatever came before", () => {
        const footer = new DockFooter();
        const usage = { input: 1500, output: 20, cost: 0.12, cacheRead: 3000, cacheHitRate: 50 };
        const model = { provider: "openai", id: "other-model", thinking: "low" };
        const step = (
            label: string,
            overrides: Partial<DockFooterInput> = {},
            width = 100,
            attached = false,
        ) => {
            const given = input(overrides);
            inFrame(attached, () => {
                const actual = footer.render(width, identityTheme, given);
                const expected = new DockFooter().render(width, identityTheme, given);
                assert.deepEqual(actual, expected, label);
            });
        };

        for (const { style, attached } of PLACEMENTS) {
            const layout = createLayout({ style });
            const at = `${style}${attached ? " attached" : ""}`;
            const on = (
                label: string,
                overrides: Partial<DockFooterInput> = {},
                width = 100,
            ): void => step(`${at}: ${label}`, { layout, ...overrides }, width, attached);

            on("first frame");
            on("equal status in a new object", { status: createStatus() });
            on("changed usage", { status: createStatus({ usage }) });
            on("another model", { status: createStatus({ usage, model }) });
            on("extension statuses", { status: createStatus({ extensionStatuses: ["alpha"] }) });
            on("other extension statuses", {
                status: createStatus({ extensionStatuses: ["beta"] }),
            });
            on("no status", { status: undefined });
            on("status again", { status: createStatus({ extensionStatuses: ["beta"] }) });
            on("narrower", {}, 60);
            on("too narrow for a model", {}, 30);
            on("wide again");
            for (const part of ["showModel", "showWorkspace", "showUsage"] as const) {
                on(`${part} off`, { layout: createLayout({ style, [part]: false }) });
                on(`${part} on`, { layout: createLayout({ style }) });
            }
            on("focused", { selectedId: "shells" });
            on("focus moved", { selectedId: "questions" });
            on("focus off");
            on("back to an earlier input", { status: createStatus({ usage }) });
        }

        // Another placement follows directly, at one width and with one status.
        for (const { style, attached } of [...PLACEMENTS, ...[...PLACEMENTS].reverse()]) {
            for (const selectedId of [undefined, "shells"]) {
                const layout = createLayout({ style });
                const label = `switch to ${style}, attached ${attached}, focus ${selectedId}`;
                step(label, { layout, selectedId }, 100, attached);
            }
        }
        const boxed = createLayout({ style: "boxed" });
        for (const attached of [false, true, false, true])
            step(`frame attached ${attached}`, { layout: boxed }, 100, attached);
    });

    it("does not draw the statistics, model or statuses again while the status says the same", () => {
        // The long status never fits, so the status row asks the theme to color its "+2" count.
        const extensionStatuses = ["x".repeat(200), "ok"];
        const parts = {
            model: /· high/,
            directory: /project/,
            context: /200k/,
            statuses: /^\+2$/,
        };
        for (const { style, attached } of PLACEMENTS.filter((p) => p.style !== "classic")) {
            const at = `${style}${attached ? " attached" : ""}`;
            const footer = new DockFooter();
            const recording = createRecordingTheme();
            const layout = createLayout({ style });
            const drawFrame = (branch: string) =>
                inFrame(attached, () =>
                    footer.render(
                        100,
                        recording.theme,
                        input({
                            layout,
                            status: createStatus({ branch, extensionStatuses }),
                        }),
                    ),
                );
            const counts = () =>
                Object.fromEntries(
                    Object.entries(parts).map(([name, pattern]) => [
                        name,
                        recording.requestsFor(pattern),
                    ]),
                );

            drawFrame("main");
            const first = counts();
            drawFrame("main");
            drawFrame("main");
            const repeated = counts();
            drawFrame("other");
            const changed = counts();

            assert.deepEqual(repeated, first, at);
            for (const name of Object.keys(parts)) {
                // Minimal has no info row, so no directory.
                if (style === "minimal" && name === "directory") continue;
                assert.ok(first[name]! > 0, `${at}: ${name} is observed`);
                assert.ok(changed[name]! > first[name]!, `${at}: ${name} follows a new status`);
            }
        }
    });

    it("draws with the new colors once the theme's colors are exchanged", () => {
        const theme = {
            colors: { code: 31 },
            fg: (_color: string, text: string) => `\x1b[${theme.colors.code}m${text}\x1b[39m`,
            bg: (_color: string, text: string) => `\x1b[${theme.colors.code + 10}m${text}\x1b[49m`,
            bold: (text: string) => text,
            style: (text: string) => text,
        };
        const piTheme = theme as unknown as Theme;
        const status = createStatus({ extensionStatuses: ["x".repeat(200)] });

        for (const { style, attached } of PLACEMENTS) {
            for (const selectedId of [undefined, "shells"]) {
                const at = `${style}, attached ${attached}, focus ${selectedId}`;
                const given = input({ layout: createLayout({ style }), status, selectedId });
                const footer = new DockFooter();
                inFrame(attached, () => {
                    theme.colors = { code: 31 };
                    const before = footer.render(100, piTheme, given);
                    theme.colors = { code: 32 };
                    const actual = footer.render(100, piTheme, given);
                    const expected = new DockFooter().render(100, piTheme, given);

                    assert.notDeepEqual(actual, before, at);
                    assert.deepEqual(actual, expected, at);
                });
            }
        }
    });

    it("repaints the attached tray when the theme's renderer comes, is exchanged or goes", () => {
        const renderer = (code: number) => ({
            version: 1,
            tokens: () => ({ paintRow: (line: string) => `\x1b[48;5;${code}m${line}\x1b[49m` }),
        });
        const footer = new DockFooter();
        const given = input({ layout: createLayout({ style: "boxed" }) });
        const trays: string[] = [];

        for (const published of [undefined, renderer(1), renderer(2), undefined]) {
            inFrame(true, () =>
                withGlobal(THEME_RENDERER, published, () => {
                    const actual = footer.render(100, identityTheme, given);
                    const expected = new DockFooter().render(100, identityTheme, given);
                    assert.deepEqual(actual, expected);
                    trays.push(actual[1]!);
                }),
            );
        }

        assert.match(trays[1]!, /\x1b\[48;5;1m/);
        assert.match(trays[2]!, /\x1b\[48;5;2m/);
        assert.doesNotMatch(trays[3]!, /\x1b\[48;5;/);
    });

    it("asks every visible cell to render on every frame", () => {
        for (const { style, attached } of PLACEMENTS) {
            const at = `${style}${attached ? " attached" : ""}`;
            const asked = [0, 0];
            const texts = ["one", "two"];
            const entries = texts.map((_, index) => ({
                id: `cell-${index}`,
                snapshot: {
                    base: {
                        render: () => {
                            asked[index]!++;
                            return [texts[index]!];
                        },
                        invalidate() {},
                    },
                },
            }));
            const footer = new DockFooter();
            const given = input({ entries, layout: createLayout({ style }) });
            const drawFrame = () =>
                inFrame(attached, () =>
                    footer.render(100, identityTheme, given).map(stripTerminalSequences).join("\n"),
                );
            drawFrame();

            for (const word of ["red", "tan"]) {
                const before = [...asked];
                texts[0] = word;
                const actual = drawFrame();

                assert.ok(asked[0]! > before[0]!, `${at}: first cell was asked`);
                assert.ok(asked[1]! > before[1]!, `${at}: unchanged cell was asked`);
                assert.match(actual, new RegExp(`${word}.*two`), at);
            }
        }
    });
});
