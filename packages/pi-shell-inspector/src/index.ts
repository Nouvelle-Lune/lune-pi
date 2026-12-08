import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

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

export default function (pi: ExtensionAPI): void {
    installShellInspector(pi);
}

/**
 * Register the extension on `pi` and return the shell manager of this load.
 *
 * The manager belongs to the load, not to the module: Pi reuses a loaded module for the sessions it
 * starts in the same working directory, subagent runs included, and each of them owns its jobs.
 */
export function installShellInspector(pi: ExtensionAPI): ShellManager {
    const shellManager = new ShellManager();
    const dock = new ShellDockContribution(shellManager);

    // Registered for the whole load: the theme consults presenters by tool name whenever it draws a
    // row, and it may itself load later or be toggled off at runtime. The release below drops them
    // with this load so a disabled or reloaded extension never leaves stale presenters behind.
    const releasePresenters = registerShellToolPresenters();

    // Registered once per load: the transcript looks the renderer up by custom type when it draws
    // the message, so a session-scoped registration would only re-register the same function.
    pi.registerMessageRenderer<BackgroundShellNotificationDetails>(
        BACKGROUND_SHELL_NOTIFICATION_TYPE,
        renderBackgroundShellNotificationBox,
    );

    let unsubscribeShellManager: (() => void) | undefined;

    let notifier: BackgroundShellNotifier | undefined;

    pi.on("session_start", (_event, ctx) => {
        // Release the old context before manager resets can notify its subscribers.
        unsubscribeShellManager?.();
        unsubscribeShellManager = undefined;
        dock.detach({ retired: true });
        // Restore the shell manager state from the session context.
        shellManager.restoreShellManager(ctx);

        dock.attach(ctx);

        unsubscribeShellManager = shellManager.subscribe((event) => {
            dock.onManagerEvent(event);
        });

        notifier?.dispose();
        notifier = registerBackgroundShellNotifications(pi, shellManager, ctx);
    });

    pi.on("session_shutdown", () => {
        // Unsubscribe before clearing: clearAllJobs() emits, and a live
        // listener would re-render the dock after it was removed.
        unsubscribeShellManager?.();
        unsubscribeShellManager = undefined;
        dock.detach();
        notifier?.dispose();
        notifier = undefined;
        shellManager.clearAllJobs(pi);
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

    // Register tools
    // The background tools only read the jobs of this load's shell manager, so they ship with the
    // wrapper that starts them; a separate extension could not see them.
    pi.registerTool(BashTool(shellManager));
    pi.registerTool(BackgroundShellTool(shellManager));
    pi.registerTool(KillBackgroundShellTool(shellManager));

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
