import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { composerFrameHost } from "./handles.ts";
import type { ComposerBannerContent, ComposerFrameHost } from "./types.ts";

export interface ComposerBannerOptions {
    readonly theme: Theme;
    /** How the notice looks on its own. */
    readonly plain: Component;
}

/**
 * A notice above the input box that the theme draws as a part of its frame, and that keeps its plain
 * look while there is no frame. Like `ThemedCard`, it looks the theme up on every frame and does not ask
 * a theme again that failed to draw it.
 */
export class ComposerBanner implements Component {
    private readonly content: () => ComposerBannerContent;
    private readonly options: ComposerBannerOptions;
    private failed: ComposerFrameHost | undefined;

    /** `content` is read on every frame. */
    constructor(content: () => ComposerBannerContent, options: ComposerBannerOptions) {
        this.content = content;
        this.options = options;
    }

    render(width: number): readonly string[] {
        const { theme, plain } = this.options;
        const frame = composerFrameHost.read();
        if (frame?.active && frame.renderAboveBanner && frame !== this.failed) {
            try {
                return frame.renderAboveBanner(width, theme, this.content());
            } catch {
                this.failed = frame;
            }
        }
        return plain.render(width);
    }

    invalidate(): void {
        this.options.plain.invalidate();
    }
}
