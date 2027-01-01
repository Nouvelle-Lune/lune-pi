/**
 * Registration contract of pi-shell-inspector.
 *
 * The extension replaces pi's built-in `bash` tool by registering another definition under the same
 * name, registers `background_shell` for reading the jobs that wrapper starts, and registers
 * `kill_background_shell` as the separate stop path for exactly one of those jobs. These tests
 * assert what pi receives at load time: the three tool definitions, the built-in constrained
 * sampling plus the wrapper's own description, optional `mode` parameter and prompt metadata,
 * `background_shell`'s jobs schema, `kill_background_shell`'s jobID schema, Pi's actual JSON-schema
 * validation, and the renderer contract - pi's `withBuiltInRenderers` only fills renderers a definition does not
 * supply, so the wrapper supplies its own: foreground rows delegate to the built-in bash renderers,
 * background rows render empty. Execution behaviour is covered by
 * `test/integration/bash-delegation.test.ts` (foreground),
 * `test/integration/background-bash.test.ts` (background mode),
 * `test/integration/background-shell-tool.test.ts` (inspection) and
 * `test/integration/kill-background-shell-tool.test.ts` (kill).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { validateToolArguments } from "@earendil-works/pi-ai";
import { initTheme, keyHint, keyText, type Theme } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { Value } from "typebox/value";

import {
    createBuiltInBash,
    createBuiltInBashDefinition,
    createTempWorkDir,
    loadRegisteredTool,
    registerExtension,
    removeTempWorkDir,
    type BashToolDefinition,
} from "../harness.ts";

/** Width the renderer rows are measured at; wide enough that the built-in `$ <command>` row never wraps. */
const RENDER_WIDTH = 120;

/**
 * Theme argument handed to the renderers.
 *
 * The built-in shell renderers colour through pi's module-level theme (initialized by `initTheme`)
 * and ignore this argument, so a stand-in is enough to compare the wrapper's delegation with the
 * built-in renderers without re-implementing styling.
 */
const theme = {} as Theme;

/** Renderer context type pi passes to a definition's renderers; the package does not export it. */
type RenderContext = Parameters<NonNullable<BashToolDefinition["renderCall"]>>[2];

/** Keybinding helpers Pi 1.5 render contexts carry; spread keeps the fixture valid on Pi 1.3. */
const keybindingHints = { keyText, keyHint };

/** Renderer context of one tool row, with execution not started so the built-in renderers stay timer-free. */
function createRenderContext(args: Record<string, unknown>, workDir: string): RenderContext {
    return {
        args,
        toolCallId: "call-render",
        durationMs: undefined,
        outputPad: 1,
        invalidate: () => {},
        lastComponent: undefined,
        state: { startedAt: undefined, endedAt: undefined, interval: undefined },
        cwd: workDir,
        executionStarted: false,
        argsComplete: true,
        isPartial: false,
        expanded: false,
        showImages: false,
        isError: false,
        ...keybindingHints,
    };
}

/** Join rendered lines and drop SGR sequences, so content assertions survive any palette. */
function plainText(lines: readonly string[]): string {
    return lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
}

/** Parse arguments through Pi's own tool-call validator, not only the raw JSON schema. */
function piValidate(
    tool: BashToolDefinition,
    args: Record<string, unknown>,
): Record<string, unknown> {
    return validateToolArguments(
        { name: tool.name ?? "", description: tool.description ?? "", parameters: tool.parameters },
        {
            type: "toolCall",
            id: "call-validate",
            name: tool.name ?? "",
            arguments: args as never,
        },
    ) as Record<string, unknown>;
}

/** Return the validation error Pi reports, failing the test if the arguments were accepted. */
function piValidationError(tool: BashToolDefinition, args: Record<string, unknown>): string {
    try {
        piValidate(tool, args);
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
    assert.fail(`expected Pi validation to reject ${JSON.stringify(args)}`);
}

/** Follow Pi's tool-call path: prepareArguments first, then validateToolArguments. */
function piPrepareAndValidate(
    tool: BashToolDefinition,
    args: Record<string, unknown>,
): Record<string, unknown> {
    const prepared = tool.prepareArguments
        ? tool.prepareArguments(structuredClone(args))
        : structuredClone(args);
    return piValidate(tool, prepared as Record<string, unknown>);
}

/** Catch either preparation or validation failure, without the echoed argument JSON. */
function piPrepareDiagnostic(tool: BashToolDefinition, args: Record<string, unknown>): string {
    try {
        piPrepareAndValidate(tool, args);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return (message.split("Received arguments:")[0] ?? message).trim();
    }
    assert.fail(`expected Pi to reject ${JSON.stringify(args)}`);
}

describe("pi-shell-inspector registration", () => {
    let workDir: string;
    let tool: BashToolDefinition;

    before(() => {
        workDir = createTempWorkDir("registration");
        // The built-in shell renderers resolve their colours from pi's module-level theme.
        initTheme();
        const host = registerExtension(workDir);
        const registeredTool = host.registeredTools.find((entry) => entry.name === "bash");
        assert.ok(registeredTool, "expected the extension to register a bash tool");
        tool = registeredTool;
    });

    after(() => {
        removeTempWorkDir(workDir);
    });

    it("registers the bash wrapper, the background_shell inspector and the kill_background_shell tool", () => {
        // Contract: the wrapper replaces the built-in tool under the same name, so pi uses it
        // instead of the built-in one, `background_shell` reads the jobs that wrapper starts, and
        // `kill_background_shell` stops exactly one of those jobs. All three come from one
        // extension because they share the shell manager of the load. The wrapper owns its
        // description rather than inheriting the built-in tail-only claim.
        const registered = registerExtension(workDir).registeredTools;
        assert.deepEqual(
            registered.map((entry) => entry.name),
            ["bash", "background_shell", "kill_background_shell"],
            "the extension must register the bash wrapper, the background_shell inspector and the kill tool",
        );

        const registeredTool = registered.find((entry) => entry.name === "bash");
        assert.ok(
            registeredTool,
            `expected the bash wrapper, got ${registered.map((entry) => entry.name).join(", ") || "no registered tools"}`,
        );
        const builtIn = createBuiltInBash(workDir);

        assert.equal(registeredTool.label, "bash", "the wrapper must keep the built-in label");
        const description = registeredTool.description ?? "";
        assert.doesNotMatch(
            description,
            /truncated to (?:the )?last\b/i,
            `the description must no longer promise only the tail of the output: ${description}`,
        );
        assert.match(
            description,
            /(?:start|beginning|head|first)[\s\S]*(?:end|tail|last)|(?:end|tail|last)[\s\S]*(?:start|beginning|head|first)/i,
            `the description must state that long logs keep both ends: ${description}`,
        );
        assert.match(
            description,
            /Background mode runs the command asynchronously and returns immediately/,
            "the wrapper must document its own background mode",
        );

        // The wrapper must advertise its own background mode: inheriting the built-in snippet and
        // guidelines would leave the `mode` parameter undocumented in the system prompt.
        assert.doesNotMatch(
            builtIn.promptSnippet ?? "",
            /background/i,
            "guard: the built-in snippet must not already cover background mode",
        );
        assert.match(
            registeredTool.promptSnippet ?? "",
            /background/i,
            "the wrapper's prompt snippet must cover background mode",
        );
        const guidelines = registeredTool.promptGuidelines ?? [];
        assert.ok(
            guidelines.some((line) => /background/i.test(line)),
            `the wrapper's prompt guidelines must cover background mode, got ${JSON.stringify(guidelines)}`,
        );
        assert.ok(
            guidelines.some((line) => /foreground/i.test(line)),
            `the wrapper's prompt guidelines must cover foreground mode, got ${JSON.stringify(guidelines)}`,
        );
        const promptText = [description, registeredTool.promptSnippet ?? "", ...guidelines].join(
            "\n",
        );
        assert.match(
            promptText,
            /session[\s\S]{0,200}(?:shut\s*down|shutdown|stops?|ends?|clos(?:ed|es)|tree|branch|outliv|lifecycle)|(?:shut\s*down|shutdown|stops?|ends?|clos(?:ed|es)|tree|branch|outliv|lifecycle)[\s\S]{0,200}session/i,
            `the system prompt must explain the session lifecycle of background jobs: ${promptText}`,
        );
        assert.match(
            promptText,
            /one-shot[^\n]{0,200}(?:finish|wait|before returning|complete|exit|end)|(?:finish|wait|before returning|complete|exit|end)[^\n]{0,200}one-shot/i,
            `the system prompt must state the one-shot waiting constraint: ${promptText}`,
        );
        assert.match(
            promptText,
            /goal[^\n]{0,200}wait|wait[^\n]{0,200}goal/i,
            `the system prompt must state the Goal waiting constraint: ${promptText}`,
        );
        assert.match(
            promptText,
            /progress[^\n]{0,200}(?:pipe|flush|live|periodic|stage|count)|(?:pipe|flush|live|periodic|stage|count)[^\n]{0,200}progress/i,
            `the system prompt must require observable runtime progress: ${promptText}`,
        );

        assert.deepEqual(
            registeredTool.constrainedSampling,
            builtIn.constrainedSampling,
            "constrained sampling must come from the built-in tool",
        );

        // pi 1.0 reports a declared tool result to codemode through outputSchema; without one a
        // script receives the model-facing text instead of the structured result fields.
        assert.ok(
            registeredTool.outputSchema,
            `the bash wrapper must declare an output schema, got ${String(registeredTool.outputSchema)}`,
        );
    });

    it("registers background_shell with the jobs schema and its own prompt metadata", () => {
        // Contract: the inspector takes an optional `jobs` array - omitted or empty both mean "list
        // every shell" - whose entries carry the id to inspect and the per-job output opt-in.
        const tool = loadRegisteredTool(workDir, "background_shell");
        const schema = tool.parameters as TSchema;

        assert.equal(Value.Check(schema, {}), true, "omitting jobs must list every shell");
        assert.equal(
            Value.Check(schema, { jobs: [] }),
            true,
            "an empty jobs array must list every shell",
        );
        assert.equal(
            Value.Check(schema, { jobs: [{ jobID: "call-1" }] }),
            true,
            "a jobs entry with just a jobID must be accepted",
        );
        assert.equal(
            Value.Check(schema, { jobs: [{ jobID: "call-1", includeOutput: true }] }),
            true,
            "includeOutput must be accepted as a boolean",
        );
        assert.equal(
            Value.Check(schema, { jobs: [{ jobID: "call-1", includeOutput: "yes" }] }),
            false,
            "includeOutput must stay a boolean",
        );
        assert.equal(
            Value.Check(schema, { jobs: [{}] }),
            false,
            "an entry without jobID must be rejected",
        );
        assert.equal(Value.Check(schema, { jobs: "call-1" }), false, "jobs must be an array");

        assert.deepEqual(
            piValidate(tool, { jobs: [{ jobID: "call-1", includeOutput: true }] }),
            { jobs: [{ jobID: "call-1", includeOutput: true }] },
            "Pi validation must keep accepting valid inspector arguments",
        );
        assert.match(
            piValidationError(tool, { jobID: "call-1" }),
            /jobID/,
            "Pi validation must reject a top-level jobID on background_shell",
        );
        assert.match(
            piValidationError(tool, { jobs: [{ jobID: "call-1", jobId: "call-1" }] }),
            /jobId/,
            "Pi validation must reject an unknown nested jobId field",
        );

        assert.match(
            tool.description,
            /background shells/i,
            "the tool description must say what it inspects",
        );
        assert.match(
            tool.promptSnippet ?? "",
            /background shells/i,
            "the tool must be advertised in the system prompt",
        );
        assert.ok(
            (tool.promptGuidelines ?? []).some((line) => /intermediate output/i.test(line)),
            `the guidelines must explain when to pull intermediate output, got ${JSON.stringify(tool.promptGuidelines ?? [])}`,
        );
    });

    it("registers kill_background_shell with a jobID-only schema", () => {
        // Contract: killing is a separate tool from inspection, and it takes exactly one managed
        // job id - no PID, command name, process-name matching or arrays - so the model cannot reach
        // anything but a shell the manager already owns. A missing or non-string id is rejected
        // before execution, and background_shell's jobs shape is not accepted here.
        const killTool = loadRegisteredTool(workDir, "kill_background_shell");
        const schema = killTool.parameters as TSchema;

        assert.equal(
            killTool.name,
            "kill_background_shell",
            "the tool must keep its registration name",
        );
        assert.equal(
            Value.Check(schema, { jobID: "call-123" }),
            true,
            "a single managed job id must be accepted",
        );
        assert.equal(Value.Check(schema, {}), false, "a missing jobID must be rejected");
        assert.equal(
            Value.Check(schema, { jobID: 123 }),
            false,
            "a non-string jobID must be rejected",
        );
        assert.equal(
            Value.Check(schema, { jobID: ["call-123"] }),
            false,
            "an array of ids must not be accepted",
        );
        assert.equal(
            Value.Check(schema, { jobs: [{ jobID: "call-123" }] }),
            false,
            "the kill tool must not accept background_shell's jobs shape",
        );

        assert.deepEqual(
            piValidate(killTool, { jobID: "call-123" }),
            { jobID: "call-123" },
            "Pi validation must keep accepting a valid kill argument",
        );
        assert.match(
            piValidationError(killTool, { jobID: "call-123", timeout: 5 }),
            /timeout/,
            "Pi validation must reject unknown fields on kill_background_shell",
        );
    });

    it("explains the valid signature when prepareArguments and validation reject unknown fields", () => {
        const inspector = loadRegisteredTool(workDir, "background_shell");
        const killer = loadRegisteredTool(workDir, "kill_background_shell");

        assert.deepEqual(
            piPrepareAndValidate(tool, { command: "echo hi", mode: "background", timeout: 5 }),
            { command: "echo hi", mode: "background", timeout: 5 },
        );
        assert.deepEqual(piPrepareAndValidate(inspector, { jobs: [{ jobID: "call-1" }] }), {
            jobs: [{ jobID: "call-1" }],
        });
        assert.deepEqual(piPrepareAndValidate(killer, { jobID: "call-1" }), {
            jobID: "call-1",
        });

        const timeoutDiagnostic = piPrepareDiagnostic(tool, {
            command: "echo hi",
            timeoutSeconds: 5,
        }).replaceAll("timeoutSeconds", "");
        assert.match(timeoutDiagnostic, /\btimeout\b/i, "must name timeout");
        assert.match(timeoutDiagnostic, /\bseconds?\b/i, "must say timeout uses seconds");

        const backgroundDiagnostic = piPrepareDiagnostic(tool, {
            command: "echo hi",
            background: true,
        });
        assert.match(
            backgroundDiagnostic,
            /\bmode\b[\s\S]{0,100}\bbackground\b|\bbackground\b[\s\S]{0,100}\bmode\b/i,
            "must point background at mode: background",
        );

        for (const args of [
            { jobID: "call-1" },
            { jobs: [{ jobID: "call-1", jobId: "call-1" }] },
        ]) {
            const diagnostic = piPrepareDiagnostic(inspector, args);
            assert.match(
                diagnostic,
                /\bjobs\b[\s\S]{0,100}jobID|jobID[\s\S]{0,100}\bjobs\b/,
                `must point background_shell at jobs[].jobID: ${diagnostic}`,
            );
        }

        const killDiagnostic = piPrepareDiagnostic(killer, { jobID: "call-1", timeout: 5 });
        assert.match(killDiagnostic, /\bjobID\b/, "must name the kill tool's jobID signature");
    });

    it("delegates foreground rows to the built-in bash renderers", () => {
        // Contract: pi's withBuiltInRenderers() only fills renderers the definition does not
        // supply, so shipping a renderer without delegating would silently replace the built-in
        // "$ <command>" row. A foreground call - mode omitted or explicit - must render exactly the
        // built-in call and result rows.
        const builtIn = createBuiltInBashDefinition(workDir);
        const result = {
            content: [{ type: "text" as const, text: "hello\n" }],
            details: undefined,
        };
        const options = { expanded: false, isPartial: false };

        const foregroundArgs: Record<string, unknown>[] = [
            { command: "echo hello" },
            { command: "echo hello", mode: "foreground" },
        ];
        for (const args of foregroundArgs) {
            const call = tool.renderCall!(args, theme, createRenderContext(args, workDir));
            const builtInCall = builtIn.renderCall!(
                args,
                theme,
                createRenderContext(args, workDir),
            );
            assert.deepEqual(
                call.render(RENDER_WIDTH),
                builtInCall.render(RENDER_WIDTH),
                `mode ${JSON.stringify(args.mode)} must keep the built-in call row`,
            );
            assert.match(
                plainText(builtInCall.render(RENDER_WIDTH)),
                /\$ echo hello/,
                "guard: the built-in bash row must be the consulted reference",
            );

            const resultRow = tool.renderResult!(
                result,
                options,
                theme,
                createRenderContext(args, workDir),
            );
            const builtInResultRow = builtIn.renderResult!(
                result,
                options,
                theme,
                createRenderContext(args, workDir),
            );
            assert.deepEqual(
                resultRow.render(RENDER_WIDTH),
                builtInResultRow.render(RENDER_WIDTH),
                `mode ${JSON.stringify(args.mode)} must keep the built-in result row`,
            );
            assert.match(
                plainText(resultRow.render(RENDER_WIDTH)),
                /hello/,
                "the built-in result row must show the command output",
            );
        }
    });

    it("renders background rows empty so only the shell dock reports the job", () => {
        // Contract: a background call answers before the command even runs, so a transcript row
        // would be a dead "$ ..." placeholder that can never stream output. Both renderers must
        // return an empty component; the running job belongs to the shell dock and /shell.
        const args = { command: "sleep 3600", mode: "background" as const };
        const context = createRenderContext(args, workDir);
        assert.deepEqual(
            tool.renderCall!(args, theme, context).render(RENDER_WIDTH),
            [],
            "a background call must draw no call row",
        );
        assert.deepEqual(
            tool.renderResult!(
                {
                    content: [
                        {
                            type: "text" as const,
                            text: "Background shell started call-render: sleep 3600",
                        },
                    ],
                    details: undefined,
                },
                { expanded: false, isPartial: false },
                theme,
                context,
            ).render(RENDER_WIDTH),
            [],
            "a background result must draw no result row",
        );

        // Guard: the built-in renderers would draw a row for the same arguments, so the empty rows
        // come from the wrapper's suppression rather than from an empty result.
        const builtIn = createBuiltInBashDefinition(workDir);
        assert.notDeepEqual(
            builtIn.renderCall!(args, theme, createRenderContext(args, workDir)).render(
                RENDER_WIDTH,
            ),
            [],
            "guard: the built-in renderer must draw a row for the same background arguments",
        );
    });

    it("extends the built-in parameter schema with optional mode and label parameters", () => {
        // Contract: the wrapper reuses the built-in schema and adds exactly two parameters - `mode`,
        // limited to "foreground" and "background", and `label`, a free-form string. Both are
        // optional: omitting `mode` is what the extension treats as foreground.
        const schema = tool.parameters as TSchema;

        assert.equal(
            Value.Check(schema, { command: "echo hello" }),
            true,
            "{command} must be accepted",
        );
        assert.equal(
            Value.Check(schema, { command: "sleep 1", timeout: 30 }),
            true,
            "{command, timeout} must be accepted",
        );
        assert.equal(
            Value.Check(schema, { command: "sleep 1", mode: "foreground" }),
            true,
            "the explicit foreground mode must be accepted",
        );
        assert.equal(
            Value.Check(schema, { command: "sleep 1", mode: "background" }),
            true,
            "the background mode must be accepted",
        );
        assert.equal(
            Value.Check(schema, {}),
            false,
            "an argument object without command must be rejected",
        );
        assert.equal(
            Value.Check(schema, { timeout: 5 }),
            false,
            "a timeout without command must be rejected",
        );
        assert.equal(
            Value.Check(schema, { command: "sleep 1", mode: "later" }),
            false,
            "an unknown mode must be rejected",
        );
        assert.equal(
            Value.Check(schema, { command: "sleep 1", timeout: "5" }),
            false,
            "the built-in timeout type must not be loosened",
        );
        assert.equal(
            Value.Check(schema, { command: "sleep 1", mode: "background", label: "npm test" }),
            true,
            "a label next to a background mode must be accepted",
        );
        assert.equal(
            Value.Check(schema, { command: "sleep 1", label: 5 }),
            false,
            "a label must be a string",
        );

        assert.deepEqual(
            piValidate(tool, {
                command: "sleep 1",
                timeout: 5,
                mode: "background",
                label: "npm test",
            }),
            { command: "sleep 1", timeout: 5, mode: "background", label: "npm test" },
            "Pi validation must keep accepting every valid bash argument",
        );
        assert.match(
            piValidationError(tool, { command: "echo hi", timeoutSeconds: 5 }),
            /timeoutSeconds/,
            "Pi validation must reject the unknown timeoutSeconds field",
        );
        assert.match(
            piValidationError(tool, { command: "echo hi", background: true }),
            /background/,
            "Pi validation must reject the unknown background field",
        );
    });
});
