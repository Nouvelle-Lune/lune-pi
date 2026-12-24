/**
 * How the Lune Core Theme shows this package in a narrative transcript.
 *
 * The theme lives in another package, so both sides share only two versioned global symbols and
 * declare the contract structurally. Either package can load first, and the theme can be switched
 * off at any time, so its renderer is looked up on every render. Without it, messages and tools
 * keep their own look.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";

const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");
const LUNE_TOOL_PRESENTERS = Symbol.for("@lune_99/pi-core-theme/tool-presenter/v1");

type LuneTone = "text" | "muted" | "dim" | "accent" | "success" | "warning" | "error";

/** Something that speaks for itself on the spine, beside the user's own words. */
export interface LuneVoice {
    readonly name: string;
    readonly mark: string;
    readonly markTone?: LuneTone;
    /** Grey, for a voice that only carries on with what an earlier one set. */
    readonly quiet?: boolean;
    /** `opens` heads the work below it, `closes` ends the work above it. */
    readonly place?: "opens" | "closes";
    /** What happened, in bold. */
    readonly status?: string;
    readonly tone?: LuneTone;
    /** What it says, in full. */
    readonly text?: string;
    /** What it is about, on a single row. */
    readonly about?: string;
    readonly right?: string;
    readonly sentAt?: number;
    readonly items?: readonly string[];
    readonly itemTone?: LuneTone;
    readonly change?: { readonly from: string; readonly to: string };
    /** Heads the screen once an opening voice scrolled off; its own words otherwise. */
    readonly heading?: string;
}

interface LuneThemeRenderer {
    readonly version: 1;
    /** Exists only while the transcript is narrative. */
    readonly renderVoice?: (
        voice: LuneVoice,
        options: { expanded: boolean; key?: object },
        theme: Theme,
    ) => Component | undefined;
}

export interface LuneToolPresenterContext {
    readonly args: Readonly<Record<string, unknown>>;
    readonly isError: boolean;
    readonly result?: { readonly details?: unknown };
}

export interface LuneToolHeading {
    readonly summary?: string;
    readonly detail?: string;
    readonly detailTone?: LuneTone;
    /** How the transcript tells the call as a step, such as `Set 1 wakeup`. */
    readonly told?: { readonly verb: string; readonly live: string; readonly one: string };
    /** How it tells the finished call instead, when that is more than a step. */
    readonly voice?: LuneVoice;
}

export interface LuneToolPresenter {
    readonly version: 1;
    presentHeading(context: LuneToolPresenterContext): LuneToolHeading | undefined;
}

interface LuneToolPresenterRegistry {
    readonly version: 1;
    readonly presenters: Map<string, LuneToolPresenter>;
}

const hosts = globalThis as Record<symbol, unknown>;

export function registerToolPresenter(name: string, presenter: LuneToolPresenter): () => void {
    let registry = hosts[LUNE_TOOL_PRESENTERS] as LuneToolPresenterRegistry | undefined;
    if (registry?.version !== 1 || !(registry.presenters instanceof Map)) {
        registry = { version: 1, presenters: new Map() };
        Object.defineProperty(hosts, LUNE_TOOL_PRESENTERS, { value: registry, configurable: true });
    }
    const { presenters } = registry;
    presenters.set(name, presenter);
    return () => {
        if (presenters.get(name) === presenter) presenters.delete(name);
    };
}

/** Draws voices while the theme tells them, which only its narrative transcript does. */
export function voiceRenderer(): LuneThemeRenderer["renderVoice"] {
    const renderer = hosts[LUNE_THEME_RENDERER] as LuneThemeRenderer | undefined;
    return renderer?.version === 1 ? renderer.renderVoice : undefined;
}
