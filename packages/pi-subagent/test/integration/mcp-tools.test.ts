import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";

import type { Run } from "../../src/run/run.ts";
import {
    createFixture,
    liveSessionOf,
    reportResponse,
    waitForTurns,
    type Fixture,
} from "../harness/fixture.ts";
import { until } from "../harness/wait.ts";

const SERVER = fileURLToPath(new URL("../harness/mcp-server.mjs", import.meta.url));
const MCP_TOOL = "mcp__demo__hello";

/** A run with the default tool selection whose directly exposed MCP tool has connected. */
async function startedRun(t: TestContext) {
    const fx = await createFixture(t);

    writeFileSync(
        join(fx.agentDir, "mcp.json"),
        JSON.stringify({
            mcpServers: {
                demo: { command: process.execPath, args: [SERVER], exposure: "direct" },
            },
        }),
    );

    const manager = fx.createManager();

    fx.faux.setResponses([reportResponse("done", "one")]);

    const run = await manager.start({ task: "work" }, fx.ctx);

    await waitForTurns(manager, run, 1);

    return { fx, manager, run, before: await activeTools(run) };
}

/** The active tools once the server's tool is registered. */
async function activeTools(run: Run): Promise<string[]> {
    const { session } = liveSessionOf(run);

    await until(() => session.getAllTools().some((tool) => tool.name === MCP_TOOL), MCP_TOOL);

    return session.getActiveToolNames().toSorted();
}

function writeDefaultTools(fx: Fixture, defaultTools: string[]): void {
    writeFileSync(join(fx.agentDir, "settings.json"), JSON.stringify({ defaultTools }));
}

test("a default-selection run keeps its directly exposed MCP tool after it is reopened", async (t) => {
    const { fx, manager, run, before } = await startedRun(t);

    assert.ok(before.includes(MCP_TOOL));

    await run.close();
    fx.faux.setResponses([reportResponse("done", "two")]);
    await manager.send(run, "again", "user");
    await waitForTurns(manager, run, 2);

    assert.deepEqual(await activeTools(run), before);
});

test("a restored default-selection run keeps the MCP tool and its own tools when the defaults change", async (t) => {
    const { fx, manager, run, before } = await startedRun(t);

    await manager.shutdown();
    // One default tool more and all but one fewer than the run started with.
    writeDefaultTools(fx, ["read", "grep"]);

    const second = fx.createManager();

    second.restore();

    const restored = second.branchRun(run.id);

    fx.faux.setResponses([reportResponse("done", "two")]);
    await second.send(restored, "again", "user");
    await waitForTurns(second, restored, 2);

    assert.ok(!before.includes("grep"), "grep would not show whether the defaults leak in");
    assert.deepEqual(await activeTools(restored), before);
});
