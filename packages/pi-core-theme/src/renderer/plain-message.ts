import {
    CustomMessageComponent,
    type ExtensionContext,
    type MarkdownTransformer,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import {
    Markdown,
    stripTerminalSequences,
    visibleWidth,
    type Component,
    type Container,
    type MarkdownTheme,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { LuneRecord } from "@lune_99/pi-lune-extensions-core/theme";
import { config, configRevision } from "../config/config.ts";
import { Disclosure } from "../ui/disclosure.ts";
import { patchMethod } from "../ui/hover.ts";
import { inkText, stageNode } from "../ui/style.ts";
import { sanitizeToolResultText } from "../utils/tool-result-sanitize.ts";
import type { ActivityInteraction } from "./activity-card.ts";
import { fitRow, foldLines, foldRow, messageTransform, RIGHT_MARGIN } from "./message-head.ts";
import { narrative } from "./narrative.ts";
import { spineRow } from "./spine-row.ts";
import {
    SPINE_GUTTER,
    SPINE_INDENT,
    SPINE_OPENS,
    spineRail,
    spineSlot,
    type SpineSlot,
} from "./spine.ts";
import { singleLine } from "./tool/summary.ts";
import { walkTranscript, type TranscriptTui } from "./transcript.ts";

type CustomMessage = ConstructorParameters<typeof CustomMessageComponent>[0];
interface CustomMessageInternals extends Container {
    message: CustomMessage;
    /** What the extension draws; without it the message shows Pi's own `box`. */
    customComponent?: Component;
    box: Component;
    markdownTheme: MarkdownTheme;
    markdownTransformers: readonly MarkdownTransformer[];
    messageId?: string;
    timestamp?: string;
    _expanded: boolean;
    rebuild(): void;
}

function plainText({ content }: CustomMessage): string {
    if (typeof content === "string") return content;
    return content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/**
 * A message by what little is known of it: ` ● subagent-notify   Task completed`, with a longer text
 * below the name. Nobody but its extension knows how much the text matters, so it is shown as a
 * message of the user's is: in full, unless it is long enough to bury the turn.
 */
class PlainMessageCard implements Component {
    private readonly context: ExtensionContext;
    private readonly interaction: ActivityInteraction;
    private readonly state: ReturnType<ActivityInteraction["state"]>;
    private readonly text: Markdown;
    /** Tells the transcript that the message is a row of its turn. */
    private readonly record: LuneRecord;
    private readonly disclosure = new Disclosure();
    private folds = false;
    private cached: { key: readonly unknown[]; lines: string[] } | undefined;

    constructor(
        context: ExtensionContext,
        interaction: ActivityInteraction,
        host: CustomMessageInternals,
    ) {
        const { message } = host;
        this.context = context;
        this.interaction = interaction;
        this.state = interaction.state(message, host._expanded);
        this.record = { title: singleLine(message.customType), status: "done", blocks: [] };
        this.text = new Markdown(
            sanitizeToolResultText(plainText(message)).trim(),
            0,
            0,
            host.markdownTheme,
            { color: (content) => context.ui.theme.fg("customMessageText", content) },
            {
                transform: messageTransform(
                    "custom",
                    host.markdownTransformers,
                    host.messageId,
                    host.timestamp,
                ),
            },
        );
    }

    invalidate(): void {
        this.cached = undefined;
        this.text.invalidate();
    }

    render(width: number): string[] {
        const slot = spineSlot();
        slot?.report?.(this.record);
        // A transcript that only asks what there is to tell takes no rows.
        if (slot?.ask || width <= 0) return [];
        if (slot) slot.seated = true;

        const { theme } = this.context.ui;
        const key = [
            width,
            theme.colors,
            configRevision(),
            this.state.expanded,
            this.interaction.hover.has(this.state),
            slot?.opens,
            slot?.continued,
        ];
        if (!this.cached?.key.every((value, index) => value === key[index]))
            this.cached = { key, lines: this.build(theme, width, slot) };
        return this.cached.lines;
    }

    private build(theme: Theme, width: number, slot: SpineSlot | undefined): string[] {
        const inner = Math.max(1, width - RIGHT_MARGIN);
        const lines = this.text.render(Math.max(1, inner - SPINE_GUTTER));
        const corner = slot?.opens ? theme.fg("accent", SPINE_OPENS) : "";
        let beside = lines.length === 0;
        const name = spineRow(
            {
                node: `${corner}${stageNode(theme, this.record.status)}`,
                label: theme.bold(inkText(theme, this.record.title)),
                names: (room) => {
                    const words = stripTerminalSequences(lines[0] ?? "").trim();
                    beside ||= lines.length === 1 && visibleWidth(words) <= room;
                    return beside ? theme.fg("customMessageText", words) : "";
                },
            },
            inner,
        );
        this.disclosure.reset();
        this.folds = false;
        if (beside) return [name];

        const { folds, shown, hidden } = foldLines(lines, this.state.expanded);
        const rows = [name, ...shown.map((line) => SPINE_INDENT + line)];
        this.folds = folds;
        if (folds)
            rows.push(
                foldRow(theme, width, this.disclosure, {
                    row: rows.length,
                    hidden,
                    hovered: this.interaction.hover.has(this.state),
                    rail: (glyph) =>
                        glyph && slot?.continued ? spineRail(theme, 1, glyph) : SPINE_INDENT,
                }),
            );
        return rows.map((row) => fitRow(row, width));
    }

    /** Only the hint toggles the fold, as on a message of the user's. */
    handleMouse(event: TuiMouseEvent) {
        if (!config.fullscreenMouse || !this.folds) return undefined;
        const { hover, expansion } = this.interaction;
        const hint = this.disclosure.contains(event);
        if (event.type === "move")
            return {
                handled: true as const,
                render: hint ? hover.focus(this.state) : hover.blur(this.state),
            };
        if (event.type !== "click" || event.button !== "left" || !hint) return undefined;
        hover.clear();
        expansion.set(this.state, !this.state.expanded, (expanded) => {
            this.state.expanded = expanded;
        });
        return { handled: true as const, render: true };
    }
}

/**
 * Tells the messages of extensions that bring no look of their own as rows of a narrative
 * transcript, in place of the box Pi draws around them. The other displays keep that box, and what
 * an extension draws itself stays as it is.
 */
export function installPlainMessages(
    context: ExtensionContext,
    getTui: () => TranscriptTui | undefined,
    interaction: ActivityInteraction,
): { refresh(): void; dispose(): void } {
    let installed = true;
    const restore = patchMethod<(this: CustomMessageInternals) => void>(
        CustomMessageComponent.prototype,
        "rebuild",
        (original) =>
            function () {
                original.call(this);
                if (!installed || !narrative() || this.customComponent) return;
                // In the place of an extension's own component, as Pi takes that out before it
                // builds the message anew.
                this.customComponent = new PlainMessageCard(context, interaction, this);
                this.removeChild(this.box);
                this.addChild(this.customComponent);
            },
    );
    /** Builds the messages anew that show Pi's box or a row in its place. */
    const refresh = () =>
        walkTranscript(getTui(), (component) => {
            if (!(component instanceof CustomMessageComponent)) return;
            const message = component as unknown as CustomMessageInternals;
            const { customComponent: drawn } = message;
            if (!drawn || drawn instanceof PlainMessageCard) message.rebuild();
        });
    refresh();

    return {
        refresh,
        dispose() {
            installed = false;
            refresh();
            restore();
        },
    };
}
