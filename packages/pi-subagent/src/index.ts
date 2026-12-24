import {
    getAgentDir,
    type ExtensionAPI,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { registerSettingsPanel } from "@lune_99/pi-lune-extensions-core/panel";
import { ResourceScope } from "@lune_99/pi-lune-extensions-core/resources";
import { bindSettings } from "@lune_99/pi-lune-extensions-core/settings";

import { addExtensionTools, loadToolCatalog, type ToolCatalog } from "./catalog.ts";
import { formatDefinitionProblems, loadAllDefinitions, renderRoster } from "./definitions.ts";
import { SubagentDockContribution } from "./dock/dock-contribution.ts";
import { listExtensionTools } from "./extension-tools.ts";
import { openSubagentInspector } from "./inspector/inspector.ts";
import { allowedModelRefs } from "./models.ts";
import { renderRunNotificationBox } from "./notify/notification-box.ts";
import { RUN_NOTIFICATION_TYPE, type RunNotificationDetails } from "./notify/notifier.ts";
import { acquireSubagentToolPresenters } from "./render/tool-presenters.ts";
import { RunManager } from "./run/run-manager.ts";
import { createSubagentPanel } from "./settings/panel.ts";
import { autoModelSettings, subagentSettings } from "./settings/schema.ts";
import { createSubagentTools } from "./tools/subagent-tools.ts";

export default function (pi: ExtensionAPI): void {
    let manager: RunManager | undefined;
    let roster: string | undefined;
    let toolCatalog: ToolCatalog | undefined;
    let unsubscribe: (() => void) | undefined;

    const resources = new ResourceScope();
    const settings = resources.use(bindSettings(pi, subagentSettings));

    // Core Theme may load before or after this package, and overlapping loads share one set.
    resources.defer(acquireSubagentToolPresenters());

    resources.use(
        registerSettingsPanel(
            createSubagentPanel({
                catalog: () => toolCatalog,
                skills: () =>
                    pi
                        .getCommands()
                        .filter((command) => command.source === "skill")
                        .map(({ name, description }) => ({
                            name: name.replace(/^skill:/, ""),
                            description,
                        })),
                onEdit: (previousFile, edited) =>
                    manager?.applyDefinitionEdit(previousFile, edited),
            }),
            settings,
        ),
    );

    const open = async (ctx: ExtensionContext): Promise<void> => {
        if (ctx.mode !== "tui") {
            return;
        }

        if (!manager) {
            ctx.ui.notify("Subagents start with the session; there is none yet.", "warning");
            return;
        }

        await openSubagentInspector({ ctx, manager, onSeen: (run) => dock.acknowledge(run) });
    };
    const dock = new SubagentDockContribution(open);

    // The transcript looks the renderer up by custom type, so one registration per load is enough.
    pi.registerMessageRenderer<RunNotificationDetails>(
        RUN_NOTIFICATION_TYPE,
        renderRunNotificationBox,
    );

    pi.registerCommand("agents", {
        description: "Open the subagent inspector",
        handler: async (_args, ctx) => open(ctx),
    });

    pi.on("session_start", async (_event, ctx) => {
        const agentDir = getAgentDir();
        const { definitions, problems } = loadAllDefinitions({
            agentDir,
            cwd: ctx.cwd,
            projectTrusted: ctx.isProjectTrusted(),
        });

        if (problems.length > 0) {
            ctx.ui.notify(formatDefinitionProblems(problems), "warning");
        }

        const catalog = await loadToolCatalog(ctx.cwd, agentDir);

        if (catalog.errors.length > 0) {
            ctx.ui.notify(
                `Subagent runs cannot load these built-in extensions:\n  ${catalog.errors.join("\n  ")}`,
                "error",
            );
        }

        const runTools = new Set(catalog.tools.map((tool) => tool.name));
        // Read again for every start and resume, so tools registered after this handler count.
        const extensionTools = () =>
            listExtensionTools(pi.getAllTools(), {
                runTools,
                projectTrusted: ctx.isProjectTrusted(),
            });

        const view = await settings.view(ctx);

        manager = new RunManager({
            pi,
            ctx,
            agentDir,
            definitions,
            extensionTools,
            autoModelSettings: async (startCtx) =>
                autoModelSettings((await settings.view(startCtx)).snapshot()),
            modelSelection: async (startCtx) =>
                (await settings.view(startCtx)).get("allowedModels"),
            autoOnly: async (startCtx) => (await settings.view(startCtx)).get("autoOnly"),
            requestLimit: async (startCtx) =>
                (await settings.view(startCtx)).get("maxRequests") || undefined,
            unloadAfterMs: () => view.get("unloadIdleAfter") * 60_000 || undefined,
        });
        manager.restore();
        toolCatalog = addExtensionTools(catalog, extensionTools());

        const runManager = manager;
        const sessionCatalog = toolCatalog;
        let registeredSchema: string | undefined;
        const registerTools = (): void => {
            const models = allowedModelRefs(ctx, view.get("allowedModels"));
            const autoOnly = view.get("autoOnly");
            const schema = JSON.stringify({ models, autoOnly });

            if (schema === registeredSchema) {
                return;
            }

            const tools = createSubagentTools({
                manager: runManager,
                definitions,
                models,
                autoOnly,
                catalog: sessionCatalog,
            });

            // Only the allowlist and Auto mode only replace the start schema; other settings
            // keep it stable.
            for (const tool of registeredSchema ? tools.slice(0, 1) : tools) {
                pi.registerTool(tool);
            }

            registeredSchema = schema;
        };

        registerTools();
        resources.defer(view.subscribe(registerTools));

        roster = renderRoster(definitions);
        pi.events.emit(
            "lune-subagent:agents-loaded",
            definitions.map((definition) => definition.name),
        );
        dock.attach(ctx, manager);
        // The Dock shows states and reports only; a refresh per streamed token redraws the whole TUI.
        unsubscribe = manager.subscribe((change) => {
            if (change === "state") {
                dock.refresh();
            }
        });
    });

    pi.on("before_agent_start", (event) => {
        manager?.resumeNotifications();

        // The same text on every turn, so Pi's section diff sends no patch and the cache holds.
        if (roster) {
            event.systemPromptOptions.sections.subagents = roster;
        }
    });

    pi.on("agent_settled", (event) => {
        manager?.mainAgentSettled(event.aborted);
    });

    pi.on("session_before_tree", async (event, ctx) => manager?.beforeTree(event, ctx));

    pi.on("session_tree", () => {
        manager?.afterTree();
        dock.refresh();
    });

    pi.on("session_shutdown", async () => {
        const current = manager;

        manager = undefined;
        roster = undefined;
        toolCatalog = undefined;
        unsubscribe?.();
        unsubscribe = undefined;
        pi.events.emit("lune-subagent:agents-loaded", []);
        dock.detach({ retired: true });
        await current?.shutdown();
        // Pi replaces the extension runtime after a shutdown, so the settings end with it.
        await resources.dispose();
    });
}
