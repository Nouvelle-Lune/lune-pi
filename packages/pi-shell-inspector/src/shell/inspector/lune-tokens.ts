import type { Theme } from "@earendil-works/pi-coding-agent";

/**
 * Lune theme token handle, declared here rather than imported: the theme is another package, so
 * both sides share one versioned global symbol and either can load first or be toggled at runtime.
 */
const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");

type LuneStage = "thinking" | "search" | "read" | "edit" | "run" | "agent";
type LuneSurface = "surfaceRaised" | "surfaceActive";

/** The palette access the inspector needs; every method already returns styled text. */
export interface LuneThemeTokens {
    stageText(stage: LuneStage, text: string): string;
    inkText(text: string): string;
    paintRow(line: string, layer: LuneSurface): string;
}

interface LuneThemeRenderer {
    readonly version: 1;
    tokens?(theme: Theme): LuneThemeTokens;
}

/**
 * Resolve the active theme's tokens, or undefined while the theme is absent or switched off.
 *
 * Read on every frame: the theme can be reloaded or disabled while the inspector stays open, and a
 * cached handle would keep drawing a palette that no longer exists.
 */
export function luneThemeTokens(theme: Theme): LuneThemeTokens | undefined {
    const renderer = (globalThis as Record<symbol, unknown>)[LUNE_THEME_RENDERER] as
        | LuneThemeRenderer
        | undefined;

    if (renderer?.version !== 1) {
        return undefined;
    }

    try {
        return renderer.tokens?.(theme);
    } catch {
        // A malformed theme must not take the inspector down with it.
        return undefined;
    }
}
