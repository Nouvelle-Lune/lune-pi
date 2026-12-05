import { CustomEditor, type ExtensionContext } from "@earendil-works/pi-coding-agent";

/** Two columns: the arrow and one space, so the fake cursor never sits in column 0. */
export const PROMPT_GUTTER = 2;
const ARROW = "❯";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;

/** Pi's own editor with a prompt arrow in the left gutter of the first input line. */
export class PromptEditor extends CustomEditor {
    constructor(...[tui, theme, keybindings, options]: ConstructorParameters<typeof CustomEditor>) {
        super(tui, theme, keybindings, {
            ...options,
            paddingX: Math.max(PROMPT_GUTTER, options?.paddingX ?? 0),
        });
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
        return lines;
    }
}

/** Matches the options Pi gives its default editor. */
export const createPromptEditor: EditorFactory = (tui, theme, keybindings) =>
    new PromptEditor(tui, theme, keybindings, { embedWorkingStatus: true });

/**
 * Installs the prompt editor unless another extension already owns the editor slot; wrapping an
 * arbitrary editor factory cannot be done safely. Returns a release that only removes its own factory.
 */
export function installPromptEditor(ui: ExtensionContext["ui"]): (() => void) | undefined {
    if (typeof ui.setEditorComponent !== "function" || typeof ui.getEditorComponent !== "function")
        return undefined;
    if (ui.getEditorComponent()) return undefined;
    ui.setEditorComponent(createPromptEditor);
    return () => {
        if (ui.getEditorComponent() === createPromptEditor) ui.setEditorComponent(undefined);
    };
}
