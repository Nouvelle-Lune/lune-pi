import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
    bindSettings,
    registerSettingsPanel,
    scopedExtension,
} from "@lune_99/pi-lune-extensions-core";
import { registerToolPresenters } from "@lune_99/pi-lune-extensions-core/theme";

import { registerCommands } from "./commands.ts";
import { GoalDockItem } from "./dock-item.ts";
import { GOAL_TOOL, GoalHost, WAKEUP_TOOL } from "./host.ts";
import { goalPanel } from "./panel.ts";
import { registerMessageRenderers } from "./render.ts";
import { goalSettings } from "./settings.ts";
import { goalTool } from "./tools/goal-tool.ts";
import { wakeupTool } from "./tools/wakeup-tool.ts";
import { goalPresenter, wakeupPresenter } from "./voices.ts";

export default scopedExtension((pi: ExtensionAPI, resources) => {
    const settings = resources.use(bindSettings(pi, goalSettings));
    resources.use(registerSettingsPanel(goalPanel, settings));

    const host = new GoalHost(pi);
    resources.defer(() => host.dispose());
    const item = new GoalDockItem(host);
    resources.defer(() => item.dispose());

    // Always declared, also without a goal: a changing tool list would invalidate the prompt cache.
    pi.registerTool(goalTool(host));
    pi.registerTool(wakeupTool(host));
    registerCommands(pi, host);
    registerMessageRenderers(pi);
    resources.defer(
        registerToolPresenters({ [GOAL_TOOL]: goalPresenter, [WAKEUP_TOOL]: wakeupPresenter }),
    );

    const listeners = [
        pi.on("session_start", async (event, ctx) => {
            host.attach(ctx, await settings.view(ctx), event.reason);
            item.attach(ctx);
        }),
        pi.on("session_tree", (_event, ctx) => host.branchChanged(ctx)),
        pi.on("input", (event) => host.input(event)),
        pi.on("before_agent_start", () => host.beforeAgentStart()),
        pi.on("agent_start", () => host.agentStart()),
        pi.on("message_end", (event) => host.messageEnd(event)),
        pi.on("tool_result", (event) => host.toolResult(event)),
        pi.on("turn_start", () => host.turnStart()),
        pi.on("turn_end", () => host.turnEnd()),
        pi.on("context", (event) => host.context(event)),
        pi.on("agent_before_settle", (event) => host.beforeSettle(event)),
        pi.on("agent_settled", (event) => host.settled(event)),
        pi.on("session_before_compact", (event) => {
            if (event.reason === "manual") host.manualCompactionStarted();
        }),
        pi.on("session_compact", (event) => {
            if (event.reason === "manual") host.manualCompactionEnded();
        }),
        pi.on("session_compact_failed", (event) => {
            if (event.reason === "manual") host.manualCompactionFailed(event);
        }),
    ];
    for (const stopListening of listeners) resources.defer(stopListening);
});
