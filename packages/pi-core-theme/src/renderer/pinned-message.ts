import {
    Container,
    isViewportTUI,
    ScrollView,
    VStack,
    type Component,
    type TUI,
} from "@earendil-works/pi-tui";

import { patchMethod } from "../ui/hover.ts";
import type { TranscriptTui } from "./transcript.ts";

/** A shorter screen keeps all its rows for the transcript and the prompt. */
const MIN_SCREEN_ROWS = 16;
/** Pi lays the transcript out without a height when it prints it whole, as it does on exit. */
const UNBOUNDED = Number.MAX_SAFE_INTEGER;

/** What a container last drew, which Pi keeps private; it tells the rows of each child. */
type DrawnRows = { readonly children: readonly Component[] } & (
    | { readonly parts: readonly (readonly string[])[] }
    | {
          readonly entries: readonly (
              | { kind: "lines"; lines: readonly string[] }
              | { kind: "nested"; childLines: { height: number } }
          )[];
      }
);

// Pi 1.11 keeps nested containers unjoined. Measuring a pin must not flatten the transcript.
function childHeight(rows: DrawnRows, index: number): number {
    if ("parts" in rows) return rows.parts[index]!.length;
    const entry = rows.entries[index]!;
    return entry.kind === "lines" ? entry.lines.length : entry.childLines.height;
}

/** The message whose turn is at the top of the screen, and the room left before the next one. */
interface Pin {
    readonly message: Component;
    readonly room: number;
}

function drawnRows(container: Component | undefined): DrawnRows | undefined {
    return (container as { childLines?: DrawnRows } | undefined)?.childLines;
}

/** How the messages of the user's are told from the rest of the transcript, and drawn pinned. */
export interface PinnedMessages {
    heads(component: Component): boolean;
    renderPinned(message: Component, width: number): readonly string[];
}

/**
 * The last user message that starts above row `top` of the transcript, which is `height` rows
 * long. The rows are counted from the end, where the reader mostly is.
 */
function messageAbove(
    document: Component | undefined,
    height: number,
    top: number,
    heads: PinnedMessages["heads"],
) {
    if (top <= 0) return undefined;
    const page = drawnRows(document);
    if (!page) return undefined;
    let end = height;
    let next = Infinity;
    for (let index = page.children.length - 1; index >= 0; index--) {
        const part = page.children[index]!;
        const chat = part instanceof Container ? drawnRows(part) : undefined;
        let row = end;
        end -= childHeight(page, index);
        if (!chat) continue;
        for (let at = chat.children.length - 1; at >= 0; at--) {
            const child = chat.children[at]!;
            row -= childHeight(chat, at);
            if (!heads(child)) continue;
            if (row < top) return { message: child, room: next - top } satisfies Pin;
            next = row;
        }
    }
    return undefined;
}

/**
 * Keeps the user message whose turn is on screen at the top, once its own place scrolled off.
 *
 * It takes rows of its own above the transcript, so it never covers a line. The next message
 * pushes it out row by row on its way up, and no message above the screen leaves nothing to pin.
 * Only fullscreen has such a place: in regular mode the terminal owns the scrolling.
 */
export function installPinnedMessage(
    getTui: () => TranscriptTui | undefined,
    messages: PinnedMessages,
): {
    /** Takes its place again after Pi switched its screen mode, which rebuilds the layout. */
    sync(): void;
    dispose(): void;
} {
    /**
     * The rows on screen. Pi reuses what a component drew last while the reader only scrolls, so
     * this one array is brought up to date before Pi measures it.
     */
    const rows: string[] = [];
    let width = 0;
    let tall = false;
    let contentHeight = 0;
    let scroll: ScrollView | undefined;
    let release: (() => void) | undefined;

    const row: Component = { render: () => rows, invalidate() {} };

    /**
     * The rows to pin. They follow from the screen without them, so their coming and going never
     * changes the answer.
     */
    const pinnedRows = (): readonly string[] => {
        if (!tall || !scroll) return [];
        const top = scroll.isFollowingEnd
            ? Math.max(0, contentHeight - scroll.viewportHeight - rows.length)
            : scroll.scrollTop;
        const pin = messageAbove(scroll.children[0], contentHeight, top, messages.heads);
        if (!pin) return [];
        const lines = messages.renderPinned(pin.message, width);
        return pin.room < lines.length ? lines.slice(lines.length - pin.room) : lines;
    };

    const mountedRoot = (): Component | undefined => getTui()?.getMountedRoots?.()[0];

    const mount = (tui: TUI, root: Component, transcript: ScrollView) => {
        const layout = new VStack([
            {
                component: row,
                shrink: 0,
                visible: (viewport) => {
                    width = viewport.width;
                    tall = viewport.height >= MIN_SCREEN_ROWS && viewport.height < UNBOUNDED;
                    rows.splice(0, rows.length, ...pinnedRows());
                    return rows.length > 0;
                },
            },
            { component: root, basis: 0, grow: 1, shrink: 1, minSize: 1 },
        ]);
        const unpatch = patchMethod<ScrollView["updateLayout"]>(
            transcript,
            "updateLayout",
            (original) =>
                function (this: ScrollView, height, viewportHeight, requestRender) {
                    original.call(this, height, viewportHeight, requestRender);
                    contentHeight = height;
                    // New rows can push a message off the screen only once they are laid out.
                    const next = pinnedRows();
                    if (next.length !== rows.length || next.some((line, at) => line !== rows[at]))
                        requestRender();
                },
        );
        const place = (component: Component) => {
            if (isViewportTUI(tui)) tui.setLayoutRoot(component);
        };
        scroll = transcript;
        place(layout);
        release = () => {
            unpatch();
            if (mountedRoot() === layout) place(root);
            scroll = undefined;
            rows.length = 0;
            release = undefined;
        };
    };

    return {
        sync() {
            const tui = getTui() as (TranscriptTui & TUI) | undefined;
            const root = mountedRoot();
            if (!tui || !root || !isViewportTUI(tui)) return;
            const transcript =
                root instanceof Container
                    ? root.children.find((child) => child instanceof ScrollView)
                    : undefined;
            // The layout that already holds the pinned rows has Pi's whole layout below them.
            if (!transcript) return;
            release?.();
            mount(tui, root, transcript);
        },
        dispose() {
            release?.();
        },
    };
}
