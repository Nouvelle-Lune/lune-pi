import type { Theme } from "@earendil-works/pi-coding-agent";
import { foregroundAnsi, mixColors, visibleWidth } from "@earendil-works/pi-tui";
import type { CompactionProgress } from "@lune_99/pi-lune-extensions-core/theme";
import { formatSeconds } from "../renderer/narrative.ts";
import { singleLine } from "../renderer/tool/summary.ts";
import { formatTokens } from "../utils/format-tokens.ts";
import {
    COMPACTION_MARK,
    moonlightColor,
    SEPARATOR,
    stageColor,
    stageText,
    turningMoon,
} from "./style.ts";

const ELLIPSIS = "…";
const LINE = "─";
const LIT_LINE = "━";
const FOREGROUND_RESET = "\x1b[39m";

/** Light runs from both corners to the mark once in this long. */
const LOOP_MS = 1500;
/** Above 1 the light speeds up on its way, as if it fell into the mark. */
const PULL = 1.7;
/** How many columns the light trails behind its head. */
const TAIL = 16;
/** From this brightness on the light is drawn as a heavy line. */
const HEAVY_FROM = 0.75;
/** Where the trail stops rising to the compaction color and its head starts to rise to moonlight. */
const HEAD_FROM = 0.6;
/** How fast the mark calms down after the light has reached it. */
const FLASH_MS = 420;
const LIGHT_STEPS = 32;
/** Columns each side keeps for the light, so the label shortens before the movement is gone. */
const MIN_SIDE = 3;

/** A part of the label; the one with the lowest `keep` gives way first. */
interface Detail {
    readonly text: string;
    readonly keep: number;
}

interface Cell {
    readonly color: string;
    readonly glyph: string;
}

interface Label {
    readonly mark: string;
    readonly word: string;
    readonly details: readonly Detail[];
}

function paint(cells: readonly Cell[]): string {
    let line = "";
    let current = "";
    for (const { color, glyph } of cells) {
        if (color !== current) line += color;
        line += glyph;
        current = color;
    }
    return line && line + FOREGROUND_RESET;
}

function composeLabel(theme: Theme, { mark, word, details }: Label, room: number): string {
    const separator = theme.fg("dim", SEPARATOR);
    const shown = [...details];
    for (;;) {
        const told = shown.map(({ text }) => text).join(separator);
        const label = ` ${mark} ${word}${told && ` ${told}`} `;
        if (visibleWidth(label) <= room) return label;
        if (!shown.length) return ` ${mark} `;
        const least = Math.min(...shown.map(({ keep }) => keep));
        shown.splice(
            shown.findIndex(({ keep }) => keep === least),
            1,
        );
    }
}

/**
 * The top edge of the input box during one compaction. While an extension works through something it
 * can count, the edge fills from both corners and meets at the mark when the work is done. The summary
 * has no measure, so light runs from the corners into the mark for as long as it is written.
 */
export class CompactionEdge {
    private readonly tokens: number | undefined;
    private readonly cancelKey: string;
    private readonly startedAt: number;
    private summaryStart: number | undefined;
    private colors?: Theme["colors"];
    private light: string[] = [];

    /** `tokens` is the context being compacted, if Pi knows its size. */
    constructor(tokens: number | undefined, cancelKey: string, startedAt = Date.now()) {
        this.tokens = tokens;
        this.cancelKey = cancelKey;
        this.startedAt = startedAt;
    }

    /** The edge between its corners. `hiddenLines` counts the input scrolled out above it. */
    render(
        theme: Theme,
        width: number,
        hiddenLines: number,
        progress: CompactionProgress | undefined,
        clock = Date.now(),
    ): string {
        // The system can set its clock back, and a time before the start has no place on the edge.
        const now = Math.max(clock, this.summaryStart ?? this.startedAt);
        const task = progress?.task;
        if (task) this.summaryStart = undefined;
        else this.summaryStart ??= now;

        const hidden =
            hiddenLines > 0
                ? ` ${theme.fg("muted", `↑ ${hiddenLines} more`)} ${theme.fg("border", LINE + LINE)}`
                : "";
        const room = width - visibleWidth(hidden);
        const end = this.end(theme, progress, now);
        const label = composeLabel(
            theme,
            task ? this.taskLabel(theme, task, end) : this.summaryLabel(theme, now, end),
            room - 2 * MIN_SIDE,
        );
        const sides = Math.max(0, room - visibleWidth(label));
        const left = Math.floor(sides / 2);
        const side = task
            ? (length: number) => this.filled(theme, length, task)
            : (length: number) => this.lit(theme, length, now);

        return paint(side(left)) + label + paint(side(sides - left).reverse()) + hidden;
    }

    private taskLabel(
        theme: Theme,
        { label, completed, total }: NonNullable<CompactionProgress["task"]>,
        end: readonly Detail[],
    ): Label {
        const count = total > 0 ? theme.fg("text", `${completed}/${total}`) : undefined;
        return {
            mark: theme.bold(stageText(theme, "thinking", turningMoon())),
            word: stageText(theme, "thinking", singleLine(label) + ELLIPSIS),
            details: [...(count ? [{ text: count, keep: 4 }] : []), ...end],
        };
    }

    private summaryLabel(theme: Theme, now: number, end: readonly Detail[]): Label {
        const violet = theme.colors.customMessageLabel;
        const since = now - this.summaryStart!;
        // Nothing has reached the mark yet in the first round.
        const flash = since < LOOP_MS ? 0 : Math.exp(-(since % LOOP_MS) / FLASH_MS);
        const fg = flash ? mixColors(violet, moonlightColor(theme), flash, "srgb") : violet;
        const size =
            this.tokens === undefined
                ? undefined
                : theme.fg("text", `${formatTokens(this.tokens)} tokens`);
        return {
            mark: theme.style(COMPACTION_MARK, { fg, bold: true }),
            word: theme.fg("customMessageLabel", `Compacting${ELLIPSIS}`),
            details: [...(size ? [{ text: size, keep: 0 }] : []), ...end],
        };
    }

    /** What both labels end with: the time since the compaction began, a remark and the way out. */
    private end(theme: Theme, progress: CompactionProgress | undefined, now: number): Detail[] {
        const note = singleLine(progress?.note);
        return [
            { text: theme.fg("muted", formatSeconds(now - this.startedAt)), keep: 2 },
            ...(note ? [{ text: theme.fg("warning", note), keep: 3 }] : []),
            ...(this.cancelKey
                ? [{ text: theme.fg("dim", `${this.cancelKey} cancel`), keep: 1 }]
                : []),
        ];
    }

    /** One side from its corner to the label, filled as far as the task is done. */
    private filled(
        theme: Theme,
        length: number,
        { completed, total }: NonNullable<CompactionProgress["task"]>,
    ): Cell[] {
        const mode = theme.getColorMode();
        const done = {
            color: foregroundAnsi(stageColor(theme, "thinking"), mode),
            glyph: LIT_LINE,
        };
        const open = { color: foregroundAnsi(theme.colors.border, mode), glyph: LINE };
        const share = total > 0 ? Math.min(1, completed / total) : 0;
        const fill = Math.round(share * length);
        return Array.from({ length }, (_, index) => (index < fill ? done : open));
    }

    /** One side from its corner to the label, with the light on its way. */
    private lit(theme: Theme, length: number, now: number): Cell[] {
        this.refresh(theme);
        const round = ((now - this.summaryStart!) % LOOP_MS) / LOOP_MS;
        const head = round ** PULL * (length + 2);
        return Array.from({ length }, (_, index) => {
            const behind = head - index;
            const brightness = behind < 0 ? 0 : Math.max(0, 1 - behind / TAIL);
            return {
                color: this.light[Math.round(brightness * LIGHT_STEPS)]!,
                glyph: brightness > HEAVY_FROM ? LIT_LINE : LINE,
            };
        });
    }

    private refresh(theme: Theme): void {
        if (this.colors === theme.colors) return;
        const { border, customMessageLabel: violet } = theme.colors;
        const moonlight = moonlightColor(theme);
        const mode = theme.getColorMode();
        this.light = Array.from({ length: LIGHT_STEPS + 1 }, (_, step) => {
            const brightness = step / LIGHT_STEPS;
            // At rest the edge keeps its own color, which may be one of the terminal's palette.
            const color = !step
                ? border
                : brightness <= HEAD_FROM
                  ? mixColors(border, violet, brightness / HEAD_FROM, "srgb")
                  : mixColors(
                        violet,
                        moonlight,
                        (brightness - HEAD_FROM) / (1 - HEAD_FROM),
                        "srgb",
                    );
            return foregroundAnsi(color, mode);
        });
        this.colors = theme.colors;
    }
}
