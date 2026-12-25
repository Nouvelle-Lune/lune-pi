/**
 * How the settings panel looks while the Lune theme's narrative display is on: a wheel.
 *
 * The selected setting keeps its place and the others turn past it, quieter the further away they
 * are; the sections turn the same way, sideways. Names end before one axis and values start after it,
 * and the axis itself marks what differs. Every other display keeps the plain look, so nothing here is
 * drawn without the theme.
 */
import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
    mixColors,
    truncateToWidth,
    visibleWidth,
    wrapTextWithAnsi,
    type Color,
} from "@earendil-works/pi-tui";
import { luneThemeRenderer, luneThemeTokens } from "../theme/index.ts";
import type { LuneThemeTokens } from "../theme/types.ts";

/** From this width on, the preview and the description stand beside the wheel instead of below it. */
const PANE_FROM = 88;
/** Beyond this width the parts of the panel would drift apart. */
const FRAME_MAX = 160;
/** Columns of the axis and of what stands beside the wheel, once there is room for them. */
const AXIS = 36;
const PANE = 80;
/** Below this width the margin gives way to the names. */
const MARGIN_FROM = 60;
const MARGIN = 3;
const RIGHT_MARGIN = 2;
/** Columns between the axis and a value, and between two texts of a row. */
const GAP = 3;
/** Rows of neighbours below the selected one; one fewer stand above it, clear of the path. */
const REACH = 6;
/** The same while the preview and the description need rows of their own. */
const STACKED_REACH = 5;
/** Rows of a description below the wheel. */
const STACKED_ROWS = 3;
/** Rows between the top of a preview and the selected row, which puts the two at one height. */
const PREVIEW_RISE = 5;
/** Marks keep their full color up to this distance. */
const LIT_DISTANCE = 3;
/** Fewer columns than this hold no search to speak of. */
const SEARCH_MIN = 14;

const SET = "•";
const UNSET = "·";
const OPENS = "→";
const HERE = "●";
const SWATCH = "■";
const FAILED = "✕";
const WARNING = "!";
const EMPTY_VALUE = "(empty)";
const OPEN = "open";
const SEPARATOR = " · ";
const PATH_SEPARATOR = " › ";

/** One setting, or one choice of the setting that is being changed. */
export interface WheelRow {
    /** Left of the axis; choices have none, since the name of their setting stays there. */
    readonly name?: string;
    /** Heading of the settings the row belongs to. */
    readonly group?: string;
    readonly value: string;
    /** On the axis: set by hand or in use, free to be set, or a page of its own. */
    readonly mark?: "set" | "unset" | "opens";
    /** Cannot be changed or chosen; `notes` say why. */
    readonly blocked?: boolean;
    readonly notes?: readonly string[];
    /** Where a long identity comes from. */
    readonly badge?: string;
    readonly swatch?: readonly Color[];
    /** The choices a value is one of. */
    readonly track?: { readonly count: number; readonly at: number };
}

export interface WheelTab {
    readonly label: string;
    readonly active: boolean;
    readonly failed: boolean;
}

export interface WheelMessage {
    readonly text: string;
    readonly tone: "muted" | "warning" | "error";
}

/** The choices of one setting, which turn while its name stays. */
export interface WheelTurn {
    readonly name: string;
    search(width: number): string;
}

export interface WheelRows {
    readonly kind: "rows";
    readonly rows: readonly WheelRow[];
    readonly selected: number;
    readonly turn?: WheelTurn;
    /** Draws the input that takes the place of the selected value. */
    readonly input?: (width: number) => string;
    /** Stands on the selected row when there are no rows. */
    readonly empty?: string;
}

export type WheelBody =
    | WheelRows
    | { readonly kind: "notice"; readonly lines: readonly WheelMessage[] }
    /** An editor that draws itself, over the whole width. */
    | { readonly kind: "page"; readonly render: (width: number) => readonly string[] };

export interface WheelView {
    readonly tabs: readonly WheelTab[];
    /** The pages that were opened on the way here. */
    readonly path: readonly string[];
    readonly scope: string;
    /** Further facts about what is shown, such as progress. */
    readonly facts: readonly string[];
    /** Width of the longest name of the page, which stays while one of its settings is changed. */
    readonly nameWidth: number;
    readonly body: WheelBody;
    readonly messages: readonly WheelMessage[];
    readonly about: { readonly title?: string; readonly text?: string };
    readonly preview?: (width: number) => readonly string[];
    readonly hints: (width: number) => string;
}

/** Text at a column. */
type Piece = readonly [at: number, text: string];

interface Layout {
    readonly width: number;
    readonly margin: number;
    readonly axis: number;
    /** Column of what stands beside the wheel, if there is room for it. */
    readonly pane?: number;
    /** Where values start, and the columns they have. */
    readonly value: number;
    readonly valueRoom: number;
    readonly reach: number;
}

const clamp = (value: number, least: number, most: number) =>
    Math.max(least, Math.min(value, most));

function layoutOf(full: number, nameWidth: number, paned: boolean): Layout {
    const width = Math.min(full, FRAME_MAX);
    const margin = width < MARGIN_FROM ? 1 : MARGIN;
    const wide = width >= PANE_FROM;
    const usual = wide ? Math.min(AXIS, Math.round(width * 0.3)) : Math.round(width * 0.4);
    const most = wide ? Math.min(AXIS, Math.floor(width * 0.4)) : Math.floor(width / 2);
    const axis = clamp(margin + nameWidth + 1, usual, Math.max(usual, most));
    const pane = wide && paned ? Math.min(PANE, Math.round((width * 2) / 3)) : undefined;
    const value = axis + GAP;
    const end = pane === undefined ? width - RIGHT_MARGIN : pane - GAP;
    const reach = wide ? REACH : STACKED_REACH;
    return { width, margin, axis, pane, value, valueRoom: Math.max(1, end - value), reach };
}

/** Cuts text that is still to be painted; the bare ellipsis would end the color of painted text. */
function cut(text: string, width: number): string {
    if (visibleWidth(text) <= width) return text;
    return stripVTControlCharacters(truncateToWidth(text, Math.max(0, width), "…"));
}

/** Sets texts at their columns; each ends before the next one starts. */
function place(pieces: readonly Piece[], width: number): string {
    const shown = pieces
        .filter(([at, text]) => text && at < width)
        .sort(([left], [right]) => left - right);
    let line = "";
    let column = 0;
    for (const [index, [at, text]] of shown.entries()) {
        const room = (shown[index + 1]?.[0] ?? width) - at;
        if (room <= 0) continue;
        const fitted = visibleWidth(text) > room ? truncateToWidth(text, room, "…") : text;
        line += " ".repeat(at - column) + fitted;
        column = at + visibleWidth(fitted);
    }
    return line;
}

/** `3 of 21`, unless there is nothing to turn. */
function position({ rows, selected }: WheelRows): string {
    return rows.length > 1 ? `${selected + 1} of ${rows.length}` : "";
}

/** The wheel, or undefined while the panel keeps its plain look. Ask on every frame. */
export function settingsWheel(theme: Theme): SettingsWheel | undefined {
    if (!luneThemeRenderer()?.renderVoice) return undefined;
    const tokens = luneThemeTokens(theme);
    return tokens && new SettingsWheel(theme, tokens);
}

export class SettingsWheel {
    private readonly theme: Theme;
    private readonly tokens: LuneThemeTokens;

    constructor(theme: Theme, tokens: LuneThemeTokens) {
        this.theme = theme;
        this.tokens = tokens;
    }

    render(view: WheelView, width: number): string[] {
        const { body } = view;
        const layout = layoutOf(width, view.nameWidth, body.kind === "rows");
        const rows =
            body.kind === "rows"
                ? this.rows(view, body, layout)
                : body.kind === "notice"
                  ? this.notice(body.lines, view.messages, layout)
                  : this.page(view, body.render, width, layout);
        const hints = view.hints(Math.max(1, width - layout.margin));
        return [
            "",
            ...this.head(view, layout),
            ...rows.map((pieces) => place(pieces, width)),
            "",
            place([[layout.margin, hints]], width),
        ];
    }

    // ---- The sections, and the way from the open one to this page ----

    private head(view: WheelView, layout: Layout): string[] {
        const { theme } = this;
        const { axis, margin, pane, width } = layout;
        const right = (text: string): Piece => [
            Math.max(0, width - RIGHT_MARGIN - visibleWidth(text)),
            theme.fg("muted", text),
        ];
        const scope = right(view.scope);
        // Without a pane the names take all the room left of the axis, so this moves up here.
        const stacked = pane === undefined && view.body.kind === "rows" ? view.body : undefined;
        const facts = right(
            [stacked && position(stacked), ...view.facts].filter(Boolean).join(SEPARATOR),
        );
        const group = stacked?.rows[stacked.selected]?.group;
        const steps = group === undefined ? view.path : [...view.path, group];
        const path = steps.join(PATH_SEPARATOR);
        const last = steps.at(-1) ?? "";
        const before = path.slice(0, path.length - last.length);
        const start = Math.max(margin, axis - Math.floor(visibleWidth(path) / 2));
        return [
            place([...this.sections(view.tabs, pane ?? scope[0] - GAP, layout), scope], width),
            place([[start, theme.fg("dim", before) + theme.fg("text", last)], facts], width),
        ];
    }

    /** The open section on the axis, and on both sides those that Tab leads to. */
    private sections(tabs: readonly WheelTab[], limit: number, layout: Layout): Piece[] {
        const active = tabs.findIndex((tab) => tab.active);
        if (active < 0) return [];
        const text = ({ failed, label }: WheelTab) => (failed ? `${FAILED} ${label}` : label);
        const paint = (tab: WheelTab, distance: number) => {
            const label = distance ? text(tab) : this.theme.bold(text(tab));
            // Sideways a neighbour is as far away as the one after the next above and below.
            return tab.failed
                ? this.theme.fg("error", label)
                : this.fade(label, distance && distance + 1);
        };
        const open = tabs[active]!;
        let left = Math.max(layout.margin, layout.axis - Math.floor(visibleWidth(text(open)) / 2));
        let right = left + visibleWidth(text(open));
        const pieces: Piece[] = [[left, paint(open, 0)]];
        let others = tabs.length - 1;
        let turnsRight = true;
        let turnsLeft = true;
        for (let distance = 1; others > 0 && (turnsRight || turnsLeft); distance++) {
            const next = tabs[(active + distance) % tabs.length]!;
            const nextEnd = right + GAP + visibleWidth(text(next));
            turnsRight &&= nextEnd <= limit;
            if (turnsRight) {
                pieces.push([right + GAP, paint(next, distance)]);
                right = nextEnd;
                others--;
            }
            const previous = tabs[(active - distance + distance * tabs.length) % tabs.length]!;
            const previousStart = left - GAP - visibleWidth(text(previous));
            turnsLeft &&= others > 0 && previousStart >= layout.margin;
            if (turnsLeft) {
                pieces.push([previousStart, paint(previous, distance)]);
                left = previousStart;
                others--;
            }
        }
        return pieces;
    }

    // ---- The wheel ----

    private rows(view: WheelView, body: WheelRows, layout: Layout): Piece[][] {
        const { input, rows, selected, turn } = body;
        const { reach, valueRoom } = layout;
        const here = rows[selected];
        // Choices line up what stands after them, in the room that their labels leave or a third of it.
        const most = (widths: readonly number[]) => widths.reduce((a, b) => Math.max(a, b), 0);
        const label = Math.min(valueRoom, most(rows.map((row) => visibleWidth(row.value))));
        const besideRoom = Math.min(
            turn ? most(rows.map((row) => visibleWidth(this.beside(row, valueRoom)))) : 0,
            Math.max(valueRoom - label - GAP, Math.floor(valueRoom / 3)),
        );
        const labelRoom = besideRoom ? valueRoom - besideRoom - GAP : valueRoom;
        const column = layout.value + Math.min(labelRoom, label) + GAP;
        const beside = (row: WheelRow, chosen = false): Piece => [
            column,
            this.beside(row, besideRoom, chosen),
        ];

        const turned = (distance: number): Piece[] => {
            const row = rows[selected + distance];
            if (!row) return [];
            // What is typed belongs to one setting, so the others step back together.
            const far = input ? Infinity : Math.abs(distance);
            const quiet = (text: string) =>
                row.blocked ? this.theme.fg("dim", text) : this.fade(text, far);
            const value = cut(row.value || EMPTY_VALUE, labelRoom);
            const empty = !row.value && row.mark === "opens";
            const notes = turn ? "" : (row.notes ?? []).map((note) => SEPARATOR + note).join("");
            const noted = this.theme.fg("dim", cut(notes, valueRoom - visibleWidth(value)));
            return [
                ...this.name(row.name, layout, quiet),
                [layout.axis, this.mark(row, far)],
                [layout.value, empty ? "" : quiet(value) + noted],
                ...(turn ? [beside(row)] : []),
            ];
        };
        const at: Piece[] = this.aside(body, view.nameWidth, layout, 0);
        at.push(...this.name(turn?.name ?? here?.name, layout, (text) => this.strong(text)));
        if (here) at.push([layout.axis, this.mark(here, 0)]);
        if (input) at.push([layout.value - 1, this.field(input(valueRoom - 1), valueRoom + 1)]);
        else if (here) {
            const text = here.value || (here.mark === "opens" ? OPEN : EMPTY_VALUE);
            const chip = this.chip(cut(text, labelRoom - 1), !!here.blocked);
            const look = turn ? "" : this.beside(here, valueRoom - visibleWidth(chip), true);
            at.push([layout.value - 1, look ? `${chip} ${look}` : chip]);
            if (turn) at.push(beside(here, true));
        } else if (body.empty)
            at.push([layout.value, this.theme.fg("muted", cut(body.empty, valueRoom))]);

        const under = this.under(here, view.messages, layout);
        under[0] = [...this.aside(body, view.nameWidth, layout, 1), ...(under[0] ?? [])];
        const above = Array.from({ length: reach - 1 }, (_, index) => turned(index + 1 - reach));
        const drawn = [
            [],
            ...above,
            [],
            at,
            ...under,
            // A message is set apart from the setting that would follow it.
            ...(under.length > 1 ? [[]] : []),
        ];
        const middle = reach + 1;
        const size = Math.max(drawn.length, 2 * reach + 3);
        for (let distance = 1; drawn.length < size; distance++) drawn.push(turned(distance));

        const isCut = !!here && !input && visibleWidth(here.value) > labelRoom - 1;
        const title = view.about.title ?? (isCut ? here.value : undefined);
        const about = { ...view.about, title };
        return layout.pane === undefined
            ? [...drawn, ...this.below(about, view.preview, layout)]
            : this.pane(drawn, about, view.preview, middle, layout.pane, layout.width);
    }

    private name(
        name: string | undefined,
        layout: Layout,
        paint: (text: string) => string,
    ): Piece[] {
        if (!name) return [];
        const text = cut(name, Math.max(1, layout.axis - 1 - layout.margin));
        return [[Math.max(0, layout.axis - 1 - visibleWidth(text)), paint(text)]];
    }

    private mark({ mark }: WheelRow, distance: number): string {
        const { theme } = this;
        if (mark === "opens") return theme.fg(distance ? "dim" : "text", OPENS);
        if (mark === "unset") return theme.style(UNSET, { fg: this.tokens.controlBorderColor() });
        if (mark !== "set") return "";
        const { accent, border } = theme.colors;
        const lit = distance > LIT_DISTANCE ? mixColors(accent, border, 0.5, "srgb") : accent;
        return theme.style(SET, { fg: lit });
    }

    /** What a value looks like, where it comes from, and why a choice cannot be made. */
    private beside(
        { badge, blocked, notes = [], swatch = [] }: WheelRow,
        room: number,
        selected = false,
    ): string {
        const { theme } = this;
        const colors = swatch.length <= room ? swatch : [];
        const look = colors.map((color) => theme.style(SWATCH, { fg: color })).join("");
        // The selected row tells the reason below its value, where it has room for all of it.
        const reason = blocked && !selected ? notes : [];
        const words = [badge, ...reason].filter(Boolean).join(SEPARATOR);
        const said = theme.fg("dim", cut(words, colors.length ? room - colors.length - 1 : room));
        return look && words ? `${look} ${said}` : look || (words && said);
    }

    /**
     * What stands left of the names: the group and place of the setting, or the search for a choice.
     * Its first part shares the selected row if every name of the page leaves it room there, and
     * otherwise joins the place on the row below, where no name stands.
     */
    private aside(body: WheelRows, nameWidth: number, layout: Layout, row: 0 | 1): Piece[] {
        const { rows, selected, turn } = body;
        const { axis, margin, pane } = layout;
        const room = Math.max(1, axis - 1 - margin);
        if (pane === undefined) return row && turn ? [[margin, turn.search(room)]] : [];
        const group = rows[selected]?.group ?? "";
        const place = position(body);
        const placed = this.theme.fg("dim", place);
        const first = (width: number) =>
            turn ? turn.search(width) : this.theme.fg("muted", cut(group, width));
        const least = turn ? SEARCH_MIN : visibleWidth(group);
        const free = room - (turn ? visibleWidth(turn.name) : nameWidth) - GAP;
        if (least <= Math.max(0, free)) return [[margin, row ? placed : least ? first(free) : ""]];
        if (!row) return [];
        const joined = first(place ? Math.max(1, room - visibleWidth(place) - GAP) : room);
        return [
            [margin, joined],
            [margin + visibleWidth(joined) + GAP, placed],
        ];
    }

    /** The chosen value, in the color of the main action; grey if it cannot be changed. */
    private chip(text: string, blocked: boolean): string {
        const { theme, tokens } = this;
        if (blocked) return tokens.paintRow(` ${theme.fg("muted", text)} `, "surfaceActive");
        return theme.style(` ${text} `, { fg: tokens.inkColor(), inverse: true, bold: true });
    }

    private field(line: string, width: number): string {
        const text = ` ${line}`;
        const padded = text + " ".repeat(Math.max(0, width - visibleWidth(text)));
        return this.tokens.paintRow(padded, "surfaceActive");
    }

    /** What there is to say about the selected value, or the choices it is one of. */
    private under(
        here: WheelRow | undefined,
        messages: readonly WheelMessage[],
        layout: Layout,
    ): Piece[][] {
        const { theme } = this;
        // Trying to change it anyway reports the same reason again.
        const notes = (here?.notes ?? [])
            .filter((note) => !messages.some(({ text }) => text === note))
            .join(SEPARATOR);
        const told = messages.flatMap((message) => this.message(message, layout));
        const said = notes
            ? wrapTextWithAnsi(notes, layout.valueRoom).map((line): Piece[] => [
                  [layout.value, theme.fg("dim", line)],
              ])
            : [];
        if (told.length || said.length) return [...said, ...told];
        const track = here?.track;
        if (!track || track.count < 2 || track.count * 2 - 1 > layout.valueRoom) return [[]];
        const dots = Array.from({ length: track.count }, (_, index) =>
            index === track.at
                ? theme.fg("accent", HERE)
                : theme.style(UNSET, { fg: this.tokens.controlBorderColor() }),
        );
        return [[[layout.value, dots.join(" ")]]];
    }

    /** One message has one mark, however many lines tell it. */
    private message({ text, tone }: WheelMessage, layout: Layout): Piece[][] {
        const { theme } = this;
        const mark = tone === "error" ? FAILED : tone === "warning" ? WARNING : "";
        return wrapTextWithAnsi(text, layout.valueRoom).map((line, index) => [
            ...(mark && !index ? [[layout.axis, theme.bold(theme.fg(tone, mark))] as const] : []),
            [layout.value, theme.fg(tone, line)],
        ]);
    }

    // ---- What the selected setting is about ----

    private about(
        { text, title }: WheelView["about"],
        width: number,
        rows: number,
    ): readonly string[] {
        const heading = title ? wrapTextWithAnsi(title, width) : [];
        const lines = text ? wrapTextWithAnsi(text, width) : [];
        const all = [...heading, ...lines];
        const shown = all.slice(0, rows);
        if (shown.length < all.length) shown.push(cut(`${shown.pop()} …`, width));
        return shown.map((line, index) =>
            index < heading.length ? this.strong(line) : this.theme.fg("muted", line),
        );
    }

    private pane(
        drawn: readonly Piece[][],
        about: WheelView["about"],
        preview: WheelView["preview"],
        middle: number,
        pane: number,
        width: number,
    ): Piece[][] {
        const room = Math.max(1, width - RIGHT_MARGIN - pane);
        const shown = preview?.(room) ?? [];
        const top = middle - PREVIEW_RISE;
        const start = shown.length ? Math.max(middle, top + shown.length + 1) : middle;
        const lines = new Map(shown.map((line, index) => [top + index, line]));
        for (const [index, line] of this.about(about, room, drawn.length - start).entries())
            lines.set(start + index, line);
        return drawn.map((pieces, index) => [...pieces, [pane, lines.get(index) ?? ""]]);
    }

    private below(
        about: WheelView["about"],
        preview: WheelView["preview"],
        { margin, width }: Layout,
    ): Piece[][] {
        const room = Math.max(1, width - margin - RIGHT_MARGIN);
        const lines = this.about(about, room, STACKED_ROWS);
        const shown = preview?.(room) ?? [];
        // Descriptions differ in length, and moving past them must not move the hints.
        const rows = Array.from({ length: STACKED_ROWS }, (_, index) => lines[index] ?? "");
        return ["", ...rows, ...(shown.length ? ["", ...shown] : [])].map((line) => [
            [margin, line],
        ]);
    }

    // ---- Pages without a wheel ----

    private notice(
        lines: readonly WheelMessage[],
        messages: readonly WheelMessage[],
        layout: Layout,
    ): Piece[][] {
        const told = lines.flatMap((line, index) =>
            // The lines of a notice belong together, so only its first one has the mark.
            index
                ? this.message(line, layout).map((row) => row.slice(-1))
                : this.message(line, layout),
        );
        const said = messages.flatMap((message) => [[], ...this.message(message, layout)]);
        return this.filled([...this.blank(layout.reach + 1), ...told, ...said], layout);
    }

    private page(
        view: WheelView,
        render: (width: number) => readonly string[],
        width: number,
        layout: Layout,
    ): Piece[][] {
        const { margin } = layout;
        const room = Math.max(1, width - margin - RIGHT_MARGIN);
        const drawn = render(room).map((line): Piece[] => [[margin, line]]);
        const about = this.about(view.about, room, STACKED_ROWS);
        const messages = view.messages.flatMap((message) =>
            this.message(message, {
                ...layout,
                axis: margin,
                value: margin + 2,
                valueRoom: Math.max(1, room - 2),
            }),
        );
        return [
            [],
            ...this.filled(drawn, layout, about.length + messages.length + 2),
            [],
            ...about.map((line): Piece[] => [[margin, line]]),
            ...messages,
        ];
    }

    private blank(rows: number): Piece[][] {
        return Array.from({ length: rows }, () => []);
    }

    /** Fills up to the height of the wheel, so the hints stay where they are. */
    private filled(rows: readonly Piece[][], { reach }: Layout, less = 0): Piece[][] {
        return [...rows, ...this.blank(Math.max(0, 2 * reach + 3 - less - rows.length))];
    }

    // ---- Tones ----

    /** Quieter with every step away from the selected row, but never less than the palette's dim. */
    private fade(text: string, distance: number): string {
        if (distance === 0) return this.tokens.inkText(text);
        const tone = distance === 1 ? "text" : distance === 2 ? "muted" : "dim";
        return this.theme.fg(tone, text);
    }

    private strong(text: string): string {
        return this.theme.bold(this.tokens.inkText(text));
    }
}
