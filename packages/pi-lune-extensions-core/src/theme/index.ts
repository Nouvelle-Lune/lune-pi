/**
 * Lets an extension look like the Lune theme while the user has it on, without depending on it.
 *
 * Messages and notices draw themselves with the theme or in their plain look; tool rows and labels are
 * registered, and the theme draws them. Nothing here needs the theme to be installed or loaded first.
 * host.ts is the theme's side of the same contract, and docs/theme.md explains both.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
    compactionStatus,
    composerDockHost,
    composerFrameHost,
    labels,
    themeRenderer,
    toolPresenters,
} from "./handles.ts";
import type {
    CompactionProgress,
    ComposerDockHost,
    ComposerFrameHost,
    ComposerLabel,
    LuneThemeRenderer,
    LuneThemeTokens,
    LuneToolPresenter,
} from "./types.ts";

export { ComposerBanner } from "./composer-banner.ts";
export type { ComposerBannerOptions } from "./composer-banner.ts";
export { ThemedCard } from "./themed-card.ts";
export type { ThemedCardContent, ThemedCardOptions } from "./themed-card.ts";
export type * from "./types.ts";

/** The theme while it draws the transcript. Ask again on every frame: the user can switch it any time. */
export function luneThemeRenderer(): LuneThemeRenderer | undefined {
    return themeRenderer.read();
}

/** The theme's colors, for panels that draw themselves. Undefined while the theme is off. */
export function luneThemeTokens(theme: Theme): LuneThemeTokens | undefined {
    try {
        return themeRenderer.read()?.tokens?.(theme);
    } catch {
        // The panel has colors of its own, and an exception while Pi draws would end the process.
        return undefined;
    }
}

/** The frame around the input box, while the theme draws one. */
export function composerFrame(): ComposerFrameHost | undefined {
    const frame = composerFrameHost.read();
    return frame?.active ? frame : undefined;
}

/** Tells the theme how to show calls of these tools. Release them in `session_shutdown`. */
export function registerToolPresenters(
    presenters: Readonly<Record<string, LuneToolPresenter>>,
): () => void {
    const releases = Object.entries(presenters).map(([name, presenter]) =>
        toolPresenters.register(name, presenter),
    );
    return () => {
        for (const release of releases) release();
    };
}

/** Puts a label on the input box. Release it in `session_shutdown`. */
export function registerComposerLabel(id: string, label: ComposerLabel): () => void {
    return labels.register(id, label);
}

/** Offers a Dock to the input box, which then leaves its bottom edge to it. */
export function publishComposerDock(dock: ComposerDockHost): () => void {
    return composerDockHost.publish(dock);
}

/**
 * Tells the input box how far a compaction is. Publish again whenever that changes, and release it when
 * the compaction ends. A subagent compacts in the same process, so publish only for the session on
 * screen: from a mounted widget, for example.
 */
export function publishCompactionProgress(progress: CompactionProgress): () => void {
    return compactionStatus.publish(progress);
}
