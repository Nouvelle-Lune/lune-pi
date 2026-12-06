import { CustomEditor, type ExtensionContext, type Theme } from "@earendil-works/pi-coding-agent";
import { ImagePlaceholders } from "./image-placeholders.ts";
import { paintRow, surface } from "./style.ts";

/** Two columns: the arrow and one space, so the fake cursor never sits in column 0. */
export const PROMPT_GUTTER = 2;
const ARROW = "❯";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
type SubmitHandler = NonNullable<CustomEditor["onSubmit"]>;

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
/** The live Pi theme, read on each render so a palette change repaints the prompt surface. */
export type PromptTheme = () => Theme | undefined;

/**
 * Pi's own editor with a prompt arrow in the left gutter of the first input line. Pasted images,
 * from the clipboard, a file drop or a Finder copy, show as `[Image #n]` while collapseImages
 * allows it; every text Pi takes out of the editor has the paths, also after it is turned off.
 * The input rows sit on the raised surface, between Pi's own borders.
 */
export class PromptEditor extends CustomEditor {
    private readonly images = new ImagePlaceholders();
    private readonly collapseImages: CollapseImages;
    /** When set, the input rows sit on the raised surface between the two borders. */
    surfaceTheme?: PromptTheme;

    constructor(
        collapseImages: CollapseImages,
        ...[tui, theme, keybindings, options]: ConstructorParameters<typeof CustomEditor>
    ) {
        super(tui, theme, keybindings, {
            ...options,
            paddingX: Math.max(PROMPT_GUTTER, options?.paddingX ?? 0),
        });
        this.collapseImages = collapseImages;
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

    // Pi re-applies its editorPaddingX setting through this; a smaller value would eat the gutter.
    override setPaddingX(padding: number): void {
        super.setPaddingX(Math.max(PROMPT_GUTTER, Number.isFinite(padding) ? padding : 0));
    }

    override render(width: number): string[] {
        const lines = super.render(width);
        // Narrow widths clamp the padding below the gutter; the text then keeps its column.
        const padding = Math.min(this.getPaddingX(), Math.max(0, Math.floor((width - 1) / 2)));
        if (padding >= PROMPT_GUTTER && lines.length > 1)
            lines[1] = this.borderColor(ARROW) + lines[1]!.slice(1);
        const theme = this.surfaceTheme?.();
        // Pi keeps the count private; without it the rows keep the terminal background.
        const rows = (this as unknown as { renderedVisibleLineCount?: unknown })
            .renderedVisibleLineCount;
        if (theme && typeof rows === "number" && rows + 2 <= lines.length) {
            const background = surface(theme, "surfaceRaised");
            for (let row = 1; row <= rows; row++)
                lines[row] = paintRow(theme, lines[row]!, background);
        }
        return lines;
    }
}

/** An editor factory with the options Pi gives its default editor. */
export function createPromptEditor(
    collapseImages: CollapseImages,
    surfaceTheme?: PromptTheme,
): EditorFactory {
    return (tui, theme, keybindings) => {
        const editor = new PromptEditor(collapseImages, tui, theme, keybindings, {
            embedWorkingStatus: true,
        });
        editor.surfaceTheme = surfaceTheme;
        return editor;
    };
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
    const factory = createPromptEditor(collapseImages, () => ui.theme);
    ui.setEditorComponent(factory);
    return () => {
        if (ui.getEditorComponent() === factory) ui.setEditorComponent(undefined);
    };
}
