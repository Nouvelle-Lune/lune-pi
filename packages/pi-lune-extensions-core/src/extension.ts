/**
 * Optional Pi package entry for the shared command, Core's own settings section, `@` session
 * mentions, the chat that keeps compacted messages and the keys that send a message now.
 *
 * SDK consumers do not need this extension for Host discovery or settings storage.
 * Consumer plugins register their own sections; this entry owns only Core's Settings
 * binding and Panel registration. It opts into /panel/tui and terminal peers. Session
 * mentions, the chat change and the keys live only behind this entry, so importing the SDK
 * never activates them.
 */
import { InteractiveMode } from "@earendil-works/pi-coding-agent";
import { Value } from "typebox/value";
import { corePanel } from "./core/panel.ts";
import { coreSettings } from "./core/settings.ts";
import { installCompactedMessages } from "./history/compacted-messages.ts";
import { installSendNow } from "./input/send-now.ts";
import { registerSettingsPanel } from "./panel/registration.ts";
import { openSettingsPanel } from "./panel/tui.ts";
import { scopedExtension } from "./resources/scoped-extension.ts";
import { installMentions } from "./mention/index.ts";
import { megabytes } from "./mention/budget.ts";
import { readGlobalSettings } from "./settings/acquire.ts";
import { bindSettings } from "./settings/binding.ts";

/** Unreadable settings count as the defaults here; the binding reports them when the session starts. */
const settingsAtLoad = () =>
    readGlobalSettings(coreSettings).catch(() => Value.Create(coreSettings.schema));

/**
 * Register the shared command without acquiring any consumer's configuration.
 *
 * An optional trimmed argument selects a registered section ID. RPC/print callers
 * receive a warning instead of opening terminal UI; unknown TUI sections propagate
 * the renderer's error rather than silently choosing another extension.
 */
export default scopedExtension(async (pi, resources) => {
    const settings = resources.use(bindSettings(pi, coreSettings));
    resources.use(registerSettingsPanel(corePanel, settings));
    pi.registerCommand("lune-core-settings", {
        description: "Open unified Lune extension settings with TUI previews",
        handler: async (args, ctx) => {
            if (ctx.mode !== "tui") {
                ctx.ui.notify("Lune settings require interactive TUI mode", "warning");
                return;
            }
            await openSettingsPanel(ctx, { section: args.trim() || undefined });
        },
    });
    installMentions(pi, resources, {
        indexBudget: async (ctx) =>
            megabytes((await settings.view(ctx)).get("mention").cacheSizeMB),
    });
    const { showCompactedMessages, sendNowKeys } = await settingsAtLoad();
    installCompactedMessages(pi, resources, {
        interactiveMode: InteractiveMode,
        settings,
        initial: showCompactedMessages,
    });
    installSendNow(pi, resources, { interactiveMode: InteractiveMode, keys: sendNowKeys });
});
