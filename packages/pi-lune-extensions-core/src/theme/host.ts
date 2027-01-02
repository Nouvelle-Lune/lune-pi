/**
 * The theme's side of the contract: it publishes what it can draw and reads what others registered.
 *
 * Only a theme needs this entry. The registries change at any time, so read them on every frame.
 */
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
    LuneToolPresenter,
} from "./types.ts";

/** Publish it only while the theme draws the transcript; the release takes it back. */
export function publishThemeRenderer(renderer: LuneThemeRenderer): () => void {
    return themeRenderer.publish(renderer);
}

/** Publish it only while the theme draws the input box. The labels learn that it came and went. */
export function publishComposerFrame(frame: ComposerFrameHost): () => void {
    const release = composerFrameHost.publish(frame);
    announceFrame();
    return () => {
        release();
        announceFrame();
    };
}

function announceFrame(): void {
    for (const label of composerLabels()) label.onFrameChange?.();
}

export function lookupToolPresenter(name: string): LuneToolPresenter | undefined {
    const presenter = toolPresenters.entries()?.get(name);
    return presenter?.version === 1 ? presenter : undefined;
}

export function composerLabels(): readonly ComposerLabel[] {
    return [...(labels.entries()?.values() ?? [])];
}

/** The Dock that wants to close the frame of the input box. */
export function composerDock(): ComposerDockHost | undefined {
    const dock = composerDockHost.read();
    return dock?.attachesToComposer() ? dock : undefined;
}

/** What an extension tells of the compaction under way. */
export function compactionProgress(): CompactionProgress | undefined {
    return compactionStatus.read();
}
