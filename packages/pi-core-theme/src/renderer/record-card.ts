import type { Theme } from "@earendil-works/pi-coding-agent";
import {
    truncateToWidth,
    visibleWidth,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { config, configRevision } from "../config/config.ts";
import type { LuneRecord } from "@lune_99/pi-lune-extensions-core/theme";
import { Disclosure, openHint } from "../ui/disclosure.ts";
import {
    hoverText,
    meta,
    normalizeTone,
    SHOW_LESS,
    SHOW_MORE,
    stageText,
    statusMark,
    validStage,
} from "../ui/style.ts";
import type { ActivityInteraction } from "./activity-card.ts";
import { renderBlocks } from "./blocks.ts";
import { framedRow, HIDDEN_OUTPUT } from "./cards.ts";
import { spineSlot } from "./spine.ts";
import { animationFrame } from "./tool/activity.ts";
import { singleLine } from "./tool/summary.ts";

const COLLAPSED_INDENT = "   ";
const DETAIL_GAP = "  ";

export class RecordCard implements Component {
    private readonly record: LuneRecord;
    private readonly theme: Theme;
    private readonly interaction: ActivityInteraction | undefined;
    private readonly state: ReturnType<ActivityInteraction["state"]>;
    private readonly outputTarget: object;
    private readonly disclosure = new Disclosure();
    private outputRow = -1;
    private rendered: { key: unknown[]; lines: string[] } | undefined;

    constructor(
        record: LuneRecord,
        expanded: boolean,
        theme: Theme,
        surface?: { key: object; interaction: ActivityInteraction },
    ) {
        this.record = record;
        this.theme = theme;
        this.interaction = surface?.interaction;
        this.state = surface?.interaction.state(surface.key, expanded) ?? {
            host: expanded,
            expanded,
            outputs: new Map(),
        };
        this.outputTarget = this.state.outputs.get(0) ?? {};
        this.state.outputs.set(0, this.outputTarget);
    }

    invalidate() {
        this.rendered = undefined;
    }

    render(width: number): string[] {
        let title = "";
        try {
            spineSlot()?.report?.(this.record);
            title = singleLine(this.record?.title);
            const key = [
                width,
                this.theme.colors,
                configRevision(),
                this.record.status === "running" && animationFrame(),
                this.state.expanded,
                this.interaction?.hover.has(this.state),
                this.interaction?.hover.has(this.outputTarget),
            ];
            const previous = this.rendered?.key;
            if (previous?.every((value, index) => value === key[index]))
                return this.rendered!.lines;
            const lines = this.lines(width, title);
            this.rendered = { key, lines };
            return lines;
        } catch {
            this.invalidate();
            this.disclosure.reset();
            this.outputRow = -1;
            return [singleLine(truncateToWidth(title, width, "…"))];
        }
    }

    handleMouse(event: TuiMouseEvent) {
        const interaction = this.interaction;
        if (!interaction || !config.fullscreenMouse || !this.rendered) return undefined;
        const { hover } = interaction;
        const expanded = this.state.expanded;
        const hint = !expanded && this.disclosure.contains(event);
        const output = expanded && this.outputRow === event.y;
        if (event.type === "move") {
            let changed: boolean;
            if (output) changed = hover.focus(this.outputTarget);
            else if (hint) changed = hover.focus(this.state);
            else changed = hover.blur(this.state) || hover.blur(this.outputTarget);
            return { handled: true as const, render: changed };
        }
        if (event.type !== "click" || event.button !== "left") return undefined;
        if (output) {
            const { fullOutput, title, blocks } = this.record;
            hover.clear();
            const outputTitle =
                typeof fullOutput?.title === "string"
                    ? singleLine(fullOutput.title)
                    : `${singleLine(title)} · full output`;
            interaction.openOutput(outputTitle, () => {
                if (typeof fullOutput?.text === "string") return fullOutput.text;
                return blocks
                    .flatMap((block) =>
                        (block?.kind === "text" || block?.kind === "markdown") &&
                        typeof block.text === "string"
                            ? [block.text]
                            : [],
                    )
                    .join("\n\n");
            });
            return { handled: true as const, render: true };
        }
        const blocks = this.record.blocks;
        if (!Array.isArray(blocks) || !blocks.length || (!expanded && !hint)) return undefined;
        hover.clear();
        interaction.expansion.set(this.state, !expanded, (next) => {
            this.state.expanded = next;
        });
        return { handled: true as const, render: true };
    }

    private heading(width: number, hint: string, title: string): string {
        const { theme, record } = this;
        const stage = validStage(record.stage);
        const styledTitle = theme.bold(
            stage ? stageText(theme, stage, title) : theme.fg("toolTitle", title),
        );
        const summary = singleLine(record.summary);
        const lead = `${statusMark(record.status, theme)} ${styledTitle}${summary ? `  ${theme.fg("muted", summary)}` : ""}`;
        const fact = singleLine(record.detail);
        if (!fact) return lead;
        const detail =
            record.detailTone === undefined
                ? meta(theme, [fact])
                : theme.fg(normalizeTone(record.detailTone, "dim"), fact);
        const reserve = hint ? DETAIL_GAP.length + visibleWidth(hint) : 0;
        const leftWidth = width - reserve - DETAIL_GAP.length - visibleWidth(detail);
        const left = leftWidth > 0 ? truncateToWidth(lead, leftWidth, "…", true) : lead;
        return left + DETAIL_GAP + detail;
    }

    private lines(width: number, title: string): string[] {
        const { theme, record } = this;
        const blocks = record.blocks;
        const safeWidth = Math.max(1, width - 1);
        const expanded = this.state.expanded;
        const inner = Math.max(1, expanded ? width - 3 : safeWidth - COLLAPSED_INDENT.length);
        const hover = this.interaction?.hover;
        const showHint = hover && Array.isArray(blocks) && blocks.length > 0;
        this.disclosure.reset();
        this.outputRow = -1;
        if (!expanded) {
            const heading = this.heading(safeWidth, showHint ? SHOW_MORE : "", title);
            const lines = [
                showHint
                    ? this.disclosure.render(
                          theme,
                          safeWidth,
                          0,
                          hover.has(this.state),
                          heading,
                          undefined,
                          "right",
                      )
                    : truncateToWidth(heading, safeWidth, "…"),
            ];
            const body = renderBlocks(theme, record.collapsedBlocks ?? [], inner);
            for (const line of body.lines)
                lines.push(truncateToWidth(COLLAPSED_INDENT + line, safeWidth, ""));
            return lines;
        }

        const heading = this.heading(inner, showHint ? SHOW_LESS : "", title);
        const body = renderBlocks(theme, blocks, inner);
        const lines = [showHint ? openHint(theme, inner, heading, undefined, "right") : heading];
        for (const line of body.lines) lines.push(line);
        if (body.truncated && hover) {
            this.outputRow = lines.length;
            const label = truncateToWidth(HIDDEN_OUTPUT, inner);
            lines.push(
                hover.has(this.outputTarget) ? hoverText(theme, label) : theme.fg("dim", label),
            );
        }
        return lines.map((line) => framedRow(theme, line, width));
    }
}
