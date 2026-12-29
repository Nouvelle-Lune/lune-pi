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
    /** Goes up with whatever can change one of the answers below for a component. */
    stamp(component: Component): number;
    /** Goes up with whatever any component at rest can show anew: the theme, or the pointer. */
    shown(): number;
    /**
     * Whether a component draws the same rows until this goes up or it is woken. One that shows
     * parts which Pi exchanges without a word gives a check of those, asked on every frame.
     */
    rests(component: Component): boolean | (() => boolean);
    /** Whether the line of a turn runs past a component to a row below it. */
    passes(component: Component): boolean;
    /** Whether a component leaves the gutter to the line, or draws its own mark there. */
    seated(component: Component): boolean;
    /** Whether the line starts at a component, so the blank rows above its mark stay blank. */
    starts(component: Component): boolean;
    /** What marks a component that moved aside as a step of the turn, in place of the rail. */
    node(component: Component): string | undefined;
    /** The row that ends the line right below a component, if its turn stopped there. */
    foot(component: Component, width: number): string | undefined;
}

type Rendered = Component & {
    handleMouse?: (event: TuiMouseEvent) => ReturnType<NonNullable<Component["handleMouse"]>>;
};
/** The rows of a component beside the line of its turn, and what they were worked out from. */
interface Lined {
    readonly stamp: number;
    readonly width: number;
    readonly colors: Theme["colors"];
    /** The columns the component drew itself in: all of them, unless it moved aside for the line. */
    readonly room: number;
    readonly source: readonly string[];
    /** Puts the line beside the rows, where one runs. */
    readonly beside?: (
        theme: Theme,
        rows: readonly string[],
        place: Pick<Lined, "starts" | "node">,
    ) => readonly string[];
    readonly starts: boolean;
    readonly node: string | undefined;
    readonly foot: string | undefined;
    readonly rows: readonly string[];
}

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
function fillRail(
    theme: Theme,
    rows: readonly string[],
    { starts }: Pick<Lined, "starts">,
): readonly string[] {
    const top = starts ? rows.findIndex((row) => !isBlank(row)) : 0;
    if (top < 0) return rows;
    const filled = rows.map((row, index) => (index < top ? row : railRow(theme, row)));
    return filled.every((row, index) => row === rows[index]) ? rows : filled;
}

/** Puts the rail before rows that moved aside for it, and a step's mark before its first words. */
function railBeside(
    theme: Theme,
    rows: readonly string[],
    { node }: Pick<Lined, "node">,
): readonly string[] {
    const marked = node ? rows.findIndex((row) => !isBlank(row)) : -1;
    return rows.map((row, index) => (index === marked ? ` ${node} ` : spineRail(theme)) + row);
}

/** The rows with the line beside them, and the foot below that ends it. */
function fit(
    theme: Theme,
    source: readonly string[],
    { beside, foot, ...place }: Pick<Lined, "beside" | "starts" | "node" | "foot">,
): readonly string[] {
    const rows = beside ? beside(theme, source, place) : source;
    return foot === undefined ? rows : [...rows, foot];
}

/** Whose line a component draws, and how it gets back the way it draws by itself. */
interface Hold {
    host: SpineLineHost;
    lined?: Lined;
    /** What the host had `shown` when the component came to rest. */
    rested?: number | undefined;
    /** Whether the parts a component at rest shows are still the same. */
    same?: (() => boolean) | undefined;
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
        // The stamps of another host say nothing about this one's.
        if (known.host !== host) known.lined = known.rested = undefined;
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
    /** Works out how the line goes by the component, which draws itself along the way. */
    const layOut = (width: number, stamp: number, theme: Theme): Lined => {
        const line = hold.host;
        const room = width - SPINE_GUTTER;
        const runs = room >= 1 && line.passes(target);
        // A notice only shows by drawing itself whether it takes its place on the spine.
        const aside = runs && !line.seated(target);
        let source = render(aside ? room : width);
        const moved = aside && !line.seated(target);
        if (moved !== aside) source = render(width);
        const place = {
            colors: theme.colors,
            room: moved ? room : width,
            beside: runs ? (moved ? railBeside : fillRail) : undefined,
            starts: runs && line.starts(target),
            node: moved ? line.node(target) : undefined,
            foot: line.foot(target, width),
        };
        const { lined } = hold;
        const same =
            lined?.source === source &&
            lined.colors === place.colors &&
            lined.beside === place.beside &&
            lined.starts === place.starts &&
            lined.node === place.node &&
            lined.foot === place.foot;
        const rows = same ? lined.rows : fit(theme, source, place);
        return { stamp, width, ...place, source, rows };
    };
    const wrapped: Partial<Rendered> = {};
    const define = <Name extends "render" | "handleMouse">(name: Name, value: Rendered[Name]) => {
        wrapped[name] = value;
        Object.defineProperty(target, name, { value, configurable: true, writable: true });
    };
    define("render", (width: number): readonly string[] => {
        const { host } = hold;
        // Asked for first, as it wakes the rows that the turns changed for.
        const shown = host.shown();
        const { lined } = hold;
        if (hold.rested === shown && lined!.width === width && (!hold.same || hold.same()))
            return lined!.rows;
        const theme = host.theme();
        const stamp = host.stamp(target);
        const stands =
            lined?.stamp === stamp && lined.width === width && lined.colors === theme.colors;
        const source = stands ? render(lined.room) : undefined;
        // Drawing itself can change how a component stands to its turn, which starts over.
        if (!source || host.stamp(target) !== stamp)
            hold.lined = layOut(width, host.stamp(target), theme);
        // Pi passes over a row that gives the same array back.
        else if (source !== lined!.source)
            hold.lined = { ...lined!, source, rows: fit(theme, source, lined!) };
        const drawn = hold.lined!;
        const rests = host.rests(target);
        hold.same = typeof rests === "function" ? rests : undefined;
        hold.rested = rests && host.stamp(target) === drawn.stamp ? host.shown() : undefined;
        return drawn.rows;
    });
    define("handleMouse", (event: TuiMouseEvent) => {
        const handle =
            (own.handleMouse?.value as Rendered["handleMouse"]) ?? inherited().handleMouse;
        const shift = hold.lined ? hold.lined.width - hold.lined.room : 0;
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

/** Has a component at rest draw itself again, as it has something else to show. */
export function wakeLine(component: Component): void {
    const hold = held.get(component);
    if (hold) hold.rested = undefined;
}

/** Gives a component back the way it draws by itself. */
export function releaseLine(component: Component): void {
    held.get(component)?.release();
}
