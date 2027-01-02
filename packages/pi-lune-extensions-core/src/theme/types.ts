/**
 * What the Lune theme and the other extensions tell each other.
 *
 * The two sides are separate packages that are installed and updated apart, so a member can be added
 * here only as optional, and none can change its meaning.
 */
import type { Theme, ThemeBg } from "@earendil-works/pi-coding-agent";
import type { Color, Component } from "@earendil-works/pi-tui";

/** The kind of action, never its outcome. Each has its own color. */
export type LuneStage = "thinking" | "search" | "read" | "edit" | "run" | "agent";
export type LuneActivityStatus = "running" | "done" | "failed" | "cancelled" | "waiting";
export type LuneTone = "text" | "muted" | "dim" | "accent" | "success" | "warning" | "error";
/** Raised layers by elevation: open cards sit on `Raised`, hovered and selected items on `Active`. */
export type LuneSurface = "surfaceRaised" | "surfaceActive";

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

/** A part of an open card. */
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

/** A tool call as its presenter sees it. Everything in it comes from the model or a session file. */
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

/** The one row of a tool call. What is left out keeps the theme's own default. */
export interface LuneToolHeadingPresentation {
    readonly stage?: LuneStage;
    readonly status?: LuneActivityStatus;
    readonly summary?: string;
    /** Flush right. An empty string suppresses the default detail. */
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

/** Says how the theme shows the calls of one tool. A hook that returns undefined changes nothing. */
export interface LuneToolPresenter {
    readonly version: 1;
    presentHeading?(context: LuneToolPresenterContext): LuneToolHeadingPresentation | undefined;
    presentExpanded?(context: LuneToolPresenterContext): LuneToolExpandedPresentation | undefined;
}

export interface LuneActivityEntry {
    /** The `LuneToolSubject` the entry reports on, so its calls and this entry read as one. */
    readonly id?: string;
    /** Rendered like a tool name in a call tree. */
    readonly name: string;
    readonly stage?: LuneStage;
    /** Muted text after the name; clipped before the metadata is. */
    readonly summary?: string;
    readonly status: LuneActivityStatus;
    /** Dim fact after the status, such as an exit code. */
    readonly detail?: string;
    readonly durationMs?: number;
    readonly error?: string;
    /** Display text without terminal control sequences; collapsed cards keep its last lines. */
    readonly output?: string;
    /** The complete output file when `output` is only a retained tail; the full-output browser reads it. */
    readonly fullOutputPath?: string;
}

/** A call tree: a heading and one row per entry. */
export interface LuneActivity {
    readonly title: string;
    readonly stage?: LuneStage;
    /** Leads the heading's attention counts, such as a total. */
    readonly summary?: string;
    /** Without it a narrative transcript leads the row with the title. */
    readonly told?: LuneActivityTold;
    readonly entries: readonly LuneActivityEntry[];
}

/** One row with blocks behind it, for something that is not a tool call. */
export interface LuneRecord {
    readonly title: string;
    readonly stage?: LuneStage;
    readonly status: LuneActivityStatus;
    readonly summary?: string;
    readonly detail?: string;
    readonly detailTone?: LuneTone;
    /** What it reports on, such as the request an answer settles. */
    readonly subjects?: readonly LuneToolSubject[];
    readonly blocks: readonly LuneToolBlock[];
    readonly collapsedBlocks?: readonly LuneToolBlock[];
    readonly fullOutput?: { readonly title?: string; readonly text: string };
}

export interface LuneActivityOptions {
    /** Follows Pi's global expand toggle, which also resets anything a click opened. */
    readonly expanded: boolean;
    /**
     * A stable object for the surface, such as the message's own data. Pi rebuilds custom-message
     * components on every invalidation, so what a click opened is remembered against this key. Without
     * it the card has no click targets and only `expanded` opens it.
     */
    readonly key?: object;
}

/** The colors of the theme, as styled text or as Pi colors. */
export interface LuneThemeTokens {
    stageColor(stage: LuneStage): Color;
    stageText(stage: LuneStage, text: string): string;
    inkColor(): Color;
    /** The color for the words that matter most. */
    inkText(text: string): string;
    controlBorderColor(): Color;
    surface(layer: LuneSurface): Color | ThemeBg;
    /** Keeps the surface across style resets inside the line. */
    paintRow(line: string, layer: LuneSurface): string;
}

/** Published only while the theme draws the transcript. */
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

export interface ComposerBannerContent {
    readonly glyph?: string;
    readonly label: string;
    readonly body: string;
    readonly stage?: LuneStage;
    /** Flush right on the first row. */
    readonly right?: string;
    readonly maxLines?: number;
}

/** The frame the theme draws around the input box. */
export interface ComposerFrameHost {
    readonly version: 1;
    readonly active: boolean;
    /** Uses the editor's active border for outer frame glyphs. */
    borderColor?(text: string): string;
    renderAboveBanner?(width: number, theme: Theme, banner: ComposerBannerContent): string[];
    /** The bottom edge carries the registered labels. */
    readonly drawsLabels?: boolean;
    /** The top edge tells a compaction, with what was published as its `CompactionProgress`. */
    readonly drawsCompaction?: boolean;
}

/**
 * How far an extension is with its part of a compaction. Pi tells that a compaction runs, but knows
 * nothing of what an extension does in it.
 */
export interface CompactionProgress {
    readonly version: 1;
    /** Work with a known end. Without it the summary is being written, which has none. */
    readonly task?: {
        /** Such as `Reviewing 53 calls`; the input box adds the ellipsis. */
        readonly label: string;
        readonly completed: number;
        /** 0 until it is known. */
        readonly total: number;
    };
    /** A short remark beside it, such as `retry 1/3`. */
    readonly note?: string;
}

/**
 * A short label at the right end of the input box's bottom edge. A Dock attached to the box takes that
 * edge, so an extension with a Dock item has no label while a Dock is there.
 */
export interface ComposerLabel {
    /**
     * Read on every frame: one styled row of at most `width` columns, or undefined for none. It
     * shortens itself, because only its owner knows which part can go.
     */
    render(width: number, theme: Theme): string | undefined;
    /** The input box started or stopped drawing labels, so the text may have to go elsewhere. */
    onFrameChange?(): void;
}

/** A Dock that closes the frame of the input box with its own rows. */
export interface ComposerDockHost {
    readonly version: 1;
    /** Read on every frame. The input box then leaves its bottom edge to the Dock. */
    attachesToComposer(): boolean;
    /** The key hints of a focused Dock, for the rule between the input and the Dock. */
    renderFocusRule?(
        innerWidth: number,
        theme: Theme,
        ruleColor?: (text: string) => string,
    ): string | undefined;
}
