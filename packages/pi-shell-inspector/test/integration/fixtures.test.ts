/**
 * Long-running fixture contract of the registered `bash` tool.
 *
 * Every fixture is a real script that keeps running for a few seconds and streams output while it
 * runs, so one foreground delegation pass (the default mode) exercises the whole chain: the built-in
 * tool spawning the process, its throttled `onUpdate` snapshots, the settled result (or failure) and
 * the truncation details for output that exceeds pi's display limits. The same fixtures also drive
 * the background path, which streams into a shell job instead - see
 * `test/integration/background-bash.test.ts`. The expectations live next to the scripts in
 * `test/fixtures/long-running-scripts.ts`.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { after, before, describe, it } from "node:test";

import { LONG_RUNNING_FIXTURES } from "../fixtures/long-running-scripts.ts";
import {
    createTempWorkDir,
    openSession,
    removeTempWorkDir,
    reportedText,
    requireResult,
    resultText,
    runBashCommand,
    type BashRun,
    type ExtensionSession,
} from "../harness.ts";

/** Number of non-empty lines in a block of output text, treating carriage returns as line breaks. */
function lineCount(text: string): number {
    return text.split(/\r\n|\r|\n/).filter((line) => line.length > 0).length;
}

/**
 * Lines the call reported the way pi reports them: the complete, untruncated line count once the
 * built-in truncation kicked in, otherwise the lines of the reported text.
 */
function reportedLineCount(run: BashRun): number {
    const truncation = run.result?.details?.truncation;
    if (truncation?.truncated === true) {
        return truncation.totalLines;
    }
    return lineCount(reportedText(run));
}

describe("pi-shell-inspector long-running fixtures", () => {
    let workDir: string;
    let session: ExtensionSession;

    before(async () => {
        workDir = createTempWorkDir("fixtures");
        session = await openSession(workDir);
    });

    after(async () => {
        await session.host.emit("session_shutdown", session.ctx);
        removeTempWorkDir(workDir);
    });

    for (const fixture of LONG_RUNNING_FIXTURES) {
        const { expectations } = fixture;

        describe(`fixture ${fixture.id}`, () => {
            let run: BashRun;

            before(async () => {
                run = await runBashCommand(session.tool, {
                    command: fixture.command,
                    ctx: session.ctx,
                    toolCallId: `call-${fixture.id}`,
                });
            });

            it("executes the real fixture command over the expected wall-clock window", () => {
                // Contract: the built-in tool really runs the fixture and streams its output, so the
                // call stays alive for at least minDurationMs and settles within maxDurationMs.
                assert.ok(
                    run.durationMs >= expectations.minDurationMs,
                    `fixture must keep running for at least ${expectations.minDurationMs}ms, took ${run.durationMs}ms`,
                );
                assert.ok(
                    run.durationMs <= expectations.maxDurationMs,
                    `fixture must settle within ${expectations.maxDurationMs}ms, took ${run.durationMs}ms`,
                );
            });

            it("forwards raw cumulative onUpdate snapshots while the final report is cleaned", () => {
                // Contract: updates stay the raw built-in snapshots - cumulative, never cleaned -
                // while the settled model text is the cleaned terminal log. Raw output must remain
                // complete either in structuredContent or in the spilled full log.
                assert.ok(
                    run.updates.length >= 2,
                    `expected the initial empty update plus a content update, got ${run.updates.length}`,
                );

                const first = run.updates.at(0);
                assert.ok(
                    first,
                    `expected the initial empty update, got ${run.updates.length} updates`,
                );
                assert.deepEqual(first.content, [], "the first snapshot must be empty");
                assert.equal(first.details, undefined, "the first snapshot must carry no details");

                const snapshots = run.updates.slice(1).map((update) => resultText(update));
                assert.ok(
                    snapshots.length > 0,
                    `expected at least one content snapshot, got ${run.updates.length} updates`,
                );

                let previous = "";
                for (const [index, snapshot] of snapshots.entries()) {
                    assert.ok(snapshot.length > 0, `snapshot ${index + 1} must carry output`);
                    assert.ok(
                        snapshot.length >= previous.length,
                        `snapshot ${index + 1} shrank: ${snapshot.length} < ${previous.length}`,
                    );
                    previous = snapshot;
                }

                const result = requireResult(run);
                const structured = result.structuredContent as Record<string, unknown> | undefined;
                const rawFull = expectations.truncated
                    ? readFileSync(result.details?.fullOutputPath ?? "", "utf8")
                    : String(structured?.output ?? "");
                const lastSnapshot = snapshots.at(-1) ?? "";
                assert.ok(
                    rawFull.includes(lastSnapshot),
                    `the raw stream must keep the last streamed snapshot, got ${JSON.stringify(rawFull.slice(0, 200))} vs snapshot ${JSON.stringify(lastSnapshot.slice(0, 200))}`,
                );
                for (const needle of expectations.rawOutputIncludes ?? []) {
                    assert.ok(
                        rawFull.includes(needle),
                        `the raw stream must keep ${JSON.stringify(needle)}, got ${JSON.stringify(rawFull.slice(0, 300))}`,
                    );
                }

                const finalText = reportedText(run);
                assert.ok(
                    !finalText.includes("\x1b"),
                    `the final model text must drop ANSI/OSC sequences, got ${JSON.stringify(finalText.slice(0, 200))}`,
                );
                assert.ok(
                    !/\r(?!\n)/.test(finalText),
                    `the final model text must collapse bare carriage returns, got ${JSON.stringify(finalText.slice(0, 200))}`,
                );
            });

            it("reports at least the output line count the fixture expectations require", () => {
                // Contract: the fixture really produced its output, so the reported line count
                // (complete count for truncated output) reaches expectations.minLines.
                const lines = reportedLineCount(run);
                assert.ok(
                    lines >= expectations.minLines,
                    `expected at least ${expectations.minLines} reported lines, got ${lines}`,
                );
            });

            if (expectations.fails) {
                it("reports the built-in failure instead of swallowing it", () => {
                    // Contract: pi answers a non-zero exit with a result flagged `isError: true`
                    // rather than a throw, and the extension passes that result through unchanged,
                    // so the text still carries the fixture output and the built-in status line.
                    const result = requireResult(run);
                    assert.equal(
                        result.isError,
                        true,
                        "a non-zero exit must be reported as an error result",
                    );

                    const text = resultText(result);
                    for (const needle of expectations.errorIncludes) {
                        assert.ok(
                            text.includes(needle),
                            `result text must contain ${JSON.stringify(needle)}, got: ${JSON.stringify(text)}`,
                        );
                    }

                    const exitCode = expectations.exitCode;
                    assert.ok(
                        exitCode !== undefined,
                        `the failing fixture must declare an exit code, got ${String(exitCode)}`,
                    );
                    assert.ok(
                        text.includes(`Command exited with code ${exitCode}`),
                        `result text must report the exit code ${exitCode}, got ${JSON.stringify(text)}`,
                    );
                    assert.ok(
                        !text.includes("\x1b") && !/\r(?!\n)/.test(text),
                        `a failed model report must still be cleaned, got ${JSON.stringify(text.slice(0, 200))}`,
                    );
                });
            } else {
                it("returns the output text the fixture produced", () => {
                    // Contract: the result body is the built-in output text, so it contains every
                    // marker the fixture expectations list.
                    const output = resultText(requireResult(run));
                    for (const needle of expectations.outputIncludes) {
                        assert.ok(
                            output.includes(needle),
                            `output must contain ${JSON.stringify(needle)}, got: ${JSON.stringify(output)}`,
                        );
                    }
                    assert.ok(
                        !output.includes("\x1b"),
                        `the model report must drop ANSI/OSC sequences, got ${JSON.stringify(output.slice(0, 200))}`,
                    );
                    assert.ok(
                        !/\r(?!\n)/.test(output),
                        `the model report must collapse bare carriage returns, got ${JSON.stringify(output.slice(0, 200))}`,
                    );
                });
            }

            if (expectations.truncated) {
                it("forwards truncation details and keeps the complete output on disk", () => {
                    // Contract: once the built-in limits are crossed, details.truncation reports the
                    // truncation with the real totals and details.fullOutputPath points at the complete
                    // output file.
                    const details = requireResult(run).details;
                    assert.equal(
                        details?.truncation?.truncated,
                        true,
                        "the truncated result must say so in details",
                    );
                    assert.ok(
                        (details?.truncation?.totalLines ?? 0) >= 3000,
                        `expected the complete line count, got ${details?.truncation?.totalLines}`,
                    );

                    const fullOutputPath = details?.fullOutputPath;
                    assert.ok(
                        fullOutputPath,
                        `expected details.fullOutputPath on a truncated result, got ${JSON.stringify(details)}`,
                    );
                    assert.ok(
                        existsSync(fullOutputPath),
                        `expected the full output file at ${fullOutputPath}`,
                    );
                    assert.ok(
                        statSync(fullOutputPath).size > 50 * 1024,
                        `the persisted output must exceed the 50KB display limit, got ${statSync(fullOutputPath).size} bytes`,
                    );

                    const persisted = readFileSync(fullOutputPath, "utf8");
                    for (const needle of expectations.fullOutputIncludes) {
                        assert.ok(
                            persisted.includes(needle),
                            `persisted output must contain ${JSON.stringify(needle)}, got ${JSON.stringify(persisted.slice(0, 300))}...`,
                        );
                    }
                });

                it("keeps the head and tail of the cleaned log and points at the complete file", () => {
                    // Contract: a truncated model report keeps both ends of the cleaned log and
                    // names the complete log file, while the persisted file keeps every line.
                    const result = requireResult(run);
                    const output = resultText(result);
                    const details = result.details;
                    const fullOutputPath = details?.fullOutputPath ?? "";

                    assert.ok(
                        fullOutputPath.length > 0,
                        `expected details.fullOutputPath on a truncated result, got ${JSON.stringify(details)}`,
                    );
                    assert.ok(
                        output.includes(fullOutputPath),
                        `the reported text must name the complete log, got ${JSON.stringify(output.slice(-300))}`,
                    );

                    for (const needle of expectations.fullOutputIncludes) {
                        assert.ok(
                            output.includes(needle),
                            `the reported text must keep the tail of the output: ${JSON.stringify(needle)}, got ${JSON.stringify(output.slice(-300))}`,
                        );
                    }

                    const persisted = readFileSync(fullOutputPath, "utf8");
                    const persistedLines = persisted.split("\n");
                    const persistedFirstLine = persistedLines.at(0) ?? "";
                    const persistedLastLine =
                        persistedLines.filter((line) => line.length > 0).at(-1) ?? "";
                    assert.ok(
                        persistedFirstLine.length > 0,
                        `the persisted output must not be empty, got ${JSON.stringify(persisted.slice(0, 200))}`,
                    );
                    assert.ok(
                        output.includes(persistedFirstLine),
                        `the reported text must keep the head of the output: ${JSON.stringify(persistedFirstLine)}, got ${JSON.stringify(output.slice(0, 300))}`,
                    );
                    assert.ok(
                        output.includes(persistedLastLine),
                        `the reported text must keep the tail of the output: ${JSON.stringify(persistedLastLine)}, got ${JSON.stringify(output.slice(-300))}`,
                    );
                    assert.ok(
                        output.length < persisted.length,
                        `the reported text must stay bounded, reported ${output.length} vs persisted ${persisted.length} characters`,
                    );
                });

                it("marks the streamed snapshots as truncated once the limits are crossed", () => {
                    // Contract: the built-in tool emits its truncation details on the streamed onUpdate
                    // snapshots too, so the caller sees them before the call settles.
                    const truncatedUpdates = run.updates.filter(
                        (update) => update.details?.truncation?.truncated === true,
                    );
                    assert.ok(
                        truncatedUpdates.length > 0,
                        `expected at least one streamed snapshot to report truncation, got ${truncatedUpdates.length}`,
                    );
                });
            }
        });
    }
});
