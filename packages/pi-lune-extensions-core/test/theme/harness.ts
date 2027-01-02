import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";

/** The global names of the guide, under which the theme and the extensions meet. */
export const NAMES = {
    renderer: "@lune_99/pi-core-theme/renderer/v1",
    frame: "@lune_99/pi-core-theme/composer-frame/v1",
    presenters: "@lune_99/pi-core-theme/tool-presenter/v1",
    labels: "@lune_99/pi-core-theme/composer-labels/v1",
    dock: "@lune_99/pi-dock/composer-dock/v1",
    compaction: "@lune_99/pi-core-theme/compaction-progress/v1",
} as const;

export const globals = globalThis as Record<symbol, unknown>;

export function removeThemeGlobals(): void {
    for (const name of Object.values(NAMES)) delete globals[Symbol.for(name)];
}

export const piTheme = {} as Theme;

export function rows(...lines: string[]): Component {
    return { render: () => lines, invalidate() {} };
}
