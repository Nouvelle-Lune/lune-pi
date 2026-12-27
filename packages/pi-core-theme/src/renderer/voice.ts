import type { Theme } from "@earendil-works/pi-coding-agent";
import {
    truncateToWidth,
    visibleWidth,
    wrapTextWithAnsi,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";

import { config } from "../config/config.ts";
import type { LuneVoice } from "@lune_99/pi-lune-extensions-core/theme";
import { Disclosure } from "../ui/disclosure.ts";
import { inkText, moonrise, RESULT_MARK, SEPARATOR } from "../ui/style.ts";
import type { ActivityInteraction } from "./activity-card.ts";
import {
    fitRow,
    foldLines,
    foldRow,
    headAfter,
    PINNED_LEAD,
    pinMessage,
    RIGHT_MARGIN,
    SentTime,
    WIDE_MIN_WIDTH,
    type MessageHead,
} from "./message-head.ts";
import {
    railFade,
    SPINE_GUTTER,
    SPINE_INDENT,
    SPINE_OPENS,
    spineRail,
    spineSlot,
    type VoiceSeat,
} from "./spine.ts";
import { fitSummary } from "./tool/summary.ts";

/** Sets what a voice says apart from what happened. */
const STATUS_GAP = "  ";
/** Hangs the first line below a voice; the others line up with its text. */
const ITEM_LEAD = `${RESULT_MARK}  `;
const REMOVED_LEAD = "-  ";
const ADDED_LEAD = "+  ";
/** Without a transcript around it a voice stands by itself. */
const ALONE: VoiceSeat = { lead: SPINE_OPENS, rail: false };

/** Lays out ` ╭─ GOAL ✧ `: lit like the user's own words, or grey for a voice that carries on. */
function voiceHead(
    theme: Theme,
    width: number,
    voice: LuneVoice,
    lead: string,
    right: string,
): MessageHead {
    const { mark, markTone, name, quiet } = voice;
    const names = width >= WIDE_MIN_WIDTH ? [name, mark] : [mark];
    const words = quiet
        ? [theme.fg("border", lead), ...names.map((word) => theme.bold(theme.fg("muted", word)))]
        : moonrise(theme, [lead, ...names]);
    if (markTone) words[words.length - 1] = theme.bold(theme.fg(markTone, mark));
    return headAfter(theme, width, ` ${words.join(" ")} `, right);
}

/** What happened and what the voice says of it, whose text stays in one block. */
function voiceLines(theme: Theme, voice: LuneVoice, head: MessageHead): string[] {
    const { about, quiet, status, text } = voice;
    const label = status
        ? theme.bold(voice.tone ? theme.fg(voice.tone, status) : inkText(theme, status))
        : "";
    const told = text ?? about;
    if (!told) return [label];
    const paint = (line: string) =>
        quiet || !text ? theme.fg("muted", line) : inkText(theme, line);
    const beside = head.inner - visibleWidth(label) - visibleWidth(STATUS_GAP);
    if (label && !told.includes("\n") && visibleWidth(told) <= beside)
        return [`${label}${STATUS_GAP}${paint(told)}`];
    const room = label ? head.room : head.inner;
    const block = text ? wrapTextWithAnsi(text, room) : [fitSummary(told, room, 0)];
    return [...(label ? [label] : []), ...block.map(paint)];
}

/** The rows hung below a voice: its lines, then what it replaced and with what. */
function voiceBelow(theme: Theme, width: number, voice: LuneVoice): string[] {
    const { change, items = [], itemTone = "text" } = voice;
    const room = Math.max(1, width - SPINE_GUTTER - ITEM_LEAD.length - RIGHT_MARGIN);
    const hang = (lead: string, text: string, paint: (line: string) => string) =>
        wrapTextWithAnsi(text, room).map(
            (line, index) => `${index === 0 ? lead : " ".repeat(ITEM_LEAD.length)}${paint(line)}`,
        );
    return [
        ...items.flatMap((item, index) =>
            hang(
                index === 0 ? theme.fg("dim", ITEM_LEAD) : " ".repeat(ITEM_LEAD.length),
                item,
                (line) => theme.fg(itemTone, line),
            ),
        ),
        ...(change
            ? [
                  ...hang(theme.fg("toolDiffRemoved", REMOVED_LEAD), change.from, (line) =>
                      theme.fg("muted", line),
                  ),
                  ...hang(theme.fg("toolDiffAdded", ADDED_LEAD), change.to, (line) =>
                      inkText(theme, line),
                  ),
              ]
            : []),
    ];
}

/** Lets a long voice fold like a message of the user's. */
interface VoiceFold {
    readonly expanded: boolean;
    readonly hovered: boolean;
    readonly hint: Disclosure;
}

/**
 * A voice on the spine: ` ├─ GOAL ✧ waiting until 14:32  check the CI run`. Its rail fades from a
 * lit name into the work below, as beside a message of the user's.
 */
export function voiceRows(
    theme: Theme,
    width: number,
    voice: LuneVoice,
    seat: VoiceSeat,
    right = voice.right ?? "",
    fold?: VoiceFold,
): string[] {
    const head = voiceHead(theme, width, voice, seat.lead, right);
    const told = voiceLines(theme, voice, head);
    const { folds, shown, hidden } = fold
        ? foldLines(told, fold.expanded)
        : { folds: false, shown: told, hidden: 0 };
    const height = shown.length + (folds ? 1 : 0);
    const rail = (row: number, glyph?: string) =>
        seat.rail
            ? spineRail(theme, voice.quiet ? undefined : railFade(row, height), glyph)
            : SPINE_INDENT;
    const rows = shown.map((line, row) =>
        row === 0 ? head.open(line) : `${fitRow(rail(row), head.gutter)}${line}`,
    );
    if (fold && folds)
        rows.push(
            foldRow(theme, width, fold.hint, {
                row: rows.length,
                hidden,
                hovered: fold.hovered,
                rail: (glyph) => fitRow(rail(shown.length, glyph), head.gutter),
            }),
        );
    const below = voiceBelow(theme, width, voice);
    const plain = seat.rail ? spineRail(theme) : SPINE_INDENT;
    rows.push(...below.map((line) => `${plain}${line}`));
    // Only a lit voice with nothing hung below it lends its light to the gap that follows.
    if (!voice.quiet && !below.length) seat.drew?.(height);
    return rows.map((row) => truncateToWidth(row, width, ""));
}

/** What each voice last showed at the top of the screen, which every frame asks for twice. */
const pins = new WeakMap<
    LuneVoice,
    { sent: SentTime; key: readonly unknown[]; rows: readonly string[] }
>();

/** A voice as the heading of a screen that shows its work further down. */
export function pinVoice(theme: Theme, width: number, voice: LuneVoice): readonly string[] {
    const known = pins.get(voice);
    const sent = known?.sent ?? voiceTime(voice);
    const time = sent.label();
    const key = [width, theme.colors, time];
    if (known?.key.every((value, index) => value === key[index])) return known.rows;
    const { change, heading } = voice;
    const told = heading ?? change?.to;
    const words: LuneVoice = told
        ? { ...voice, quiet: false, status: undefined, text: told }
        : voice;
    const head = voiceHead(theme, width, words, PINNED_LEAD, time);
    const rows = pinMessage(theme, width, head, () => voiceLines(theme, words, head));
    pins.set(voice, { sent, key, rows });
    return rows;
}

/** When a voice spoke; one that does not tell has no time. */
const voiceTime = (voice: LuneVoice) => new SentTime(voice.sentAt, true);

/** A voice told by a custom message, which a narrative transcript seats on its spine. */
export class VoiceCard implements Component {
    private readonly voice: LuneVoice;
    private readonly theme: Theme;
    private readonly sent: SentTime;
    private readonly interaction: ActivityInteraction | undefined;
    private readonly state: { expanded: boolean };
    private readonly hint = new Disclosure();
    private rendered: { key: readonly unknown[]; rows: string[] } | undefined;

    /** Without a surface key the voice has no click target and follows Pi's expand toggle alone. */
    constructor(
        voice: LuneVoice,
        expanded: boolean,
        theme: Theme,
        surface?: { key: object; interaction: ActivityInteraction },
    ) {
        this.voice = voice;
        this.theme = theme;
        this.sent = voiceTime(voice);
        this.interaction = surface?.interaction;
        this.state = surface?.interaction.state(surface.key, expanded) ?? { expanded };
    }

    invalidate(): void {
        this.rendered = undefined;
    }

    render(width: number): string[] {
        const slot = spineSlot();
        if (slot?.ask) {
            slot.hear?.(this.voice);
            return [];
        }
        if (width <= 0) return [];
        if (slot) slot.seated = true;
        const seat = slot?.voice ?? ALONE;
        const right = [this.voice.right, this.sent.label()].filter(Boolean).join(SEPARATOR);
        const { expanded } = this.state;
        const hovered = this.interaction?.hover.has(this.state) ?? false;
        const key = [width, this.theme.colors, expanded, hovered, right, seat.lead, seat.rail];
        const { rendered } = this;
        if (!rendered?.key.every((value, index) => value === key[index])) {
            this.hint.reset();
            const fold = { expanded, hovered, hint: this.hint };
            const rows = voiceRows(this.theme, width, this.voice, seat, right, fold);
            this.rendered = { key, rows };
        }
        const { rows } = this.rendered!;
        return seat.foot ? [...rows, seat.foot] : rows;
    }

    /** Only the hint toggles the fold, as on a message of the user's. */
    handleMouse(event: TuiMouseEvent) {
        const { interaction, state } = this;
        if (!config.fullscreenMouse || !interaction) return undefined;
        const { hover, expansion } = interaction;
        const hint = this.hint.contains(event);
        if (event.type === "move")
            return {
                handled: true as const,
                render: hint ? hover.focus(state) : hover.blur(state),
            };
        if (event.type !== "click" || event.button !== "left" || !hint) return undefined;
        hover.clear();
        expansion.set(state, !state.expanded, (expanded) => {
            state.expanded = expanded;
        });
        return { handled: true as const, render: true };
    }
}
