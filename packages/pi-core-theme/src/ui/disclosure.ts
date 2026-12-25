import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { hoverText, SEPARATOR, SHOW_LESS, SHOW_MORE } from "./style.ts";

/** `inline` trails its lead; `right` flushes the hint to the row's right edge. */
export type DisclosureAlign = "inline" | "right";

/** A right-aligned hint keeps this much air between itself and the lead. */
const RIGHT_GAP = "  ";

interface HintRow {
    head: string;
    /** The inline layout's ` · ` joiner; the right layout separates with blanks instead. */
    joiner: string;
    /** Blanks between the head and the hint; only the right layout fills them. */
    padding: string;
    label: string;
}

/** Fits a lead and its trailing hint in `width`; the lead is truncated before the hint ever is. */
function layout(width: number, lead: string, text: string, align: DisclosureAlign): HintRow {
    const available = Math.max(0, width);

    if (align === "right") {
        const label = truncateToWidth(text, available, "");
        const labelWidth = visibleWidth(label);
        const room = available - labelWidth;

        // Without room for the gap the hint would touch its lead, so the inline row reads better.
        if (room >= visibleWidth(RIGHT_GAP)) {
            const head = lead ? truncateToWidth(lead, room - visibleWidth(RIGHT_GAP), "…") : "";

            return {
                head,
                joiner: "",
                padding: " ".repeat(available - visibleWidth(head) - labelWidth),
                label,
            };
        }
    }

    const joinerWidth = lead.trim() ? visibleWidth(SEPARATOR) : 0;
    const left = available - visibleWidth(text) - joinerWidth;
    const head = lead && left > 0 ? truncateToWidth(lead, left, "…") : "";
    const joiner = head.trim() ? SEPARATOR : "";
    const label = truncateToWidth(
        text,
        Math.max(0, available - visibleWidth(head) - visibleWidth(joiner)),
        "",
    );

    return { head, joiner, padding: "", label };
}

/** The width a right-aligned hint leaves its lead, so a lead can shed its least needed parts first. */
export function leadRoom(width: number, text: string): number {
    return Math.max(0, width - visibleWidth(text) - visibleWidth(RIGHT_GAP));
}

function paint(theme: Theme, row: HintRow, hovered: boolean) {
    const hint = hovered ? hoverText(theme, row.label) : theme.fg("dim", row.label);
    const joiner = row.joiner ? theme.fg("dim", row.joiner) : "";
    return row.head + joiner + row.padding + hint;
}

/** A clickable hint that trails its row, such as `[+] more` on a collapsed card. */
export class Disclosure {
    private row = -1;
    private column = 0;
    private length = 0;

    reset() {
        this.row = -1;
    }
    render(
        theme: Theme,
        width: number,
        row: number,
        hovered: boolean,
        lead = "",
        text = SHOW_MORE,
        align: DisclosureAlign = "inline",
    ): string {
        const hint = layout(width, lead, text, align);
        this.row = row;
        this.column =
            visibleWidth(hint.head) + visibleWidth(hint.joiner) + visibleWidth(hint.padding);
        this.length = visibleWidth(hint.label);
        return paint(theme, hint, hovered);
    }
    contains(event: TuiMouseEvent): boolean {
        return (
            event.y === this.row && event.x >= this.column && event.x < this.column + this.length
        );
    }
}

/**
 * The open state of a disclosure. An open surface closes on any click inside it, so this hint
 * only shows the state and records no target.
 */
export function openHint(
    theme: Theme,
    width: number,
    lead: string,
    text = SHOW_LESS,
    align: DisclosureAlign = "inline",
): string {
    return paint(theme, layout(width, lead, text, align), false);
}
