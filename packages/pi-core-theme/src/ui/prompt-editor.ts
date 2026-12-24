import { stripVTControlCharacters } from "node:util";
import { CustomEditor, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
    COMPOSER_FRAME_SYMBOL,
    composerLabels,
    type ComposerBannerOptions,
    type ComposerFrameHost,
} from "../protocol.ts";
import { singleLine } from "../renderer/tool/summary.ts";
import { ImagePlaceholders, sessionImages } from "./image-placeholders.ts";
import { paintRow, SEPARATOR, stageText, surface } from "./style.ts";

/**
 * Handshake with the dock, declared on both sides so neither package imports the other. Each side
 * reads the other's handle live, so load order and runtime toggles never leave a stale frame.
 */
const DOCK_DECK_SYMBOL = Symbol.for("@lune_99/pi-dock/composer-dock/v1");

interface ComposerDockHost {
    readonly version: 1;
    attachesToComposer(): boolean;
    /** Optional focus key-hint rule embedded into the `├...┤` seam while the dock has focus. */
    renderFocusRule?(
        innerWidth: number,
        theme: Theme,
        ruleColor?: (text: string) => string,
    ): string | undefined;
}

/**
 * Columns the framed editor spends on its left gutter, mirrored as right padding: a space, the
 * wall, a space, the arrow and a space. The frame needs all five to slice the padding safely.
 */
const FRAME_PADDING = 5;
/** Columns reserved at each side of the input, so the fake cursor never sits in column 0. */
export const PROMPT_GUTTER = FRAME_PADDING;
/** The unboxed fallback only needs the arrow and the space after it. */
const ARROW_GUTTER = 2;
/** Below this width the walls would leave no room for text, so the editor keeps plain rules. */
const MIN_FRAME_WIDTH = 24;

export function renderAboveBanner(
    width: number,
    theme: Theme,
    { glyph, label, body, stage = "thinking", right, maxLines = 2 }: ComposerBannerOptions,
): string[] {
    if (width <= 0 || maxLines <= 0) return [];
    const heading =
        (glyph ? `${stageText(theme, stage, glyph)} ` : "") +
        stageText(theme, stage, label.toUpperCase());
    const detail = heading + (body ? theme.fg("dim", SEPARATOR) + theme.fg("text", body) : "");
    if (width < MIN_FRAME_WIDTH) {
        const line = detail + (right ? theme.fg("dim", SEPARATOR) + theme.fg("muted", right) : "");
        return wrapTextWithAnsi(line, width)
            .slice(0, maxLines)
            .map((row) => truncateToWidth(row, width, ""));
    }

    const innerWidth = width - 4;
    const status = right ? theme.fg("muted", singleLine(right)) : "";
    const background = surface(theme, "surfaceRaised");
    const rows = wrapTextWithAnsi(detail, innerWidth);
    return rows.slice(0, maxLines).map((row, index, visible) => {
        const ellipsis = rows.length > visible.length && index === visible.length - 1;
        let text = ellipsis
            ? truncateToWidth(row, innerWidth - 1, "") + "…"
            : truncateToWidth(row, innerWidth, "");
        // A clipped continuation takes precedence over status on a one-line banner.
        if (index === 0 && status && !ellipsis) {
            const gap = innerWidth - visibleWidth(text) - visibleWidth(status);
            if (gap >= 2) text += " ".repeat(gap) + status;
        }
        const fill = text + " ".repeat(innerWidth - visibleWidth(text));
        return ` ${paintRow(theme, ` ${fill} `, background)} `;
    });
}

const ARROW = "❯";
/** Quiet multiline hint embedded on the right of the top rule when Pi's status leaves room. */
const TOP_HINT = "Shift+Enter newline";
const TOP_HINT_WIDTH = TOP_HINT.length + 4;
/** What a label on the bottom edge adds around its text: a space at each side and two dashes. */
const LABEL_EDGE = 4;
/** Dashes the bottom edge keeps in front of its labels, so they read as part of the edge. */
const LABEL_LEAD = 2;
/** Columns the frame's rounded ends take from the top rule: ` ╭` and `╮ `. */
const FRAME_ENDS = 4;
/** Columns Pi's rule keeps around its working status: `── ` before it and ` ─` after. */
const STATUS_RULE = 5;

/** How wide Pi's working status may run on the prompt's top rule in a terminal `columns` wide. */
export function workingStatusWidth(columns: number): number {
    return Math.max(1, columns - FRAME_ENDS - STATUS_RULE);
}

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
type EditorArguments = ConstructorParameters<typeof CustomEditor>;
type SubmitHandler = NonNullable<CustomEditor["onSubmit"]>;

/** Pi's options plus Lune's theme getter; the factory theme only carries borders and the select list. */
type PromptEditorOptions = NonNullable<EditorArguments[3]> & {
    getTheme?: () => Theme;
    /** Where pasted images get their numbers; an editor on its own numbers them from 1. */
    images?: ImagePlaceholders;
};

/** The text of one whole bracketed paste, as Pi's terminal delivers it. */
function pastedText(data: string): string | undefined {
    if (!data.startsWith(PASTE_START) || !data.endsWith(PASTE_END)) return undefined;
    const text = data.slice(PASTE_START.length, -PASTE_END.length);
    return text.includes(PASTE_END) ? undefined : text;
}

/** Pi's bash mode; its commands need the paths as written, quotes included. */
const isBashCommand = (text: string) => text.trimStart().startsWith("!");

/** Whether pasted images show as placeholders; read on each paste, so a settings change applies at once. */
export type CollapseImages = () => boolean;

/**
 * Pi's own editor inside the composer frame: a rounded box whose top rule carries Pi's working
 * spinner and whose body keeps the prompt arrow in the left wall. Pasted images, from the
 * clipboard, a file drop or a Finder copy, show as `[Image #n]` while collapseImages allows it;
 * every text Pi takes out of the editor has the paths, also after it is turned off.
 * The input rows keep the terminal background, like the rest of the transcript.
 */
export class PromptEditor extends CustomEditor {
    private readonly images: ImagePlaceholders;
    private readonly collapseImages: CollapseImages;
    private readonly getTheme: (() => Theme) | undefined;

    constructor(
        collapseImages: CollapseImages,
        tui: EditorArguments[0],
        theme: EditorArguments[1],
        keybindings: EditorArguments[2],
        options?: PromptEditorOptions,
    ) {
        const { getTheme, images, ...editorOptions } = options ?? {};
        super(tui, theme, keybindings, {
            ...editorOptions,
            paddingX: Math.max(FRAME_PADDING, editorOptions.paddingX ?? 0),
        });
        this.collapseImages = collapseImages;
        this.images = images ?? new ImagePlaceholders();
        this.getTheme = getTheme;
        // Enter submits through a private Editor method that expands only Pi's own paste markers,
        // and Pi assigns onSubmit after construction, so the handler is wrapped on assignment.
        let submit: SubmitHandler | undefined;
        Object.defineProperty(this, "onSubmit", {
            configurable: true,
            enumerable: true,
            get: () => submit,
            set: (handler: SubmitHandler | undefined) => {
                submit = handler && ((text) => handler(this.images.expand(text)));
            },
        });
    }

    // Terminals paste an image or dropped files as their paths.
    override handleInput(data: string): void {
        const pasted = pastedText(data);
        const collapsed =
            pasted === undefined || !this.collapsing(this.getText())
                ? pasted
                : this.images.collapse(pasted);
        if (pasted === undefined || collapsed === pasted) {
            super.handleInput(data);
            return;
        }
        // Pi spaces a pasted path from a word before the cursor; a placeholder does not start like a path.
        const space = /^[/~.]/.test(pasted) && /\w/.test(this.characterBeforeCursor()) ? " " : "";
        super.handleInput(`${PASTE_START}${space}${collapsed}${PASTE_END}`);
    }

    // Pi's Ctrl+V inserts the path of a clipboard image or of files copied in Finder.
    override insertTextAtCursor(text: string): void {
        super.insertTextAtCursor(
            this.collapsing(this.getText()) ? this.images.collapse(text) : text,
        );
    }

    override setText(text: string): void {
        super.setText(this.collapsing(text) ? this.images.collapse(text) : text);
    }

    override getExpandedText(): string {
        return this.images.expand(super.getExpandedText());
    }

    // Pi also fills history from earlier sessions; numbering their images would skip numbers here.
    override addToHistory(text: string): void {
        super.addToHistory(this.collapsing(text) ? this.images.collapseKnown(text) : text);
    }

    /** Whether image paths in an input of this text become placeholders. */
    private collapsing(text: string): boolean {
        return !isBashCommand(text) && this.collapseImages();
    }

    private characterBeforeCursor(): string {
        const { line, col } = this.getCursor();
        return col > 0 ? (this.getLines()[line]?.[col - 1] ?? "") : "";
    }

    // Pi re-applies its editorPaddingX setting through this; a smaller value would eat the frame.
    override setPaddingX(padding: number): void {
        super.setPaddingX(Math.max(FRAME_PADDING, Number.isFinite(padding) ? padding : 0));
    }

    // Pi's own rule already carries the working spinner and the `↑ N more` indicator, so the
    // frame only rounds its ends and places a quiet newline hint when room permits.
    protected override renderTopBorder(width: number, hiddenLineCount: number): string {
        if (width < MIN_FRAME_WIDTH) return super.renderTopBorder(width, hiddenLineCount);
        const innerWidth = width - FRAME_ENDS;
        const base = super.renderTopBorder(innerWidth, hiddenLineCount);
        const inner = this.embedTopHint(base, innerWidth, hiddenLineCount);
        return " " + this.borderColor("╭") + inner + this.borderColor("╮") + " ";
    }

    /** Places a quiet newline key hint on the top rule when Pi's own status leaves room for it. */
    private embedTopHint(base: string, innerWidth: number, hiddenLineCount: number): string {
        if (hiddenLineCount > 0 || innerWidth < TOP_HINT_WIDTH + 2) return base;
        const theme = this.getTheme?.();
        if (!theme) return base;
        // Require an unbroken dash tail so the hint never crowds Pi's working spinner.
        if (!stripVTControlCharacters(base).endsWith("─".repeat(TOP_HINT_WIDTH + 1))) return base;
        const prefix = super.renderTopBorder(innerWidth - TOP_HINT_WIDTH, 0);
        return prefix + " " + theme.fg("dim", TOP_HINT) + " " + this.borderColor("──");
    }

    protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
        if (width < MIN_FRAME_WIDTH) return super.renderBottomBorder(width, hiddenLineCount);
        const innerWidth = width - 4;
        const dock = this.dockHost(width);
        // Pi's fullscreen VStack gives the editor minSize 3, so the editor owns the `├...┤` seam
        // directly above the attached dock deck instead of dropping its third row.
        if (dock) {
            if (!this.isShowingAutocomplete() && hiddenLineCount === 0) {
                return this.renderConnector(innerWidth, dock);
            }
            const inner = super.renderBottomBorder(innerWidth, hiddenLineCount);
            return " " + this.borderColor("├") + inner + this.borderColor("┤") + " ";
        }
        const inner = super.renderBottomBorder(innerWidth, hiddenLineCount);
        return this.isShowingAutocomplete()
            ? " " + this.borderColor("├") + inner + this.borderColor("┤") + " "
            : this.closingEdge(inner);
    }

    /** ` ╰──── LABEL ──╯ `: the labels of other extensions take the place of the last dashes. */
    private closingEdge(inner: string): string {
        const theme = this.getTheme?.();
        const dashes = /─*$/u.exec(stripVTControlCharacters(inner))![0].length;
        const labels = theme ? this.labelTail(theme, dashes - LABEL_LEAD) : "";
        const rule = labels
            ? truncateToWidth(inner, visibleWidth(inner) - visibleWidth(labels), "") + labels
            : inner;
        return " " + this.borderColor("╰") + rule + this.borderColor("╯") + " ";
    }

    private labelTail(theme: Theme, width: number): string {
        let tail = "";
        for (const label of composerLabels()) {
            const room = width - visibleWidth(tail) - LABEL_EDGE;
            const text = room > 0 ? label.render(room, theme) : undefined;
            if (text && visibleWidth(text) <= room) tail += ` ${text} ${this.borderColor("──")}`;
        }
        return tail;
    }

    override render(width: number): string[] {
        const lines = super.render(width);
        const arrow = this.promptArrow();
        // Narrow widths clamp the padding below the frame; the text then keeps its column.
        const padding = Math.min(this.getPaddingX(), Math.max(0, Math.floor((width - 1) / 2)));
        if (width < MIN_FRAME_WIDTH || lines.length < 3) {
            if (padding >= ARROW_GUTTER && lines.length > 1) lines[1] = arrow + lines[1]!.slice(1);
            return lines;
        }
        const autocomplete = this.isShowingAutocomplete();
        const bottom = autocomplete ? 1 + this.visibleLineCount(lines) : lines.length - 1;
        for (let index = 1; index < lines.length; index++) {
            if (index === bottom) continue;
            const line = lines[index]!;
            // Pi pads both ends with plain spaces, also when the cursor overflows into the
            // padding, so the walls can never cut through an escape sequence.
            if (!line.startsWith("     ") || !line.endsWith("  ")) continue;
            const gutter =
                index === 1
                    ? ` ${this.borderColor("│")} ${arrow} `
                    : ` ${this.borderColor("│")}   `;
            lines[index] = gutter + line.slice(FRAME_PADDING, -2) + this.borderColor("│") + " ";
        }
        if (autocomplete) {
            const dock = this.dockHost(width);
            lines.push(
                dock
                    ? this.renderConnector(width - 4, dock)
                    : this.closingEdge(this.borderColor("─".repeat(width - 4))),
            );
        }
        return lines;
    }

    /** Inner rule separating the editor from the attached dock, carrying dock hints while focused. */
    private renderConnector(innerWidth: number, dock: ComposerDockHost): string {
        const theme = this.getTheme?.();
        const focused = theme
            ? dock.renderFocusRule?.(innerWidth, theme, this.borderColor)
            : undefined;
        const fill = focused ?? this.borderColor("─".repeat(innerWidth));
        return " " + this.borderColor("├") + fill + this.borderColor("┤") + " ";
    }

    /** Bash commands keep the plain border colour; the prompt pointer takes the accent. */
    private promptArrow(): string {
        if (isBashCommand(this.getText())) return this.borderColor(ARROW);
        return this.getTheme?.()?.fg("accent", ARROW) ?? this.borderColor(ARROW);
    }

    private visibleLineCount(lines: readonly string[]): number {
        // Pi keeps the count private; it is the number of body rows before the bottom border.
        const count = (this as unknown as { renderedVisibleLineCount?: number })
            .renderedVisibleLineCount;
        return count ?? lines.length - 2;
    }

    /** Read on every frame: the dock publishes and withdraws its deck without notifying the editor. */
    private dockHost(width: number): ComposerDockHost | undefined {
        if (width < MIN_FRAME_WIDTH) return undefined;
        const dock = (globalThis as Record<symbol, unknown>)[DOCK_DECK_SYMBOL] as
            | ComposerDockHost
            | undefined;
        return dock?.version === 1 && dock.attachesToComposer() ? dock : undefined;
    }
}

/** An editor factory with the options Pi gives its default editor. */
export function createPromptEditor(
    collapseImages: CollapseImages,
    getTheme?: () => Theme,
): EditorFactory {
    return (tui, theme, keybindings) =>
        new PromptEditor(collapseImages, tui, theme, keybindings, {
            embedWorkingStatus: true,
            getTheme,
        });
}

/**
 * Installs the prompt editor unless another extension already owns the editor slot; wrapping an
 * arbitrary editor factory cannot be done safely. Returns a release that only removes its own factory.
 */
export function installPromptEditor(
    ui: ExtensionContext["ui"],
    collapseImages: CollapseImages,
): (() => void) | undefined {
    if (typeof ui.setEditorComponent !== "function" || typeof ui.getEditorComponent !== "function")
        return undefined;
    if (ui.getEditorComponent()) return undefined;
    let activeEditor: PromptEditor | undefined;
    const factory: EditorFactory = (tui, theme, keybindings) => {
        activeEditor = new PromptEditor(collapseImages, tui, theme, keybindings, {
            embedWorkingStatus: true,
            getTheme: () => ui.theme,
            images: sessionImages,
        });
        return activeEditor;
    };
    const frame: ComposerFrameHost = {
        version: 1,
        active: true,
        borderColor: (text: string) =>
            activeEditor ? activeEditor.borderColor(text) : ui.theme.fg("border", text),
        renderAboveBanner,
        drawsLabels: true,
    };
    const hosts = globalThis as Record<symbol, unknown>;
    ui.setEditorComponent(factory);
    hosts[COMPOSER_FRAME_SYMBOL] = frame;
    announceFrame();
    return () => {
        activeEditor = undefined;
        if (ui.getEditorComponent() === factory) ui.setEditorComponent(undefined);
        // Another owner may have replaced the frame while this release was pending.
        if (hosts[COMPOSER_FRAME_SYMBOL] === frame) delete hosts[COMPOSER_FRAME_SYMBOL];
        announceFrame();
    };
}

function announceFrame(): void {
    for (const label of composerLabels()) label.onFrameChange?.();
}
