/**
 * Keeps the messages that a compaction replaced on screen.
 *
 * Pi draws the chat from the entries that the model still gets, so a compaction takes everything
 * it replaced off the screen, and Pi has no option for that. The session keeps every entry, so
 * this wraps the two methods of Pi's interactive mode that draw entries and gives them the whole
 * branch. The model's context is built elsewhere and stays as compacted.
 */
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { coreSettings } from "../core/settings.ts";
import type { ResourceScope } from "../resources/resources.ts";
import { observeSettingsBinding, type SettingsBinding } from "../settings/binding.ts";

type DrawEntries = (this: ChatMode, entries: SessionEntry[], options?: object) => void;
type DrawKeptEntries = (this: ChatMode, entries: SessionEntry[], tokensBefore: number) => void;

/** The private part of Pi's InteractiveMode that draws the chat. */
interface ChatMode {
    readonly sessionManager: { getBranch(): SessionEntry[] };
    /** Draws a list of entries; a full draw starts with the latest compaction. */
    renderSessionEntries: DrawEntries;
    /** Draws what a compaction in this session kept; Pi adds the summary below it. */
    renderKeptEntriesBelowNotice: DrawKeptEntries;
    rebuildChatFromMessages(): void;
}

export interface CompactedMessagesOptions {
    readonly interactiveMode: { readonly prototype: object };
    readonly settings: SettingsBinding<typeof coreSettings.schema>;
    /** Applies until the session's own settings are ready, because Pi draws a resumed or reloaded chat first. */
    readonly initial: boolean;
}

export function installCompactedMessages(
    pi: ExtensionAPI,
    resources: ResourceScope,
    { interactiveMode, settings, initial }: CompactedMessagesOptions,
): void {
    const chat = new ChatHistory(interactiveMode.prototype, initial);
    resources.use(chat);

    let redrawDue = false;
    const redraw = (ctx: ExtensionContext) => {
        // A redraw during a run would drop the reply that is still streaming.
        redrawDue = !ctx.isIdle();
        if (!redrawDue) chat.redraw();
    };
    resources.defer(() => {
        redrawDue = false;
    });
    resources.defer(
        pi.on("agent_settled", (_event, ctx) => {
            // Pi moves the output of `!` commands into the chat right after this event.
            setImmediate(() => {
                if (redrawDue) redraw(ctx);
            });
        }),
    );

    resources.defer(
        observeSettingsBinding(settings, (state) => {
            if (state?.status !== "ready") return;
            const { context, view } = state;
            if (context.mode !== "tui") {
                chat.dispose();
                return;
            }
            const apply = () => {
                const show = view.get("showCompactedMessages");
                if (show === chat.showCompacted) return;
                chat.showCompacted = show;
                if (show && !chat.supported)
                    context.ui.notify(
                        "This version of Pi draws the chat in a way that Lune Core does not know, so compacted messages stay hidden.",
                        "warning",
                    );
                redraw(context);
            };
            view.subscribe(apply);
            apply();
        }),
    );
}

class ChatHistory {
    showCompacted: boolean;
    readonly supported: boolean;
    /** Known from the first draw on. */
    private mode: ChatMode | undefined;
    private readonly restore: (() => void)[] = [];

    constructor(prototype: object, showCompacted: boolean) {
        this.showCompacted = showCompacted;
        const target = prototype as ChatMode;
        this.supported = [
            target.renderSessionEntries,
            target.renderKeptEntriesBelowNotice,
            target.rebuildChatFromMessages,
        ].every((method) => typeof method === "function");
        if (!this.supported) return;

        // eslint-disable-next-line @typescript-eslint/no-this-alias -- The wrappers are called on Pi's mode.
        const history = this;
        this.wrap(
            target,
            "renderSessionEntries",
            (original) =>
                function (entries, options) {
                    history.mode = this;
                    original.call(
                        this,
                        history.showCompacted ? wholeBranch(this, entries) : entries,
                        options,
                    );
                },
        );
        this.wrap(
            target,
            "renderKeptEntriesBelowNotice",
            (original) =>
                function (entries, tokensBefore) {
                    if (history.showCompacted)
                        this.renderSessionEntries([...replacedEntries(this, entries), ...entries]);
                    else original.call(this, entries, tokensBefore);
                },
        );
    }

    redraw(): void {
        if (this.mode && latestCompaction(this.mode.sessionManager.getBranch()) >= 0)
            this.mode.rebuildChatFromMessages();
    }

    dispose(): void {
        // Another load of Core can have wrapped these methods since, and then still calls them.
        this.showCompacted = false;
        this.mode = undefined;
        for (const restore of this.restore.splice(0).reverse()) restore();
    }

    private wrap<K extends "renderSessionEntries" | "renderKeptEntriesBelowNotice">(
        target: ChatMode,
        name: K,
        wrapper: (original: ChatMode[K]) => ChatMode[K],
    ): void {
        const original = target[name];
        const wrapped = wrapper(original);
        target[name] = wrapped;
        this.restore.push(() => {
            if (target[name] === wrapped) target[name] = original;
        });
    }
}

const latestCompaction = (branch: readonly SessionEntry[]): number =>
    branch.findLastIndex((entry) => entry.type === "compaction");

/** For a full draw, every entry in the order it happened; other draws stay as they are. */
function wholeBranch(mode: ChatMode, entries: SessionEntry[]): SessionEntry[] {
    if (entries[0]?.type !== "compaction") return entries;
    const branch = mode.sessionManager.getBranch();
    return branch[latestCompaction(branch)]?.id === entries[0].id ? branch : entries;
}

/** What stands before the latest compaction and is not among the entries it kept. */
function replacedEntries(mode: ChatMode, kept: readonly SessionEntry[]): SessionEntry[] {
    const branch = mode.sessionManager.getBranch();
    const keptIds = new Set(kept.map((entry) => entry.id));
    return branch.slice(0, latestCompaction(branch)).filter((entry) => !keptIds.has(entry.id));
}
