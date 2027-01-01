/**
 * Keys that send the message now instead of after the agent's current step.
 *
 * Pi can only queue a message while the agent works, because a model reads nothing new while it
 * replies or waits for a tool. What sending now means depends on the step:
 *
 * - The model replies: the message goes in when the reply is complete, and the tools that the reply
 *   calls are skipped. Pi leaves a reply that was cut off out of later requests, so stopping it would
 *   throw away all its thinking. Pressing the key again does stop it.
 * - Anything else, such as a running tool: the run is stopped and the next one starts with the
 *   message, what Esc and then Enter do, without having to wait in between.
 *
 * Pi has no API to submit the editor. `pi.sendUserMessage()` leaves out Pi's own commands, `!` and
 * the input history, so this goes through the editor's own submit handler, which Pi's interactive
 * mode holds.
 */
import type { AgentSession, ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ResourceScope } from "../resources/resources.ts";
import { parseKeyList } from "./keys.ts";

/** What the model gets as the result of a tool that was skipped. */
const SKIPPED_TOOL =
    "Not run: the user sent a message while you were replying. Read it first, then call the tool again if it is still needed.";

/** The private part of Pi's InteractiveMode that submits a message. */
interface InputMode {
    readonly session: Pick<AgentSession, "waitForIdle" | "clearQueue">;
    /** The handler's promise settles once the message is queued. */
    readonly editor: { readonly onSubmit?: (text: string) => void | Promise<void> };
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

    /** From the start of a turn until the model's reply is complete. Its tools run after that. */
    let replying = false;
    /** The queued message that the tools of the current reply make way for. */
    let urgent: string | undefined;
    const urgentWaits = () =>
        urgent !== undefined && mode?.getAllQueuedMessages().steering.includes(urgent) === true;

    resources.defer(pi.on("turn_start", () => void (replying = true)));
    resources.defer(
        pi.on("message_end", ({ message }) => {
            if (message.role === "assistant") replying = false;
        }),
    );
    resources.defer(
        // Pi takes a message out of the queue before this event. The same text can be queued again
        // later, with Enter, and then has to wait for the tools.
        pi.on("message_start", () => {
            if (!urgentWaits()) urgent = undefined;
        }),
    );
    resources.defer(
        pi.on("tool_call", () =>
            urgentWaits() ? { block: true, reason: SKIPPED_TOOL } : undefined,
        ),
    );

    const sendAfterReply = async (ctx: ExtensionContext, current: InputMode): Promise<void> => {
        const { session } = current;
        let text = ctx.ui.getEditorText();
        // Pi delivers one queued message per turn by default, so they go as one. A command only works
        // at the start of a message.
        if (!/^\s*[/!]/.test(text) && hasQueuedMessages(current)) {
            const { steering, followUp } = session.clearQueue();
            text = [...steering, ...followUp, text].filter((part) => part.trim()).join("\n\n");
        }
        const before = current.getAllQueuedMessages().steering.length;
        ctx.ui.setEditorText("");
        const submitted = current.editor.onSubmit?.(text);
        // This lasts as long as the shell command, and what Enter queues meanwhile is not urgent.
        if (text.trimStart().startsWith("!")) return;
        await submitted;
        if (current.session !== session) return;
        // A command that Pi ran queues nothing.
        const { steering } = current.getAllQueuedMessages();
        if (steering.length <= before) return;
        urgent = steering.at(-1);
        ctx.ui.notify(
            "Your message goes in when this reply is complete. Press the key again to stop the reply now.",
            "info",
        );
    };

    let stopping = false;
    const shortcut: Parameters<ExtensionAPI["registerShortcut"]>[1] = {
        description: "Send the message now, before the agent runs more tools",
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
            const typed = ctx.ui.getEditorText().trim() !== "";
            if (!typed && !hasQueuedMessages(mode)) return;
            if (replying && !ctx.isIdle() && (typed || !urgentWaits())) {
                await sendAfterReply(ctx, mode);
                return;
            }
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
            void mode.editor.onSubmit?.(text);
        },
    };
    for (const key of parseKeyList(keys)) pi.registerShortcut(key, shortcut);
}

const canSubmit = (mode: InputMode | undefined): mode is InputMode =>
    typeof mode?.session?.waitForIdle === "function" &&
    typeof mode.session.clearQueue === "function" &&
    typeof mode.editor?.onSubmit === "function" &&
    typeof mode.getAllQueuedMessages === "function";

function hasQueuedMessages(mode: InputMode): boolean {
    const { steering, followUp } = mode.getAllQueuedMessages();
    return steering.length + followUp.length > 0;
}
