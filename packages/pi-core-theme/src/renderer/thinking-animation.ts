import type { Theme } from "@earendil-works/pi-coding-agent";
import { foregroundAnsi, mixColors, type Color } from "@earendil-works/pi-tui";
import { stageColor } from "../ui/style.ts";

// Every frame re-renders the whole transcript, so long sessions pay this rate in CPU while thinking.
export const THINKING_FPS = 30;
export const THINKING_FRAME_MS = 1000 / THINKING_FPS;
export const thinkingFrame = () => Math.floor(Date.now() / THINKING_FRAME_MS);
const stars = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];

// Only the thinking heading animates; cached Markdown rows never participate in these color frames.
export class ThinkingAnimation {
    private colors?: Theme["colors"];
    private gold?: Color;
    private palette: string[] = [];
    // The shimmer swells from quiet text to the thinking stage color.
    private color(theme: Theme, amount: number): string {
        const gold = stageColor(theme, "thinking");
        if (this.colors !== theme.colors || this.gold !== gold) {
            this.colors = theme.colors;
            this.gold = gold;
            this.palette = Array.from({ length: 64 }, (_, index) =>
                foregroundAnsi(
                    mixColors(theme.colors.thinkingText, gold, index / 63, "srgb"),
                    theme.getColorMode(),
                ),
            );
        }
        return this.palette[Math.round(amount * 63)]!;
    }
    render(theme: Theme, now: number): string {
        const phase = now / 900;
        const star = stars[Math.floor(now / 120) % stars.length]!;
        const mark = this.color(theme, (Math.sin(phase * Math.PI * 2) + 1) / 2) + star;
        const title = [..."Thinking"]
            .map(
                (char, index) =>
                    this.color(theme, (Math.cos(phase * Math.PI * 2 - index * 0.6) + 1) / 2) + char,
            )
            .join("");
        return `${mark}\x1b[39m ${title}\x1b[39m`;
    }
}
