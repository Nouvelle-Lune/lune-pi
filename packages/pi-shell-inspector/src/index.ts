import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";
import { readGlobalSettings } from "@lune_99/pi-lune-extensions-core/settings";

import {
    defaultShellInspectorSettings,
    shellInspectorSettings,
    type ShellInspectorSettings,
} from "./settings.ts";
import { ForegroundRuns } from "./shell/foreground-runs.ts";
import { ShellDockContribution } from "./shell/shell-dock-contribution.ts";

import { ShellManager } from "./shell/shell-manager.ts";

import { registerShellToolPresenters } from "./shell/lune-theme-presenters.ts";

import { BashTool, BackgroundShellTool, KillBackgroundShellTool } from "./tools/bash-tool.ts";
import {
    BACKGROUND_SHELL_NOTIFICATION_TYPE,
    registerBackgroundShellNotifications,
    type BackgroundShellNotificationDetails,
    type BackgroundShellNotifier,
} from "./shell/shell-notification.ts";
import { renderBackgroundShellNotificationBox } from "./shell/shell-notification-box.ts";

/**
 * The shortcut is registered while the factory runs, before a session and its project trust exist,
 * so only the global settings apply.
 */
export default async function (pi: ExtensionAPI): Promise<void> {
    installShellInspector(pi, await readGlobalSettings(shellInspectorSettings));
}

/**
 * Register the extension on `pi` and return the shell manager of this load.
 *
 * The manager belongs to the load, not to the module: Pi reuses a loaded module for the sessions it
 * starts in the same working directory, subagent runs included, and each of them owns its jobs.
 */
export function installShellInspector(
    pi: ExtensionAPI,
    settings: Readonly<ShellInspectorSettings> = defaultShellInspectorSettings(),
): ShellManager {
    const shellManager = new ShellManager();
    // Foreground bash calls of this load, which the user can move into shellManager's jobs.
    const runs = new ForegroundRuns({
        manager: shellManager,
        moveKey: settings.moveToBackgroundKey,
        hintDelayMs: settings.moveHintDelaySeconds * 1000,
    });
    const dock = new ShellDockContribution(shellManager, runs);

    // Registered for the whole load: the theme consults presenters by tool name whenever it draws a
    // row, and it may itself load later or be toggled off at runtime. The release below drops them
    // with this load so a disabled or reloaded extension never leaves stale presenters behind.
    const releasePresenters = registerShellToolPresenters(runs);

    // Registered once per load: the transcript looks the renderer up by custom type when it draws
    // the message, so a session-scoped registration would only re-register the same function.
    pi.registerMessageRenderer<BackgroundShellNotificationDetails>(
        BACKGROUND_SHELL_NOTIFICATION_TYPE,
        renderBackgroundShellNotificationBox,
    );

    let unsubscribeShellManager: (() => void) | undefined;
    let unsubscribeRuns: (() => void) | undefined;

    let notifier: BackgroundShellNotifier | undefined;

    pi.on("session_start", (_event, ctx) => {
        // Release the old context before manager resets can notify its subscribers.
        unsubscribeShellManager?.();
        unsubscribeShellManager = undefined;
        unsubscribeRuns?.();
        unsubscribeRuns = undefined;
        dock.detach({ retired: true });
        // Restore the shell manager state from the session context.
        shellManager.restoreShellManager(ctx);

        dock.attach(ctx);

        unsubscribeShellManager = shellManager.subscribe((event) => {
            dock.onManagerEvent(event);
        });
        unsubscribeRuns = runs.subscribe(() => dock.onForegroundRunsChanged());

        notifier?.dispose();
        notifier = registerBackgroundShellNotifications(pi, shellManager, ctx);
    });

    pi.on("session_shutdown", () => {
        // Unsubscribe before clearing: clearAllJobs() emits, and a live
        // listener would re-render the dock after it was removed.
        unsubscribeShellManager?.();
        unsubscribeShellManager = undefined;
        unsubscribeRuns?.();
        unsubscribeRuns = undefined;
        dock.detach();
        notifier?.dispose();
        notifier = undefined;
        shellManager.clearAllJobs(pi);
        runs.clear();
        releasePresenters();
    });

    // `/tree` keeps the jobs that started on the branch it moves to and stops the others. Nothing
    // stops before the move is done: the user can still cancel it while the summary runs.
    pi.on("session_before_tree", (event) => {
        notifier?.hold();
        event.signal.addEventListener("abort", () => notifier?.release(), { once: true });
        // The leaf has not moved yet, so this record lands on the branch Pi is leaving.
        shellManager.persistSnapshot(pi);
    });

    pi.on("session_tree", (_event, ctx) => {
        shellManager.keepBranchJobs(
            new Set(ctx.sessionManager.getBranch().map((entry) => entry.id)),
        );
        shellManager.restoreShellManager(ctx);
        // After the prune, so the notices of the jobs it killed are dropped, not sent.
        notifier?.release();
        dock.render();
    });

    // A handler that cancels `/tree`, or a failed summary, ends the move without `session_tree`.
    pi.on("agent_start", () => {
        notifier?.release();
    });

    // A bash call a codemode script makes answers the script, which waits for its output, so it
    // runs as is. Pi announces the call before it executes, so the mark is there when it starts.
    pi.on("tool_execution_start", (event) => {
        if (event.parentToolCallId !== undefined && event.toolName === "bash") {
            runs.markNested(event.toolCallId);
        }
    });

    pi.on("tool_execution_end", (event) => {
        runs.forgetNested(event.toolCallId);
    });

    // Register tools
    // The background tools only read the jobs of this load's shell manager, so they ship with the
    // wrapper that starts them; a separate extension could not see them.
    pi.registerTool(BashTool(shellManager, runs));
    pi.registerTool(BackgroundShellTool(shellManager));
    pi.registerTool(KillBackgroundShellTool(shellManager));

    // Pi only delivers a shortcut while the editor has focus, which is how the user watches a
    // foreground call run; `/shell` offers the same move per command.
    pi.registerShortcut(settings.moveToBackgroundKey as KeyId, {
        description: "Move running foreground bash commands to background shells",
        handler: (ctx) => {
            if (runs.moveAll() === 0) {
                ctx.ui.notify("No foreground bash command is running", "info");
            }
        },
    });

    // Register commands
    pi.registerCommand("shell", {
        description: "Open the shell inspector",
        handler: async (_args, ctx) => {
            if (ctx.mode !== "tui") {
                return;
            }
            await dock.open(ctx);
        },
    });

    return shellManager;
}
