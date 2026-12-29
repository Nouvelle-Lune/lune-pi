import type { Theme } from "@earendil-works/pi-coding-agent";
import {
    truncateToWidth,
    visibleWidth,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { config, configRevision } from "../config/config.ts";
import type { LuneRecord } from "@lune_99/pi-lune-extensions-core/theme";
import { Disclosure, leadRoom, openHint } from "../ui/disclosure.ts";
import {
    hoverText,
    meta,
    normalizeTone,
    SHOW_LESS,
    SHOW_MORE,
    stageNode,
    stageText,
    statusMark,
    validStage,
} from "../ui/style.ts";
import type { ActivityInteraction } from "./activity-card.ts";
import { renderBlocks } from "./blocks.ts";
import { framedRow, HIDDEN_OUTPUT } from "./cards.ts";
import { narrative } from "./narrative.ts";
import { spineBox, spineRow } from "./spine-row.ts";
import { SPINE_GUTTER, SPINE_INDENT, SPINE_OPENS, spineSlot } from "./spine.ts";
import { animationFrame } from "./tool/activity.ts";
import { fitSummary, singleLine } from "./tool/summary.ts";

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
            const slot = narrative() ? spineSlot() : undefined;
            slot?.report?.(this.record);
            // A transcript that only asks what there is to tell takes no rows.
            if (slot?.ask) return [];
            title = singleLine(this.record?.title);
            if (slot) slot.seated = true;
            const key = [
                width,
                this.theme.colors,
                configRevision(),
                this.record.status === "running" && animationFrame(),
                this.state.expanded,
                this.interaction?.hover.has(this.state),
                this.interaction?.hover.has(this.outputTarget),
                !!slot,
                slot?.opens,
            ];
            const previous = this.rendered?.key;
            if (previous?.every((value, index) => value === key[index]))
                return this.rendered!.lines;
            const lines = slot ? this.seated(width, title, !!slot.opens) : this.lines(width, title);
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

    private title(title: string): string {
        const { theme, record } = this;
        const stage = validStage(record.stage);
        return theme.bold(stage ? stageText(theme, stage, title) : theme.fg("toolTitle", title));
    }

    private detail(): string {
        const { theme, record } = this;
        const fact = singleLine(record.detail);
        if (!fact) return "";
        return record.detailTone === undefined
            ? meta(theme, [fact])
            : theme.fg(normalizeTone(record.detailTone, "dim"), fact);
    }

    private heading(width: number, hint: string, title: string): string {
        const { theme, record } = this;
        const summary = singleLine(record.summary);
        const lead = `${statusMark(record.status, theme)} ${this.title(title)}${summary ? `  ${theme.fg("muted", summary)}` : ""}`;
        const detail = this.detail();
        if (!detail) return lead;
        const reserve = hint ? DETAIL_GAP.length + visibleWidth(hint) : 0;
        const leftWidth = width - reserve - DETAIL_GAP.length - visibleWidth(detail);
        const left = leftWidth > 0 ? truncateToWidth(lead, leftWidth, "…", true) : lead;
        return left + DETAIL_GAP + detail;
    }

    /** The row under an open record that leads to all of its output. */
    private hiddenOutput(width: number): string {
        const { theme } = this;
        const label = truncateToWidth(HIDDEN_OUTPUT, width);
        return this.interaction?.hover.has(this.outputTarget)
            ? hoverText(theme, label)
            : theme.fg("dim", label);
    }

    /**
     * The record as a row of the spine, ` ● Tool review   −14 calls`, with its blocks in a box
     * below once it is open. The gutter beside them stays blank for the line of the turn, which
     * starts at the row itself when the record `opens` it.
     */
    private seated(width: number, title: string, opens: boolean): string[] {
        const { theme, record } = this;
        const { blocks } = record;
        const { expanded } = this.state;
        const hover = this.interaction?.hover;
        const safeWidth = Math.max(1, width - 1);
        const hint = hover && Array.isArray(blocks) && blocks.length > 0;
        const shown = expanded ? SHOW_LESS : SHOW_MORE;
        const rowWidth = hint ? Math.max(1, leadRoom(safeWidth, shown)) : safeWidth;
        const corner = opens ? theme.fg("accent", SPINE_OPENS) : "";
        const parts = {
            node: `${corner}${stageNode(theme, record.status, validStage(record.stage))}`,
            label: this.title(title),
            names: (room: number) =>
                theme.fg("muted", fitSummary(singleLine(record.summary), room, 0)),
        };
        const told = spineRow(parts, rowWidth);
        const detail = this.detail();
        // The outcome says more than the detail, which only shows beside all of it.
        const fits = visibleWidth(told + DETAIL_GAP + detail) <= rowWidth;
        const row = detail && fits ? spineRow({ ...parts, right: detail }, rowWidth) : told;
        this.disclosure.reset();
        this.outputRow = -1;
        if (!expanded) {
            const body = renderBlocks(
                theme,
                record.collapsedBlocks ?? [],
                Math.max(1, safeWidth - SPINE_GUTTER),
            );
            return [
                hint
                    ? this.disclosure.render(
                          theme,
                          safeWidth,
                          0,
                          hover.has(this.state),
                          row,
                          undefined,
                          "right",
                      )
                    : row,
                ...body.lines.map((line) => truncateToWidth(SPINE_INDENT + line, safeWidth, "")),
            ];
        }
        const heading = hint ? openHint(theme, safeWidth, row, undefined, "right") : row;
        const box = spineBox(
            theme,
            width,
            (room) => {
                const body = renderBlocks(theme, blocks, room);
                if (!body.truncated || !hover) return body.lines;
                this.outputRow = 1 + body.lines.length;
                return [...body.lines, this.hiddenOutput(room)];
            },
            SPINE_INDENT,
        );
        return [heading, ...box];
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
            lines.push(this.hiddenOutput(inner));
        }
        return lines.map((line) => framedRow(theme, line, width));
    }
}
