/**
 * How the Lune theme shows this extension's tools.
 *
 * The presenters are pure, so these tests call their hooks by tool name with a context built the way
 * Pi builds it; loading the extension is what registers them for the theme. A foreground `bash` call
 * is pi's own row and must never be presented, because replacing it would replace the standard
 * `$ <command>` look.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { LuneToolPresenterContext } from "@lune_99/pi-lune-extensions-core/theme";
import { lookupToolPresenter } from "@lune_99/pi-lune-extensions-core/theme/host";

import { shellToolPresenters } from "../../src/shell/lune-theme-presenters.ts";
import {
    createFakeContext,
    createTempWorkDir,
    registerExtension,
    removeTempWorkDir,
} from "../harness.ts";

interface PresenterContext {
    readonly args: Record<string, unknown>;
    readonly toolCallId?: string;
    readonly result?: {
        readonly content: readonly { readonly type: string; readonly text?: string }[];
        readonly details?: unknown;
    };
    readonly isPartial?: boolean;
    readonly isError?: boolean;
}

/** The presenters of a session without a long-running foreground call. */
function present() {
    const presenters = shellToolPresenters({ moveKey: "ctrl+b", isLongRunning: () => false });
    const call = (
        tool: keyof typeof presenters,
        hook: "presentHeading" | "presentExpanded",
        context: PresenterContext,
    ) =>
        presenters[tool][hook]!({
            toolName: tool,
            isPartial: false,
            isError: false,
            ...context,
        } as LuneToolPresenterContext);

    return {
        heading: (tool: keyof typeof presenters, context: PresenterContext) =>
            call(tool, "presentHeading", context),
        expanded: (tool: keyof typeof presenters, context: PresenterContext) =>
            call(tool, "presentExpanded", context),
    };
}

describe("bash presenter", () => {
    it("leaves every foreground call to pi's built-in row", () => {
        const presenters = present();
        const foreground: PresenterContext = { args: { command: "npm test" } };

        assert.equal(presenters.heading("bash", foreground), undefined);
        assert.equal(presenters.expanded("bash", foreground), undefined);
        assert.equal(
            presenters.heading("bash", {
                args: { command: "npm test", mode: "foreground" },
                result: { content: [], details: { background: false } },
            }),
            undefined,
            "an explicit foreground mode must not be presented either",
        );
    });

    it("presents a background call with its label, runtime hint and job id", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: {
                command: "npm run build\n  --workspace=core",
                mode: "background",
                label: "build",
            },
            result: {
                content: [{ type: "text", text: "Background shell started with ID call-bg: ..." }],
                details: { shellJobId: "call-bg", background: true },
            },
        };

        assert.deepEqual(presenters.heading("bash", context), {
            stage: "run",
            summary: "build · npm run build --workspace=core",
            detail: "↗ background · /shell",
            detailTone: "muted",
            subjects: [{ id: "call-bg", label: "build" }],
        });
        assert.deepEqual(presenters.expanded("bash", context), {
            blocks: [
                {
                    kind: "meta",
                    items: [
                        { label: "mode", value: "background" },
                        { label: "label", value: "build" },
                        { label: "job", value: "call-bg" },
                    ],
                },
                { kind: "section", title: "command" },
                { kind: "text", text: "npm run build\n  --workspace=core" },
            ],
        });
    });

    it("presents a background call that has no label yet, and one still streaming", () => {
        const presenters = present();
        const started: PresenterContext = {
            args: { command: "sleep 30", mode: "background" },
            result: { content: [], details: { shellJobId: "call-sleep", background: true } },
        };

        assert.deepEqual(presenters.heading("bash", started), {
            stage: "run",
            summary: "sleep 30",
            detail: "↗ background · /shell",
            detailTone: "muted",
            subjects: [{ id: "call-sleep" }],
        });

        // Before the call answers only the args exist; Pi still asks for the row it is drawing.
        const partial: PresenterContext = {
            args: { command: "npm run dev", mode: "background", label: "dev" },
            toolCallId: "call-dev",
            isPartial: true,
        };

        assert.deepEqual(presenters.heading("bash", partial), {
            stage: "run",
            summary: "dev · npm run dev",
            detail: "↗ background · /shell",
            detailTone: "muted",
            // The call's own id is the one its job will take.
            subjects: [{ id: "call-dev", label: "dev" }],
        });
        assert.deepEqual(presenters.expanded("bash", partial), {
            blocks: [
                {
                    kind: "meta",
                    items: [
                        { label: "mode", value: "background" },
                        { label: "label", value: "dev" },
                    ],
                },
                { kind: "section", title: "command" },
                { kind: "text", text: "npm run dev" },
            ],
        });
    });
});

describe("background_shell presenter", () => {
    const jobs = [
        { id: "call-a", command: "npm test", label: "watch", status: "running" },
        { id: "call-b", command: "echo done", status: "completed" },
    ];

    it("summarizes the whole job list by status", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: {},
            result: {
                content: [{ type: "text", text: "call-a: running - npm test" }],
                details: { kind: "background_shell_list", jobs },
            },
        };

        assert.deepEqual(presenters.heading("background_shell", context), {
            stage: "run",
            summary: "all jobs",
            detail: "1 running · 1 completed",
        });
        assert.deepEqual(
            presenters.heading("background_shell", {
                args: { jobs: [] },
                result: { content: [], details: { kind: "background_shell_list", jobs: [] } },
            }),
            {
                stage: "run",
                summary: "all jobs",
                detail: "no jobs",
            },
        );
    });

    it("names the first requested jobs and counts the rest", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: { jobs: [{ jobID: "call-a" }, { jobID: "call-b" }, { jobID: "call-ghost" }] },
            result: {
                content: [{ type: "text", text: "call-a: running - npm test" }],
                details: {
                    kind: "background_shell_inspect",
                    jobs,
                    unknownIds: ["call-ghost"],
                },
            },
        };

        assert.deepEqual(presenters.heading("background_shell", context), {
            stage: "run",
            summary: "watch · echo done +1",
            detail: "1 running · 1 completed · 1 unknown",
            subjects: [
                { id: "call-a", label: "watch", status: "running", detail: "running" },
                { id: "call-b", label: undefined, status: "done", detail: "completed" },
                { id: "call-ghost", label: undefined, status: undefined, detail: undefined },
            ],
        });
    });

    it("falls back to the requested ids while the call is still running", () => {
        const presenters = present();

        assert.deepEqual(
            presenters.heading("background_shell", {
                args: { jobs: [{ jobID: "call-a" }, { jobID: "call-b" }] },
                isPartial: true,
            }),
            {
                stage: "run",
                summary: "call-a · call-b",
                detail: undefined,
                subjects: ["call-a", "call-b"].map((id) => ({
                    id,
                    label: undefined,
                    status: undefined,
                    detail: undefined,
                })),
            },
        );
    });

    it("lists jobs as fields and lifts requested screen output into its own section", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: { jobs: [{ jobID: "call-a", includeOutput: true }, { jobID: "call-b" }] },
            result: {
                content: [{ type: "text", text: "call-a: running - npm test" }],
                details: {
                    kind: "background_shell_inspect",
                    jobs: [{ ...jobs[0]!, output: "line one\nline two" }, jobs[1]!],
                    unknownIds: [],
                },
            },
        };

        assert.deepEqual(presenters.expanded("background_shell", context), {
            blocks: [
                {
                    kind: "meta",
                    items: [
                        { label: "total", value: "2" },
                        { label: "running", value: "1", tone: "warning" },
                    ],
                },
                {
                    kind: "fields",
                    items: [
                        { label: "watch", value: "running · npm test" },
                        { label: "call-b", value: "completed · echo done" },
                    ],
                },
                { kind: "section", title: "output" },
                { kind: "text", text: "watch\nline one\nline two" },
            ],
            fullOutput: {
                title: "background shells · full output",
                text: "watch\nline one\nline two",
            },
        });
    });

    it("has nothing to expand before the call reports its jobs", () => {
        const presenters = present();

        assert.equal(
            presenters.expanded("background_shell", { args: {}, isPartial: true }),
            undefined,
        );
    });
});

describe("kill_background_shell presenter", () => {
    it("presents a killed shell as a run row with its final state", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: { jobID: "call-k" },
            result: {
                content: [{ type: "text", text: "Background shell call-k killed." }],
                details: {
                    kind: "kill_background_shell",
                    status: "killed",
                    jobId: "call-k",
                    command: "npm run dev",
                    label: "server",
                    durationMs: 4200,
                },
            },
        };

        assert.deepEqual(presenters.heading("kill_background_shell", context), {
            stage: "run",
            summary: "server",
            detail: "killed",
            detailTone: "warning",
            subjects: [{ id: "call-k", label: "server", status: "cancelled", detail: "killed" }],
        });
        assert.deepEqual(presenters.expanded("kill_background_shell", context), {
            blocks: [
                {
                    kind: "meta",
                    items: [
                        { label: "job", value: "call-k" },
                        { label: "status", value: "killed" },
                        { label: "label", value: "server" },
                    ],
                },
                { kind: "section", title: "command" },
                { kind: "text", text: "npm run dev" },
            ],
        });
    });

    it("shows a settled shell as not running and keeps its command", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: { jobID: "call-c" },
            result: {
                content: [
                    { type: "text", text: "Background shell call-c is not running: completed" },
                ],
                details: {
                    kind: "kill_background_shell",
                    status: "not-running",
                    jobId: "call-c",
                    command: "echo done\n",
                    previousStatus: "completed",
                },
            },
        };

        assert.deepEqual(presenters.heading("kill_background_shell", context), {
            stage: "run",
            summary: "echo done",
            detail: "not running",
            detailTone: "muted",
            subjects: [{ id: "call-c", label: undefined, status: undefined, detail: undefined }],
        });
        assert.deepEqual(presenters.expanded("kill_background_shell", context), {
            blocks: [
                {
                    kind: "meta",
                    items: [
                        { label: "job", value: "call-c" },
                        { label: "status", value: "not-running" },
                    ],
                },
                { kind: "section", title: "command" },
                { kind: "text", text: "echo done\n" },
            ],
        });
    });

    it("names an unknown id without inventing a command", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: { jobID: "call-ghost" },
            result: {
                content: [{ type: "text", text: "Unknown background shell: call-ghost" }],
                details: { kind: "kill_background_shell", status: "unknown", jobId: "call-ghost" },
            },
        };

        assert.deepEqual(presenters.heading("kill_background_shell", context), {
            stage: "run",
            summary: "call-ghost",
            detail: "unknown",
            detailTone: "muted",
            subjects: [
                { id: "call-ghost", label: undefined, status: undefined, detail: undefined },
            ],
        });
        assert.deepEqual(presenters.expanded("kill_background_shell", context), {
            blocks: [{ kind: "meta", items: [{ label: "job", value: "call-ghost" }] }],
        });
        assert.equal(
            presenters.expanded("kill_background_shell", { args: { jobID: "call-ghost" } }),
            undefined,
            "a call without a result has nothing to expand",
        );
    });
});

describe("presenter registration", () => {
    const TOOLS = ["bash", "background_shell", "kill_background_shell"];

    it("lets the theme find a presenter for each tool from load until the session ends", async () => {
        const workDir = createTempWorkDir("presenters");

        try {
            const host = registerExtension(workDir);

            for (const name of TOOLS) {
                assert.equal(lookupToolPresenter(name)?.version, 1, name);
            }

            await host.emit("session_shutdown", createFakeContext(workDir));

            for (const name of TOOLS) {
                assert.equal(lookupToolPresenter(name), undefined, name);
            }
        } finally {
            removeTempWorkDir(workDir);
        }
    });
});

describe("presenter hardening", () => {
    /** A label as a model can emit it: a close-screen write, a clear, and a line break. */
    const HOSTILE_LABEL = "build\n\x1b]52;c;YWJj\x07\x1b[2Jtail";

    interface ExpandedBlock {
        readonly kind: string;
        readonly items?: readonly unknown[];
        readonly title?: string;
        readonly text?: string;
    }

    it("strips terminal sequences and line breaks from every single-line slot", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: { jobs: [{ jobID: "call-a" }] },
            result: {
                content: [],
                details: {
                    kind: "background_shell_inspect",
                    jobs: [
                        {
                            id: "call-a",
                            command: "npm test",
                            label: HOSTILE_LABEL,
                            status: "running",
                        },
                    ],
                    unknownIds: [],
                },
            },
        };

        assert.deepEqual(presenters.heading("background_shell", context), {
            stage: "run",
            summary: "build tail",
            detail: "1 running",
            subjects: [{ id: "call-a", label: "build tail", status: "running", detail: "running" }],
        });

        const expanded = presenters.expanded("background_shell", context) as {
            blocks: readonly ExpandedBlock[];
        };
        assert.deepEqual(expanded.blocks[1], {
            kind: "fields",
            items: [{ label: "build tail", value: "running · npm test" }],
        });

        assert.equal(
            (expanded.blocks[1] as { items: { label: string }[] }).items[0]!.label.includes("\x1b"),
            false,
            "no escape may survive the field label",
        );
    });

    it("strips a hostile job id used as the row identity", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: { jobs: [{ jobID: "call\x1b[31ma\nb" }] },
            result: {
                content: [],
                details: {
                    kind: "background_shell_inspect",
                    jobs: [{ id: "call\x1b[31ma\nb", command: "", status: "completed" }],
                    unknownIds: [],
                },
            },
        };

        assert.deepEqual(presenters.heading("background_shell", context), {
            stage: "run",
            summary: "calla b",
            detail: "1 completed",
            subjects: [{ id: "calla b", label: undefined, status: "done", detail: "completed" }],
        });
        assert.deepEqual(presenters.expanded("background_shell", context), {
            blocks: [
                { kind: "meta", items: [{ label: "total", value: "1" }] },
                { kind: "fields", items: [{ label: "calla b", value: "completed" }] },
            ],
        });
    });

    it("keeps a failed background call on the theme's own error summary", () => {
        const presenters = present();
        const context: PresenterContext = {
            args: { command: "npm run build", mode: "background", label: "build" },
            isError: true,
            result: {
                content: [{ type: "text", text: "spawn failed" }],
                details: { shellJobId: "call-bg", background: true },
            },
        };

        assert.deepEqual(
            presenters.heading("bash", context),
            {
                stage: "run",
                summary: "build · npm run build",
                subjects: [{ id: "call-bg", label: "build" }],
            },
            "the neutral background hint must give way to the red error summary",
        );

        const failedDetail = (presenters.heading("bash", context) as { detail?: string }).detail;
        assert.equal(failedDetail, undefined);

        // A successful call of the same shape still carries the hint.
        assert.deepEqual(presenters.heading("bash", { ...context, isError: false }), {
            stage: "run",
            summary: "build · npm run build",
            detail: "↗ background · /shell",
            detailTone: "muted",
            subjects: [{ id: "call-bg", label: "build" }],
        });
    });

    it("survives malformed persisted details without throwing", () => {
        const presenters = present();
        const inspectArgs: PresenterContext = { args: { jobs: [{ jobID: "call-a" }] } };

        // A job list of the wrong type, and entries that are not jobs at all.
        for (const jobs of ["bad", [null], [7, "x"], undefined]) {
            const context: PresenterContext = {
                ...inspectArgs,
                result: {
                    content: [],
                    details: { kind: "background_shell_inspect", jobs, unknownIds: "bad" },
                },
            };

            assert.deepEqual(presenters.heading("background_shell", context), {
                stage: "run",
                summary: "call-a",
                detail: "no jobs",
                subjects: [
                    { id: "call-a", label: undefined, status: undefined, detail: undefined },
                ],
            });
            assert.deepEqual(presenters.expanded("background_shell", context), {
                blocks: [
                    { kind: "meta", items: [{ label: "total", value: "0" }] },
                    { kind: "fields", items: [] },
                ],
            });
        }

        // Non-object details, and an unknown kind, present nothing to expand.
        for (const details of [null, 5, "bad", { kind: "something_else" }]) {
            const context: PresenterContext = { args: {}, result: { content: [], details } };
            assert.deepEqual(presenters.heading("background_shell", context), {
                stage: "run",
                summary: "all jobs",
                detail: undefined,
            });
            assert.equal(presenters.expanded("background_shell", context), undefined);
        }

        // A kill answer keeps the id from the call when its details are unusable.
        for (const details of [null, 5, { kind: "kill_background_shell", status: "weird" }]) {
            const context: PresenterContext = {
                args: { jobID: "call-k" },
                result: { content: [], details },
            };
            assert.deepEqual(presenters.heading("kill_background_shell", context), {
                stage: "run",
                summary: "call-k",
                detail: undefined,
                detailTone: "muted",
                subjects: [],
            });
        }
        assert.equal(
            presenters.expanded("kill_background_shell", {
                args: { jobID: "call-k" },
                result: { content: [], details: "bad" },
            }),
            undefined,
        );

        // A background `bash` call still reaches its row when only the details are odd.
        assert.deepEqual(
            presenters.heading("bash", {
                args: { command: "npm test", mode: "background" },
                result: { content: [], details: "bad" },
            }),
            {
                stage: "run",
                summary: "npm test",
                detail: "↗ background · /shell",
                detailTone: "muted",
                subjects: [],
            },
        );
        assert.equal(
            presenters.heading("bash", {
                args: { command: "npm test" },
                result: { content: [], details: { background: "yes" } },
            }),
            undefined,
            "only a real background flag turns a foreground-shaped call into a background row",
        );
    });
});

describe("bash presenter for a call the user moved to the background", () => {
    const moved = (details: Record<string, unknown>): PresenterContext => ({
        args: { command: "npm run dev" },
        result: {
            content: [],
            details: {
                shellJobId: "call-moved",
                background: true,
                movedToBackground: true,
                ...details,
            },
        },
    });

    it("presents it as a background call whose heading detail differs from a plain background call", () => {
        const presenters = present();
        const plain = presenters.heading("bash", {
            args: { command: "npm run dev", mode: "background" },
            result: { content: [], details: { shellJobId: "call-moved", background: true } },
        }) as { summary: string; detail?: string };

        const actual = presenters.heading("bash", moved({})) as {
            summary: string;
            detail?: string;
        };

        assert.equal(actual.summary, plain.summary);
        assert.ok(actual.detail);
        assert.notEqual(actual.detail, plain.detail);
    });

    it("adds the output section and the full output when the call printed something", () => {
        const presenters = present();
        const output = "compiled 12 files";

        const actual = presenters.expanded("bash", moved({ output })) as {
            blocks: { kind: string; text?: string }[];
            fullOutput?: { text: string };
        };

        assert.ok(actual.blocks.some((block) => block.kind === "text" && block.text === output));
        assert.equal(actual.fullOutput?.text, output);
        assert.ok(
            actual.blocks.some((block) => block.kind === "meta"),
            "the job meta stays",
        );
    });

    it("adds neither when nothing was printed", () => {
        const presenters = present();
        const withoutOutput = presenters.expanded("bash", moved({})) as {
            blocks: unknown[];
            fullOutput?: unknown;
        };
        const blank = presenters.expanded("bash", moved({ output: "  \n" })) as {
            blocks: unknown[];
            fullOutput?: unknown;
        };

        assert.equal(withoutOutput.fullOutput, undefined);
        assert.equal(blank.fullOutput, undefined);
        assert.equal(blank.blocks.length, withoutOutput.blocks.length);
    });

    it("keeps the theme's own error summary when the call failed", () => {
        const presenters = present();

        const actual = presenters.heading("bash", { ...moved({}), isError: true }) as {
            detail?: string;
        };

        assert.equal(actual.detail, undefined);
    });
});
