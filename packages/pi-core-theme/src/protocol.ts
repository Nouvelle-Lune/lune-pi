import type { Theme, ThemeBg } from "@earendil-works/pi-coding-agent";
import type { Color, Component } from "@earendil-works/pi-tui";

export const LUNE_TOOL_PRESENTERS = Symbol.for("@lune_99/pi-core-theme/tool-presenter/v1");

export type LuneStage = "thinking" | "search" | "read" | "edit" | "run" | "agent";
export type LuneActivityStatus = "running" | "done" | "failed" | "cancelled" | "waiting";
export type LuneTone = "text" | "muted" | "dim" | "accent" | "success" | "warning" | "error";

export interface LuneToolPresenterContext {
    readonly toolName: string;
    /** Stable id of the tool execution, when the host has one. */
    readonly toolCallId?: string;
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

/** Something that outlives the call about it, such as a background shell or a subagent. */
export interface LuneToolSubject {
    /** Every call and notice about it shares this id, so a narrative transcript tells it once. */
    readonly id: string;
    /** What names it to a reader, such as a shell's label. */
    readonly label?: string;
    /** Its state as the call reports it; a call that only starts it leaves this out. */
    readonly status?: LuneActivityStatus;
    /** Dim fact beside it, such as `running`. */
    readonly detail?: string;
}

/**
 * How a narrative transcript tells an activity as one ledger row on its spine, such as
 * `Finished 2 shells (npm test, npm run build)`.
 */
export interface LuneActivityTold {
    /** The verb that leads the row, such as `Finished`. */
    readonly verb: string;
    /** The verb while the activity is under way; `verb` otherwise. */
    readonly live?: string;
    /** The noun counted after the verb, such as `shell`. */
    readonly one: string;
    /** The noun for several entries; `one` with an `s` otherwise. */
    readonly many?: string;
    /** Names each entry before its summary, such as `reviewer: check the diff`. */
    readonly named?: boolean;
}

/**
 * Something that speaks for itself on a narrative spine, beside the user's `YOU`, such as
 * ` ├─ GOAL ✧ waiting until 14:32  check the CI run`. It steers the work or says why it stopped,
 * where a ledger row tells a step of it.
 */
export interface LuneVoice {
    /** Its name in capitals, such as `GOAL`. */
    readonly name: string;
    /** The character after its name, such as `✧`. */
    readonly mark: string;
    /** Sets a mark that calls for attention apart from the name. */
    readonly markTone?: LuneTone;
    /** Keeps the voice grey, for one that only carries on with what an earlier one set. */
    readonly quiet?: boolean;
    /**
     * `opens` heads the work below it, as a message of the user's does; `closes` ends the work
     * above it. A voice without a place speaks up in between.
     */
    readonly place?: "opens" | "closes";
    /** What happened, in bold before anything it says, such as `met`. */
    readonly status?: string;
    readonly tone?: LuneTone;
    /** What it says, in full. */
    readonly text?: string;
    /** What it is about, in grey and on a single row; for a voice without `text`. */
    readonly about?: string;
    /** Dim fact flush right, such as `run 2 of 50`. */
    readonly right?: string;
    /** When it spoke, told flush right as on a message of the user's. */
    readonly sentAt?: number;
    /** Lines hung below it, such as the evidence for a goal that is met. */
    readonly items?: readonly string[];
    readonly itemTone?: LuneTone;
    /** What it replaced and with what, always shown in full. */
    readonly change?: { readonly from: string; readonly to: string };
    /** What heads the screen once an opening voice scrolled off; its own words otherwise. */
    readonly heading?: string;
}

export interface LuneToolHeadingPresentation {
    readonly stage?: LuneStage;
    readonly status?: LuneActivityStatus;
    readonly summary?: string;
    /** An empty string suppresses the default detail. */
    readonly detail?: string;
    readonly detailTone?: LuneTone;
    /** What the call is about; a narrative transcript tells these instead of the detail. */
    readonly subjects?: readonly LuneToolSubject[];
    /** How a narrative transcript tells the call as a step. */
    readonly told?: LuneActivityTold;
    /** How a narrative transcript tells the call once it is done, in place of a step. */
    readonly voice?: LuneVoice;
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

function currentPresenterRegistry(): LuneToolPresenterRegistry | undefined {
    const registry = hosts[LUNE_TOOL_PRESENTERS] as LuneToolPresenterRegistry | undefined;
    if (registry?.version === 1 && registry.presenters instanceof Map) return registry;
    return undefined;
}

export function registerToolPresenter(name: string, presenter: LuneToolPresenter): () => void {
    let registry = currentPresenterRegistry();
    if (!registry) {
        registry = { version: 1, presenters: new Map() };
        Object.defineProperty(hosts, LUNE_TOOL_PRESENTERS, { value: registry, configurable: true });
    }
    const { presenters } = registry;
    presenters.set(name, presenter);
    return () => {
        if (presenters.get(name) === presenter) presenters.delete(name);
    };
}

export function lookupToolPresenter(name: string): LuneToolPresenter | undefined {
    const presenter = currentPresenterRegistry()?.presenters.get(name);
    return presenter?.version === 1 ? presenter : undefined;
}

/**
 * Cross-extension contract for surfaces outside Pi's tool-renderer chain, such as custom messages.
 *
 * The value exists on `globalThis` only while the Lune theme renders the transcript, so absence
 * means the theme is off or Core is not installed. Consumers look it up on every render and keep
 * their own renderer for that case; Core never learns who reads it.
 */
export const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");

export interface LuneActivityEntry {
    /** The `LuneToolSubject` the entry reports on, so its calls and this entry read as one. */
    readonly id?: string;
    /** Rendered like a tool name in a call tree. */
    name: string;
    readonly stage?: LuneStage;
    /** Muted text after the name; clipped before the metadata is. */
    summary?: string;
    status: LuneActivityStatus;
    /** Dim fact after the status, such as an exit code. */
    detail?: string;
    durationMs?: number;
    error?: string;
    /** Display text without terminal control sequences; collapsed cards keep its last lines. */
    output?: string;
    /** The complete output file when `output` is only a retained tail; the full-output browser reads it. */
    fullOutputPath?: string;
}

export interface LuneActivity {
    title: string;
    readonly stage?: LuneStage;
    /** Leads the heading's attention counts, such as a total. */
    summary?: string;
    /** Without it a narrative transcript leads the row with the title. */
    readonly told?: LuneActivityTold;
    entries: readonly LuneActivityEntry[];
}

export interface LuneActivityOptions {
    /** Follows Pi's global expand toggle, which also resets anything a click opened. */
    expanded: boolean;
    /**
     * A stable object for the surface, such as the message's own data. Pi rebuilds custom-message
     * components on every invalidation, so what a click opened is remembered against this key. Without
     * it the card has no click targets and only `expanded` opens it.
     */
    key?: object;
}

export interface LuneRecord {
    readonly title: string;
    readonly stage?: LuneStage;
    readonly status: LuneActivityStatus;
    readonly summary?: string;
    readonly detail?: string;
    readonly detailTone?: LuneTone;
    readonly blocks: readonly LuneToolBlock[];
    readonly collapsedBlocks?: readonly LuneToolBlock[];
    readonly fullOutput?: { readonly title?: string; readonly text: string };
}

export interface LuneThemeTokens {
    stageColor(stage: LuneStage): Color;
    stageText(stage: LuneStage, text: string): string;
    inkColor(): Color;
    inkText(text: string): string;
    controlBorderColor(): Color;
    surface(layer: "surfaceRaised" | "surfaceActive"): Color | ThemeBg;
    paintRow(line: string, layer: "surfaceRaised" | "surfaceActive"): string;
}

export interface LuneThemeRenderer {
    readonly version: 1;
    renderActivity(activity: LuneActivity, options: LuneActivityOptions, theme: Theme): Component;
    renderRecord?(record: LuneRecord, options: LuneActivityOptions, theme: Theme): Component;
    /**
     * Exists only while the transcript is narrative, the one display that tells voices. Undefined
     * stands for a voice with nothing to tell.
     */
    readonly renderVoice?: (
        voice: LuneVoice,
        options: LuneActivityOptions,
        theme: Theme,
    ) => Component | undefined;
    tokens?(theme: Theme): LuneThemeTokens;
}

export const COMPOSER_FRAME_SYMBOL = Symbol.for("@lune_99/pi-core-theme/composer-frame/v1");

export interface ComposerBannerOptions {
    readonly glyph?: string;
    readonly label: string;
    readonly body: string;
    readonly stage?: LuneStage;
    readonly right?: string;
    readonly maxLines?: number;
}

export interface ComposerFrameHost {
    readonly version: 1;
    readonly active: boolean;
    /** Uses the editor's active border for outer frame glyphs. */
    borderColor?(text: string): string;
    renderAboveBanner?(width: number, theme: Theme, options: ComposerBannerOptions): string[];
    /** The bottom edge carries the labels registered under `COMPOSER_LABELS`. */
    readonly drawsLabels?: boolean;
}

/**
 * Short labels of other extensions at the right end of the prompt's bottom edge. The registry is
 * apart from the frame, so either side can load first. A Dock attached to the prompt takes that
 * edge, so an extension with a Dock item has no label while a Dock is there.
 */
export const COMPOSER_LABELS = Symbol.for("@lune_99/pi-core-theme/composer-labels/v1");

export interface ComposerLabel {
    /**
     * Read on every frame: one styled row of at most `width` columns, or undefined for none. It
     * shortens itself, because only its owner knows which part can go.
     */
    render(width: number, theme: Theme): string | undefined;
    /** The prompt started or stopped drawing labels, so the text may have to go elsewhere. */
    onFrameChange?(): void;
}

export interface ComposerLabelRegistry {
    readonly version: 1;
    readonly labels: Map<string, ComposerLabel>;
}

export function composerLabels(): readonly ComposerLabel[] {
    const registry = hosts[COMPOSER_LABELS] as ComposerLabelRegistry | undefined;
    if (registry?.version !== 1 || !(registry.labels instanceof Map)) return [];
    return [...registry.labels.values()];
}

/** The release leaves a renderer published by someone else in place. */
export function publishThemeRenderer(renderer: LuneThemeRenderer): () => void {
    Object.defineProperty(hosts, LUNE_THEME_RENDERER, { value: renderer, configurable: true });
    return () => {
        if (hosts[LUNE_THEME_RENDERER] === renderer) delete hosts[LUNE_THEME_RENDERER];
    };
}
