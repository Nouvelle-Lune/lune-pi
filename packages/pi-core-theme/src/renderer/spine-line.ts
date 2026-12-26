import type { Theme } from "@earendil-works/pi-coding-agent";
import {
    sliceByColumn,
    stripTerminalSequences,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { SPINE_GUTTER, spineRail } from "./spine.ts";

/** Who holds the line of a turn, as the transcript knows it when a row is drawn. */
export interface SpineLineHost {
    theme(): Theme;
    /** Whether the line of a turn runs past a component to a row below it. */
    passes(component: Component): boolean;
    /** Whether a component leaves the gutter to the line, or draws its own mark there. */
    seated(component: Component): boolean;
    /** Whether the line starts at a component, so the blank rows above its mark stay blank. */
    starts(component: Component): boolean;
    /** The row that ends the line right below a component, if its turn stopped there. */
    foot(component: Component, width: number): string | undefined;
}

type Rendered = Component & {
    handleMouse?: (event: TuiMouseEvent) => ReturnType<NonNullable<Component["handleMouse"]>>;
};
type Drawn = {
    source: readonly string[];
    colors: Theme["colors"];
    starts: boolean;
    draw: typeof fillRail;
    rows: readonly string[];
};

const BLANK_GUTTER = " ".repeat(SPINE_GUTTER);
const isBlank = (text: string) => !stripTerminalSequences(text).trim();
/** Whether a row draws a picture, which a terminal takes as one Kitty or iTerm2 sequence. */
const isPicture = (row: string) => row.includes("\x1b_G") || row.includes("\x1b]1337;File=");

/** The row with the rail in its gutter, unless something already stands there. */
function railRow(theme: Theme, row: string): string {
    if (isPicture(row)) return row;
    if (row.startsWith(BLANK_GUTTER)) return spineRail(theme) + row.slice(SPINE_GUTTER);
    if (isBlank(row)) return spineRail(theme);
    if (!isBlank(sliceByColumn(row, 0, SPINE_GUTTER))) return row;
    return spineRail(theme) + sliceByColumn(row, SPINE_GUTTER, Number.MAX_SAFE_INTEGER);
}

/** Fills every gap the line has beside rows that sit on the spine; the same rows when it has none. */
function fillRail(theme: Theme, rows: readonly string[], starts: boolean): readonly string[] {
    const top = starts ? rows.findIndex((row) => !isBlank(row)) : 0;
    if (top < 0) return rows;
    const filled = rows.map((row, index) => (index < top ? row : railRow(theme, row)));
    return filled.every((row, index) => row === rows[index]) ? rows : filled;
}

/** Puts the rail before rows that moved aside for it. */
const railBeside = (theme: Theme, rows: readonly string[]): readonly string[] =>
    rows.map((row) => spineRail(theme) + row);

/** Whose line a component draws, and how it gets back the way it draws by itself. */
interface Hold {
    host: SpineLineHost;
    release: () => void;
}
const held = new WeakMap<Component, Hold>();

/**
 * Keeps the line of a turn whole past a component, whatever it is and wherever it came from. A
 * component that sits on the spine gets the rail wherever it left the gutter blank; any other, such
 * as a status line or a card of another extension, moves aside for it.
 */
export function holdLine(component: Component, host: SpineLineHost): void {
    const known = held.get(component);
    if (known) {
        known.host = host;
        return;
    }
    const target = component as Rendered;
    const own = {
        render: Object.getOwnPropertyDescriptor(target, "render"),
        handleMouse: Object.getOwnPropertyDescriptor(target, "handleMouse"),
    };
    // One that cannot be wrapped keeps drawing by itself, with a gap in the line beside it.
    const fixed = Object.values(own).some(
        (known) => known && !(known.configurable && known.writable),
    );
    if (fixed || !Object.isExtensible(target)) return;
    // Looked up at each call, as the theme and Pi patch the prototypes these come from.
    const inherited = () => Object.getPrototypeOf(target) as Rendered;
    const render = (width: number): readonly string[] =>
        ((own.render?.value as Rendered["render"]) ?? inherited().render).call(target, width);
    const hold: Hold = { host, release: () => undefined };
    let shift = 0;
    let drawn: Drawn | undefined;
    let footed: { source: readonly string[]; foot: string; rows: readonly string[] } | undefined;
    /** The rows beside the line. Pi reuses unchanged rows by identity, so the same ones go back. */
    const beside = (source: readonly string[], draw: Drawn["draw"]): readonly string[] => {
        const theme = hold.host.theme();
        const { colors } = theme;
        const starts = hold.host.starts(target);
        if (
            drawn?.source !== source ||
            drawn.colors !== colors ||
            drawn.starts !== starts ||
            drawn.draw !== draw
        )
            drawn = { source, colors, starts, draw, rows: draw(theme, source, starts) };
        return drawn.rows;
    };
    const wrapped: Partial<Rendered> = {};
    const define = <Name extends "render" | "handleMouse">(name: Name, value: Rendered[Name]) => {
        wrapped[name] = value;
        Object.defineProperty(target, name, { value, configurable: true, writable: true });
    };
    const lined = (width: number): readonly string[] => {
        const room = width - SPINE_GUTTER;
        if (room < 1 || !hold.host.passes(target)) {
            shift = 0;
            return render(width);
        }
        // A notice only shows by drawing itself whether it takes its place on the spine.
        const aside = !hold.host.seated(target);
        let rows = render(aside ? room : width);
        const moved = aside && !hold.host.seated(target);
        if (moved !== aside) rows = render(width);
        shift = moved ? SPINE_GUTTER : 0;
        return beside(rows, moved ? railBeside : fillRail);
    };
    define("render", (width: number): readonly string[] => {
        const source = lined(width);
        const foot = hold.host.foot(target, width);
        if (foot === undefined) return source;
        if (footed?.source !== source || footed.foot !== foot)
            footed = { source, foot, rows: [...source, foot] };
        return footed.rows;
    });
    define("handleMouse", (event: TuiMouseEvent) => {
        const handle =
            (own.handleMouse?.value as Rendered["handleMouse"]) ?? inherited().handleMouse;
        return handle?.call(
            target,
            shift
                ? { ...event, x: event.x - shift, width: Math.max(1, event.width - shift) }
                : event,
        );
    });
    hold.release = () => {
        for (const name of ["render", "handleMouse"] as const) {
            // Whatever took the wrapper's place since then stays.
            if (target[name] !== wrapped[name]) continue;
            const before = own[name];
            if (before) Object.defineProperty(target, name, before);
            else delete (target as unknown as Record<string, unknown>)[name];
        }
        held.delete(component);
    };
    held.set(component, hold);
}

/** Gives a component back the way it draws by itself. */
export function releaseLine(component: Component): void {
    held.get(component)?.release();
}
