import type { Theme, ThemeBg } from "@earendil-works/pi-coding-agent";
import type { Color, Component } from "@earendil-works/pi-tui";

import type { ReportStatus, SettledState } from "../run/types.ts";

/**
 * Core Theme publishes its renderer here only while it draws the transcript, so a missing value
 * means the theme is off or not installed.
 */
const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");

/**
 * Core Theme hosts its tool presenters here while it is loaded, so both sides can be installed and
 * reloaded in either order. The package never imports Core Theme; this symbol is the whole contract.
 */
export const LUNE_TOOL_PRESENTERS = Symbol.for("@lune_99/pi-core-theme/tool-presenter/v1");

export type LuneActivityStatus = "running" | "done" | "failed" | "cancelled" | "waiting";
/** A stage names the kind of action, never its outcome. */
export type LuneStage = "thinking" | "search" | "read" | "edit" | "run" | "agent";
export type LuneTone = "text" | "muted" | "dim" | "accent" | "success" | "warning" | "error";
export type LuneSurface = "surfaceRaised" | "surfaceActive";

/** The part of Core Theme's renderer contract this package uses; Core Theme is never a dependency. */
export interface LuneActivity {
    title: string;
    summary?: string;
    /** The stage hue of the activity; without one the theme inherits it from uniform entries. */
    readonly stage?: LuneStage;
    /** How a narrative transcript tells the activity as one row, such as `Heard from 2 subagents`. */
    readonly told?: {
        readonly verb: string;
        readonly one: string;
        readonly many?: string;
        /** Names each entry before its summary. */
        readonly named?: boolean;
    };
    entries: readonly {
        /** The run, which the theme matches to the calls about it. */
        id?: string;
        name: string;
        summary?: string;
        /** The entry's own stage hue, which the theme inherits from its name when unset. */
        readonly stage?: LuneStage;
        status: LuneActivityStatus;
        detail?: string;
        durationMs?: number;
        error?: string;
        /** Display text without terminal control sequences. */
        output?: string;
        fullOutputPath?: string;
    }[];
}

/** Core Theme's palette-bound tokens, for surfaces that draw before a card exists. */
export interface LuneThemeTokens {
    stageColor(stage: LuneStage): Color;
    stageText(stage: LuneStage, text: string): string;
    inkColor(): Color;
    inkText(text: string): string;
    controlBorderColor(): Color;
    surface(layer: LuneSurface): Color | ThemeBg;
    paintRow(line: string, layer: LuneSurface): string;
}

export interface LuneThemeRenderer {
    readonly version: 1;
    renderActivity(
        activity: LuneActivity,
        options: {
            expanded: boolean;
            /** Lets the theme remember what a click opened; Pi rebuilds message components often. */
            key?: object;
        },
        theme: Theme,
    ): Component;
    tokens?(theme: Theme): LuneThemeTokens;
}

export interface LuneToolPresenterContext {
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly cwd?: string;
    readonly isPartial: boolean;
    readonly isError: boolean;
    readonly result?: {
        readonly content: readonly { readonly type: string; readonly text?: string }[];
        readonly details?: unknown;
    };
}

export interface LuneToolMetaItem {
    readonly label: string;
    readonly value: string;
    readonly tone?: LuneTone;
}

export interface LuneToolFieldItem {
    readonly label: string;
    readonly value: string;
    readonly tone?: LuneTone;
}

export interface LuneToolQaItem {
    readonly header?: string;
    readonly question: string;
    readonly answer?: string;
    readonly answerTone?: LuneTone;
}

export type LuneToolBlock =
    | { readonly kind: "meta"; readonly items: readonly LuneToolMetaItem[] }
    | { readonly kind: "section"; readonly title: string }
    | { readonly kind: "fields"; readonly items: readonly LuneToolFieldItem[] }
    | { readonly kind: "qa"; readonly items: readonly LuneToolQaItem[] }
    | { readonly kind: "markdown"; readonly text: string; readonly maxLines?: number }
    | {
          readonly kind: "text";
          readonly text: string;
          readonly tone?: LuneTone;
          readonly maxLines?: number;
      };

/** The run a call is about; its start, messages, checks and notice share the id. */
export interface LuneToolSubject {
    readonly id: string;
    readonly label?: string;
    readonly status?: LuneActivityStatus;
    readonly detail?: string;
}

export interface LuneToolHeadingPresentation {
    /** Optional 6-stage color override for the tool name. */
    readonly stage?: LuneStage;
    /** Optional semantic status override; `waiting` drives the amber `?` mark. */
    readonly status?: LuneActivityStatus;
    /** A single-line summary that replaces the generic one. */
    readonly summary?: string;
    /** Right-aligned metadata replacing `N lines`; `""` suppresses that fact. */
    readonly detail?: string;
    readonly detailTone?: LuneTone;
    readonly subjects?: readonly LuneToolSubject[];
}

export interface LuneToolExpandedPresentation {
    readonly blocks: readonly LuneToolBlock[];
    readonly fullOutput?: { readonly title?: string; readonly text: string };
}

export interface LuneToolPresenter {
    readonly version: 1;
    presentHeading?(context: LuneToolPresenterContext): LuneToolHeadingPresentation | undefined;
    presentExpanded?(context: LuneToolPresenterContext): LuneToolExpandedPresentation | undefined;
}

export interface LuneToolPresenterRegistry {
    readonly version: 1;
    readonly presenters: Map<string, LuneToolPresenter>;
}

const hosts = globalThis as Record<symbol, unknown>;

/**
 * Register on the global registry, or on the one an earlier load left. Core Theme may load before
 * or after this package, so the registry is created by whichever side arrives first.
 */
export function registerToolPresenter(name: string, presenter: LuneToolPresenter): () => void {
    let registry = hosts[LUNE_TOOL_PRESENTERS] as LuneToolPresenterRegistry | undefined;

    if (!registry || registry.version !== 1 || !(registry.presenters instanceof Map)) {
        registry = { version: 1, presenters: new Map() };
        Object.defineProperty(hosts, LUNE_TOOL_PRESENTERS, {
            value: registry,
            configurable: true,
        });
    }

    registry.presenters.set(name, presenter);

    return () => {
        if (registry.presenters.get(name) === presenter) {
            registry.presenters.delete(name);
        }
    };
}

export function lookupToolPresenter(name: string): LuneToolPresenter | undefined {
    const registry = hosts[LUNE_TOOL_PRESENTERS] as LuneToolPresenterRegistry | undefined;

    return registry?.version === 1 && registry.presenters instanceof Map
        ? registry.presenters.get(name)
        : undefined;
}

/** Looked up on every render: the theme can be switched while a surface stays on screen. */
export function luneThemeRenderer(): LuneThemeRenderer | undefined {
    const renderer = hosts[LUNE_THEME_RENDERER] as LuneThemeRenderer | undefined;

    return renderer?.version === 1 ? renderer : undefined;
}

/** Core Theme's tokens, or none while the theme is off; a malformed crate never breaks a surface. */
export function luneThemeTokens(theme: Theme): LuneThemeTokens | undefined {
    const renderer = luneThemeRenderer();

    if (!renderer?.tokens) {
        return undefined;
    }

    try {
        return renderer.tokens(theme) ?? undefined;
    } catch {
        return undefined;
    }
}

/**
 * The run state in the theme's vocabulary. A stopped turn was stopped on request, which the theme
 * calls cancelled rather than failed. A run that waits for the user is the theme's waiting state;
 * the report status otherwise stays separate, in the entry's detail.
 */
export function activityStatus(
    state: SettledState | "running",
    reportStatus?: ReportStatus,
): LuneActivityStatus {
    if (state === "idle" && reportStatus === "needs_input") {
        return "waiting";
    }

    switch (state) {
        case "running":
            return "running";
        case "idle":
            return "done";
        case "failed":
            return "failed";
        case "interrupted":
            return "cancelled";
    }
}
