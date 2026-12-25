/** What this package asks the Lune theme, and what it does instead while the theme is off. */
import type { Theme } from "@earendil-works/pi-coding-agent";
import { luneThemeRenderer, luneThemeTokens } from "@lune_99/pi-lune-extensions-core/theme";

/** Whether the theme tells voices, which only its narrative transcript does. */
export function tellsVoices(): boolean {
    return luneThemeRenderer()?.renderVoice !== undefined;
}

/** The theme's color for the words that matter most. */
export function inkText(theme: Theme, text: string): string {
    return luneThemeTokens(theme)?.inkText(text) ?? theme.fg("text", text);
}

/** A whole row on the surface of the selected item. */
export function paintSelected(theme: Theme, row: string): string {
    const tokens = luneThemeTokens(theme);
    if (tokens) return tokens.paintRow(row, "surfaceActive");
    // A style reset inside the row would also end its background.
    return row
        .split(/(\x1b\[[\d;:]*m)/u)
        .map((part, index) => (index % 2 === 0 && part ? theme.bg("selectedBg", part) : part))
        .join("");
}
