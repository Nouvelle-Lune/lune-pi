/**
 * How the Lune Core Theme shows this package: in a narrative transcript, on the input box and in
 * the colors of the panel.
 *
 * The theme lives in another package, so both sides share only versioned global symbols and
 * declare the contract structurally. Either package can load first, and the theme can be switched
 * off at any time, so its renderer is looked up on every render. Without it, messages and tools
 * keep their own look.
 */
import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";

const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");
const LUNE_TOOL_PRESENTERS = Symbol.for("@lune_99/pi-core-theme/tool-presenter/v1");
const COMPOSER_FRAME = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");
const COMPOSER_LABELS = Symbol.for("@lune_99/pi-core-theme/composer-labels/v1");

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
    tokens?(theme: Theme): LuneThemeTokens;
}

interface LuneThemeTokens {
    inkText(text: string): string;
    paintRow(line: string, layer: "surfaceActive"): string;
}

/** A label at the right end of the input box's bottom edge. */
export interface ComposerLabel {
    /** Read on every frame: at most `width` columns, or undefined for none. */
    render(width: number, theme: Theme): string | undefined;
    /** The input box started or stopped drawing labels. */
    onFrameChange(): void;
}

interface ComposerLabelRegistry {
    readonly version: 1;
    readonly labels: Map<string, ComposerLabel>;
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

export function registerComposerLabel(id: string, label: ComposerLabel): () => void {
    let registry = hosts[COMPOSER_LABELS] as ComposerLabelRegistry | undefined;
    if (registry?.version !== 1 || !(registry.labels instanceof Map)) {
        registry = { version: 1, labels: new Map() };
        Object.defineProperty(hosts, COMPOSER_LABELS, { value: registry, configurable: true });
    }
    const { labels } = registry;
    labels.set(id, label);
    return () => {
        if (labels.get(id) === label) labels.delete(id);
    };
}

export function composerDrawsLabels(): boolean {
    const frame = hosts[COMPOSER_FRAME] as
        | { version: 1; active: boolean; drawsLabels?: boolean }
        | undefined;
    return frame?.version === 1 && frame.active && frame.drawsLabels === true;
}

function themeRenderer(): LuneThemeRenderer | undefined {
    const renderer = hosts[LUNE_THEME_RENDERER] as LuneThemeRenderer | undefined;
    return renderer?.version === 1 ? renderer : undefined;
}

/** Draws voices while the theme tells them, which only its narrative transcript does. */
export function voiceRenderer(): LuneThemeRenderer["renderVoice"] {
    return themeRenderer()?.renderVoice;
}

/** The theme's color for the words that matter most. */
export function inkText(theme: Theme, text: string): string {
    return themeRenderer()?.tokens?.(theme).inkText(text) ?? theme.fg("text", text);
}

/** A whole row on the surface of the selected item. */
export function paintSelected(theme: Theme, row: string): string {
    const tokens = themeRenderer()?.tokens?.(theme);
    if (tokens) return tokens.paintRow(row, "surfaceActive");
    // A style reset inside the row would also end its background.
    return row
        .split(/(\x1b\[[\d;:]*m)/u)
        .map((part, index) => (index % 2 === 0 && part ? theme.bg("selectedBg", part) : part))
        .join("");
}
