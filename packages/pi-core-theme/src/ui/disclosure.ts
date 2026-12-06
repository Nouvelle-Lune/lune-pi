import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { hoverText, SEPARATOR, SHOW_LESS, SHOW_MORE } from "./style.ts";

/** Fits a lead and its trailing hint in `width`; the lead is truncated before the hint ever is. */
function layout(width: number, lead: string, text: string) {
    const available = Math.max(0, width);
    const joinerWidth = lead.trim() ? visibleWidth(SEPARATOR) : 0;
    const room = available - visibleWidth(text) - joinerWidth;
    // Below the hint's own width the lead and joiner give way so the row never overflows.
    const head = lead && room > 0 ? truncateToWidth(lead, room, "…") : "";
    const joiner = head.trim() ? SEPARATOR : "";
    const label = truncateToWidth(
        text,
        Math.max(0, available - visibleWidth(head) - visibleWidth(joiner)),
        "",
    );
    return { head, joiner, label };
}

function paint(theme: Theme, head: string, joiner: string, label: string, hovered: boolean) {
    const hint = hovered ? hoverText(theme, label) : theme.fg("dim", label);
    return head + (joiner ? theme.fg("dim", joiner) : "") + hint;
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
    ): string {
        const { head, joiner, label } = layout(width, lead, text);
        this.row = row;
        this.column = visibleWidth(head) + visibleWidth(joiner);
        this.length = visibleWidth(label);
        return paint(theme, head, joiner, label, hovered);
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
export function openHint(theme: Theme, width: number, lead: string, text = SHOW_LESS): string {
    const { head, joiner, label } = layout(width, lead, text);
    return paint(theme, head, joiner, label, false);
}
