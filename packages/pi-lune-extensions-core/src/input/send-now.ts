/**
 * Keys that send the message now instead of after the agent's current step.
 *
 * Pi can only queue a message while the agent works. A model reads nothing new while it answers or
 * waits for a tool, so sending now means stopping the run and starting the next one with the
 * message: what Esc and then Enter do, without having to wait in between.
 *
 * Pi has no API to submit the editor. `pi.sendUserMessage()` leaves out Pi's own commands, `!` and
 * the input history, so this goes through the editor's own submit handler, which Pi's interactive
 * mode holds.
 */
import type { AgentSession, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { EditorComponent } from "@earendil-works/pi-tui";
import type { ResourceScope } from "../resources/resources.ts";
import { parseKeyList } from "./keys.ts";

/** The private part of Pi's InteractiveMode that submits a message. */
interface InputMode {
    readonly session: Pick<AgentSession, "waitForIdle">;
    readonly editor: Pick<EditorComponent, "onSubmit">;
    /** Also has the messages queued during a compaction, which `ctx.hasPendingMessages()` leaves out. */
    getAllQueuedMessages(): Record<"steering" | "followUp", readonly string[]>;
    /** Runs for every session and reload, before a shortcut can be pressed. */
    setupExtensionShortcuts: (this: InputMode, ...args: unknown[]) => void;
}

export interface SendNowOptions {
    readonly interactiveMode: { readonly prototype: object };
    /** See `parseKeyList`. */
    readonly keys: string;
}

export function installSendNow(
    pi: ExtensionAPI,
    resources: ResourceScope,
    { interactiveMode, keys }: SendNowOptions,
): void {
    const prototype = interactiveMode.prototype as InputMode;
    const original = prototype.setupExtensionShortcuts;
    let mode: InputMode | undefined;
    if (typeof original === "function") {
        const wrapped: InputMode["setupExtensionShortcuts"] = function (...args) {
            // eslint-disable-next-line @typescript-eslint/no-this-alias -- Pi calls the wrapper on its mode.
            mode = this;
            original.apply(this, args);
        };
        prototype.setupExtensionShortcuts = wrapped;
        resources.defer(() => {
            mode = undefined;
            // Another load of Core can have wrapped the method since, and then still calls this one.
            if (prototype.setupExtensionShortcuts === wrapped)
                prototype.setupExtensionShortcuts = original;
        });
    }

    let stopping = false;
    const shortcut: Parameters<ExtensionAPI["registerShortcut"]>[1] = {
        description: "Send the message now and stop what the agent is doing",
        handler: async (ctx) => {
            // The text waits in the editor while the agent stops, so it is sent already.
            if (stopping) return;
            if (!canSubmit(mode)) {
                ctx.ui.notify(
                    "This version of Pi takes messages in a way that Lune Core does not know. Press Esc and then Enter instead.",
                    "warning",
                );
                return;
            }
            if (ctx.ui.getEditorText().trim() === "" && !hasQueuedMessages(mode)) return;
            const { session } = mode;
            if (!ctx.isIdle()) {
                stopping = true;
                try {
                    ctx.abort();
                    await session.waitForIdle();
                } finally {
                    stopping = false;
                }
                // Another session took over the editor in the meantime.
                if (mode?.session !== session) return;
            }
            // Enter can queue a message for a run that is stopping and never reads it. Pi's abort
            // moves queued messages into the editor.
            if (hasQueuedMessages(mode)) ctx.abort();
            const text = ctx.ui.getEditorText();
            ctx.ui.setEditorText("");
            mode.editor.onSubmit?.(text);
        },
    };
    for (const key of parseKeyList(keys)) pi.registerShortcut(key, shortcut);
}

const canSubmit = (mode: InputMode | undefined): mode is InputMode =>
    typeof mode?.session?.waitForIdle === "function" &&
    typeof mode.editor?.onSubmit === "function" &&
    typeof mode.getAllQueuedMessages === "function";

function hasQueuedMessages(mode: InputMode): boolean {
    const { steering, followUp } = mode.getAllQueuedMessages();
    return steering.length + followUp.length > 0;
}
