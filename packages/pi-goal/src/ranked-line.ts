import { visibleWidth } from "@earendil-works/pi-tui";

/** A part of a one-line summary. The lowest rank is the first to go when the line is too long. */
export interface RankedPart {
    text: string;
    rank: number;
}

/**
 * The richest line that fits, made of whole parts only. Undefined when not even `compose([])`
 * fits.
 */
export function fitRanked(
    parts: readonly RankedPart[],
    width: number,
    compose: (texts: readonly string[]) => string,
): string | undefined {
    const line = compose(parts.map(({ text }) => text));
    if (visibleWidth(line) <= width) return line;
    if (parts.length === 0) return undefined;
    const lowest = Math.min(...parts.map(({ rank }) => rank));
    const last = parts.findLastIndex(({ rank }) => rank === lowest);
    return fitRanked(parts.toSpliced(last, 1), width, compose);
}
