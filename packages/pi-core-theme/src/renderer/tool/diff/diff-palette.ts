import type { Theme } from "@earendil-works/pi-coding-agent";
import { ansi256ToRgb } from "../../../utils/ansi-color.ts";
import type { DiffSpan } from "./diff-inline.ts";

type Rgb = readonly [red: number, green: number, blue: number];

/** Codes for the background of a changed line, and of the words in it that changed. */
export interface ChangeColors {
    row: string;
    words: string;
}
export interface DiffPalette {
    add: ChangeColors;
    remove: ChangeColors;
}

// Row tints prefer the active palette's diff/status surfaces; inline highlights mix toward the foreground.
const ROW_BACKGROUND_MIX_RATIO = 0.14;
const INLINE_EMPHASIS_MIX_RATIO = 0.24;

/** The color a theme code stands for; undefined for the terminal's own color. */
function parseColor(ansi: string): Rgb | undefined {
    const rgb = /\x1b\[[34]8;2;(\d+);(\d+);(\d+)m/.exec(ansi);
    if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    const indexed = /\x1b\[[34]8;5;(\d+)m/.exec(ansi);
    return indexed ? ansi256ToRgb(Number(indexed[1])) : undefined;
}

function mix(base: Rgb, tint: Rgb, ratio: number): Rgb {
    const channel = (index: 0 | 1 | 2) => base[index] * (1 - ratio) + tint[index] * ratio;
    return [channel(0), channel(1), channel(2)];
}

function backgroundCode(color: Rgb): string {
    return `\x1b[48;2;${color.map(Math.round).join(";")}m`;
}

function sameColor(left: Rgb, right: Rgb): boolean {
    return left.every((channel, index) => channel === right[index]);
}

export function resolveDiffPalette(theme: Theme): DiffPalette {
    // The neutral tool surface is closest to the terminal background diffs usually sit on.
    const base = parseColor(theme.getBgAnsi("toolPendingBg")) ??
        parseColor(theme.getBgAnsi("userMessageBg")) ??
        parseColor(theme.getBgAnsi("toolSuccessBg")) ?? [32, 35, 42];
    const change = (
        surface: "toolSuccessBg" | "toolErrorBg",
        text: "toolDiffAdded" | "toolDiffRemoved",
        fallback: Rgb,
    ): ChangeColors => {
        const tint = parseColor(theme.getFgAnsi(text)) ?? fallback;
        const own = parseColor(theme.getBgAnsi(surface));
        const row = own && !sameColor(own, base) ? own : mix(base, tint, ROW_BACKGROUND_MIX_RATIO);
        return {
            row: backgroundCode(row),
            words: backgroundCode(mix(row, tint, INLINE_EMPHASIS_MIX_RATIO)),
        };
    };
    return {
        add: change("toolSuccessBg", "toolDiffAdded", [88, 173, 88]),
        remove: change("toolErrorBg", "toolDiffRemoved", [196, 98, 98]),
    };
}

/** Sets the changed words of a line off; `styled` shows the text that the spans were taken from. */
export function highlightWords(
    styled: string,
    spans: readonly DiffSpan[],
    colors: ChangeColors,
): string {
    let output = "";
    let column = 0;
    let next = 0;
    let inside = false;
    for (let index = 0; index < styled.length; ) {
        if (styled[index] === "\x1b") {
            const end = styled.indexOf("m", index) + 1;
            output += styled.slice(index, end);
            index = end;
            continue;
        }
        if (inside && column === spans[next]!.end) {
            output += colors.row;
            inside = false;
            next++;
        }
        if (!inside && column === spans[next]?.start) {
            output += colors.words;
            inside = true;
        }
        output += styled[index]!;
        index++;
        column++;
    }
    return inside ? `${output}${colors.row}` : output;
}

export function resolveShikiTheme(theme: Theme): string {
    const background =
        parseColor(theme.getBgAnsi("toolSuccessBg")) ??
        parseColor(theme.getBgAnsi("toolPendingBg")) ??
        parseColor(theme.getBgAnsi("userMessageBg"));
    if (!background) return "github-dark";
    const [red, green, blue] = background;
    const luminance = (red * 299 + green * 587 + blue * 114) / 1000;
    return luminance >= 128 ? "github-light" : "github-dark";
}
