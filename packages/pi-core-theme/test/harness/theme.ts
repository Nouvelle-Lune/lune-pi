import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TestContext } from "node:test";

export function enableBoldStyling(t: TestContext, theme: Theme): void {
    // Chalk disables Theme.bold outside a TTY; Pi's explicit styler still emits SGR.
    t.mock.method(theme, "bold", (text: string) => theme.style(text, { bold: true }));
}
