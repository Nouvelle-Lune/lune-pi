import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import { dockMoon } from "@lune_99/pi-lune-extensions-core/dock";

import type { Standing } from "./status.ts";

/**
 * One mark means the same in the transcript, on the input box, in the Dock and in the panel.
 *
 * The first two are one star that lights up. Terminal fonts that lack them take both from the same
 * other font, so they keep one size.
 */
export const OPEN_MARK = "✧";
export const MET_MARK = "✸";
export const NEED_MARK = "?";
export const FAILED_MARK = "✕";

/**
 * How the Dock item and the panel show a goal, with the colors of the other Dock items: a yellow
 * moon at work, the accent when it asks. Read the mark on every render, because the moon turns.
 */
export function signOf(standing: Standing): { mark: string; tone: ThemeColor } {
    switch (standing) {
        case "working":
            return { mark: dockMoon(), tone: "warning" };
        case "waiting":
            return { mark: OPEN_MARK, tone: "muted" };
        case "blocked":
            return { mark: NEED_MARK, tone: "accent" };
        case "stalled":
        case "paused":
            return { mark: OPEN_MARK, tone: "warning" };
        case "failed":
            return { mark: FAILED_MARK, tone: "error" };
        case "met":
            return { mark: MET_MARK, tone: "success" };
        case "ended":
            return { mark: "○", tone: "dim" };
    }
}
