import {
    AssistantMessageComponent,
    CustomMessageComponent,
    SkillInvocationMessageComponent,
    ToolExecutionComponent,
    UserMessageComponent,
    type ParsedSkillBlock,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
    Container,
    mixColors,
    Spacer,
    truncateToWidth,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { LuneActivity, LuneVoice } from "@lune_99/pi-lune-extensions-core/theme";
import { narrative, stopNotice } from "./narrative.ts";
import { runExtent } from "./thinking-content.ts";

/** Three columns: leading space, rail or moon glyph, trailing space (` ◐ `, ` │ `, ` ╰─`, `   `). */
export const SPINE_GUTTER = 3;
export const SPINE_INDENT = "   ";

/** Where a voice starts the spine, where one joins it, and where it ends. */
export const SPINE_OPENS = "╭─";
export const SPINE_JOINS = "├─";
export const SPINE_CLOSES = "╰─";

/** Opens a turn, in the place its rail starts from. */
export const OPENING_MOON = "◐";

export function spineMoon(theme: Theme): string {
    return ` ${theme.fg("accent", OPENING_MOON)} `;
}

/**
 * How far the rail beside a user message has faded by row `index`: from the accent, 0, to the rail
 * of the work below it, 1. The gap under the message is its row `rows`, one step short of that.
 */
export const railFade = (index: number, rows: number) => index / (rows + 1);

/** One row beside a branch, halfway between the accent lead and the grey rail below it. */
export const BRANCH_FADE = railFade(1, 1);

export function railText(theme: Theme, text: string, fade = 1): string {
    if (fade >= 1) return theme.fg("border", text);
    if (fade <= 0) return theme.fg("accent", text);
    const { accent, border } = theme.colors;
    return theme.style(text, { fg: mixColors(accent, border, fade, "srgb") });
}

export function spineRail(theme: Theme, fade = 1, rail = "│"): string {
    return ` ${railText(theme, rail, fade)} `;
}

export function spineStart(theme: Theme): string {
    return ` ${theme.fg("border", "╭")} `;
}

export function spineEnd(theme: Theme): string {
    return ` ${theme.fg("border", SPINE_CLOSES)}`;
}

export type SpineConnectorKind = "blank" | "rail" | "end";

/** A 1-row separator inside an assistant turn that keeps the vertical rail unbroken or closes it. */
export class SpineConnector implements Component {
    private readonly getTheme: () => Theme;
    private readonly kind: () => SpineConnectorKind;
    /** Set when the part after the connector may render nothing, so no row is left behind. */
    collapse?: () => boolean;
    /** What the spine's end trails, once the turn it closes has something to tell. */
    foot?: (width: number) => string;
    /** How far the rail has faded right under a user message; at rest everywhere else. */
    fade?: () => number | undefined;

    constructor(getTheme: () => Theme, kind: () => SpineConnectorKind) {
        this.getTheme = getTheme;
        this.kind = kind;
    }

    invalidate(): void {}

    render(width: number): string[] {
        if (width <= 0 || this.collapse?.()) return [];
        const current = this.kind();
        if (current === "blank") return [""];
        const theme = this.getTheme();
        const line =
            current === "end"
                ? `${spineEnd(theme)}${this.foot?.(Math.max(0, width - 1 - SPINE_GUTTER)) ?? ""}`
                : spineRail(theme, this.fade?.());
        return [truncateToWidth(line, width, "")];
    }
}

/** Pi's blank row, the rail of a turn running on through it, or no row at all. */
export type SpineGapKind = "blank" | "rail" | "closed";

/**
 * Pi's gap above a user message. The rail of a turn that the message joins runs on through it,
 * brightening toward the message, and it closes above words that go on from the skill they were
 * sent with.
 */
export class SpineGap extends Spacer {
    private readonly getTheme: () => Theme;
    private readonly kind: () => SpineGapKind;

    constructor(getTheme: () => Theme, kind: () => SpineGapKind) {
        super(1);
        this.getTheme = getTheme;
        this.kind = kind;
    }

    override render(width: number): ReturnType<Spacer["render"]> {
        const kind = this.kind();
        if (kind === "closed") return [];
        if (width <= 0 || kind === "blank") return super.render(width);
        return [truncateToWidth(spineRail(this.getTheme(), BRANCH_FADE), width, "")];
    }
}

export type SpineProseMode = "standalone" | "rail" | "indented";

/**
 * Wraps an assistant prose component to align with the Lunar Spine gutter while preserving
 * horizontal mouse coordinates for link hover and click interactions.
 */
export class SpineProse implements Component {
    readonly inner: Component;
    private readonly getTheme: () => Theme;
    private readonly mode: () => SpineProseMode;
    private readonly innerPad: number;
    private cached?: {
        source: readonly string[];
        width: number;
        mode: SpineProseMode;
        colors: Theme["colors"];
        rows: string[];
    };

    constructor(
        inner: Component,
        getTheme: () => Theme,
        mode: () => SpineProseMode,
        outputPad: number,
    ) {
        this.inner = inner;
        this.getTheme = getTheme;
        this.mode = mode;
        // Pi's Markdown adds `outputPad` leading spaces; absorb up to one so prose starts at col 3.
        this.innerPad = Math.min(1, Math.max(0, outputPad));
    }

    private prefixWidth(): number {
        return SPINE_GUTTER - this.innerPad;
    }

    invalidate(): void {
        this.cached = undefined;
        this.inner.invalidate();
    }

    render(width: number): string[] {
        if (width <= 0) return [];
        const gutter = this.prefixWidth();
        const bodyWidth = Math.max(1, width - gutter);
        const lines = this.inner.render(bodyWidth);
        if (!lines.length) return [];
        const theme = this.getTheme();
        const currentMode = this.mode();
        // Pi reuses unchanged Markdown arrays. Keep the guttered rows stable for its parent too.
        const cached = this.cached;
        if (
            cached?.source === lines &&
            cached.width === width &&
            cached.mode === currentMode &&
            cached.colors === theme.colors
        )
            return cached.rows;
        const first =
            currentMode === "standalone"
                ? this.innerPad
                    ? ` ${theme.fg("accent", OPENING_MOON)}`
                    : spineMoon(theme)
                : currentMode === "rail"
                  ? this.innerPad
                      ? ` ${theme.fg("border", "│")}`
                      : spineRail(theme)
                  : " ".repeat(gutter);
        const rest =
            currentMode === "rail"
                ? this.innerPad
                    ? ` ${theme.fg("border", "│")}`
                    : spineRail(theme)
                : " ".repeat(gutter);
        const rows = lines.map((line, index) =>
            truncateToWidth(`${index === 0 ? first : rest}${line}`, width, ""),
        );
        this.cached = { source: lines, width, mode: currentMode, colors: theme.colors, rows };
        return rows;
    }

    handleMouse(event: TuiMouseEvent) {
        const inner = this.inner as Component & {
            handleMouse?: (
                event: TuiMouseEvent,
            ) => ReturnType<NonNullable<Component["handleMouse"]>>;
        };
        if (typeof inner.handleMouse !== "function") return undefined;
        const gutter = this.prefixWidth();
        return inner.handleMouse({
            ...event,
            x: event.x - gutter,
            width: Math.max(1, event.width - gutter),
        });
    }
}

/** Where a voice stands on the spine. */
export interface VoiceSeat {
    /** The rail that turns toward it: `╭─`, `├─` or `╰─`. */
    readonly lead: string;
    /** Whether the rail runs on beside the rows below its first. */
    readonly rail: boolean;
    /** The row that ends the spine right below it. */
    readonly foot?: string;
    /** Tells how many rows its rail fades beside. */
    readonly drew?: (rows: number) => void;
}

/**
 * Where a notice that arrives between transcript rows sits on the spine. The transcript opens a
 * slot around the notice's render; a surface that tells itself as one spine row takes it.
 */
export interface SpineSlot {
    /** What the row starts with: the rail inside a turn, a blank gutter outside one. */
    readonly lead: string;
    /** True when the notice arrives while a turn is still open. */
    readonly continued: boolean;
    /** Set by the surface that took the slot, so the notice drops Pi's gap above it. */
    seated: boolean;
    /** What the transcript calls the subject an entry reports on, once a call has named it. */
    readonly nameOf?: (id: string) => string | undefined;
    /**
     * A round asks the notice for its activity, to tell it among its own rows, instead of having
     * it draw; `open` is true while the notice shows its full box.
     */
    readonly ask?: (activity: LuneActivity, open: boolean) => void;
    /** Asked the same way, a voice answers here, as it is never one of a round's rows. */
    readonly hear?: (voice: LuneVoice) => void;
    /** Where the notice stands if it is a voice. */
    readonly voice?: VoiceSeat;
}

let currentSlot: SpineSlot | undefined;

/** Renders inside a spine slot, which surfaces read through `spineSlot()`. */
export function withSpineSlot<T>(slot: SpineSlot, render: () => T): T {
    const previous = currentSlot;
    currentSlot = slot;
    try {
        return render();
    } finally {
        currentSlot = previous;
    }
}

/** The slot of the notice rendering now, if any. */
export function spineSlot(): SpineSlot | undefined {
    return currentSlot;
}

export interface SpineRole {
    /** True when an earlier thinking block or tool call in the same turn already opened the spine. */
    readonly continued: boolean;
    /** The user message right above, whose rail runs down to this component. */
    readonly asked?: Component;
}

/** The thinking run heading a narrative turn: the turn's first thought, which tells the rest. */
export interface ThoughtLead {
    readonly assistant: Component;
    readonly start: number;
}

/** Carries a turn's lead through an assistant message up to block `until`, taking its first thought. */
export function carryLead(
    assistant: Component,
    message: AssistantMessage,
    lead: ThoughtLead | undefined,
    until = message.content.length,
): ThoughtLead | undefined {
    if (lead) return lead;
    for (let index = 0; index < Math.min(until, message.content.length); index++) {
        if (message.content[index]!.type !== "thinking") continue;
        const run = runExtent(message, index);
        if (run.thought) return { assistant, start: index };
        index = run.end;
    }
    return undefined;
}

/** Whether a message closes its turn: it calls no tool, or Pi notes why it stopped. */
function closesTurn(message: AssistantMessage): boolean {
    return stopNotice(message) || !message.content.some((block) => block.type === "toolCall");
}

/** The skill a `/skill:name` message called; Pi keeps the field private. */
export function calledSkill(message: SkillInvocationMessageComponent): ParsedSkillBlock {
    return (message as unknown as { skillBlock: ParsedSkillBlock }).skillBlock;
}

/** Whether a component is the user speaking. Only a narrative transcript tells `/skill:name` so. */
function asks(component: Component): boolean {
    return (
        component instanceof UserMessageComponent ||
        (narrative() && component instanceof SkillInvocationMessageComponent)
    );
}

/** Tracks opening vs continuation spine roles across a transcript container's children. */
export class SpineTracker {
    private readonly roles = new WeakMap<Component, SpineRole>();
    private readonly leads = new WeakMap<Component, ThoughtLead | undefined>();
    private readonly joined = new WeakSet<Component>();
    private readonly messageRows = new WeakMap<Component, number>();
    private readonly skills = new WeakMap<Component, SkillInvocationMessageComponent>();
    private readonly words = new WeakMap<Component, UserMessageComponent>();
    private readonly places = new WeakMap<Component, { parent: Container; index: number }>();
    private readonly runningOn = new WeakSet<Component>();
    private version = 0;
    /** The voice a notice speaks with, or a round last did, in a transcript that tells voices. */
    voiceOf: (component: Component) => LuneVoice | undefined = () => undefined;

    get revision(): number {
        return this.version;
    }

    role(component: Component): SpineRole {
        return this.roles.get(component) ?? { continued: false };
    }

    /** Tells the rows a user message takes, so the gap below it goes on fading its rail. */
    drew(message: Component, rows: number): void {
        this.messageRows.set(message, rows);
    }

    /** The fade of the gap between a user message and the component right under it. */
    gapFade(component: Component): number | undefined {
        const { asked } = this.role(component);
        const rows = asked && this.messageRows.get(asked);
        return rows && railFade(rows, rows);
    }

    /**
     * Whether a user message was sent into a turn still open, so it joins that turn's spine. Only
     * a narrative turn runs on through a message; the other displays start anew below it.
     */
    joins(message: Component): boolean {
        return narrative() && this.joined.has(message);
    }

    /** The `/skill:name` call a user message holds the words of, which is told right above it. */
    skillOf(message: Component): SkillInvocationMessageComponent | undefined {
        return narrative() ? this.skills.get(message) : undefined;
    }

    /** The words sent with a `/skill:name` call. */
    wordsOf(skill: Component): UserMessageComponent | undefined {
        return this.words.get(skill);
    }

    /** Whether a component is where a message of the user's starts, or a voice that opens work. */
    heads(component: Component): boolean {
        return this.opensWork(component) && !this.skillOf(component);
    }

    /**
     * Whether a message that closed its turn has a voice right below it that says why the work
     * stopped, so the spine runs on to that voice.
     */
    runsOn(message: Component): boolean {
        return this.runningOn.has(message);
    }

    /** Whether the work below a component is what it asked for. */
    private opensWork(component: Component): boolean {
        return asks(component) || this.voiceOf(component)?.place === "opens";
    }

    /** Whether a turn's spine starts at a component, rather than one that sits on no spine. */
    opens(component: Component): boolean {
        return this.roles.get(component)?.continued === false;
    }

    /** The run heading the narrative turn an assistant message sits in, if one came before it. */
    lead(component: Component): ThoughtLead | undefined {
        return this.leads.get(component);
    }

    /** Where a component sat in its container when the turns were last followed. */
    place(component: Component): { parent: Container; index: number } | undefined {
        return this.places.get(component);
    }

    /**
     * Follows narrative turns through a container. A turn runs through its messages and tool
     * calls, `inRound` telling those already grouped, and ends with the message that closes it or
     * at anything else. A notice or a user message arriving mid-turn stays inside it, so the turn
     * keeps one heading. `ends` tells the component a call's voice closed the turn at.
     */
    follow(
        parent: Container,
        inRound: (component: Component) => boolean,
        ends: (component: Component) => boolean = () => false,
    ): void {
        let lead: ThoughtLead | undefined;
        // Whether the turn still works, so a user message arriving now joins it.
        let open = false;
        // Whether Pi cut the last message short, so the calls it left behind go nowhere.
        let cut = false;
        // The skill just called, when Pi puts the words sent with it next.
        let called: SkillInvocationMessageComponent | undefined;
        parent.children.forEach((child, index) => {
            this.places.set(child, { parent, index });
            if (child instanceof UserMessageComponent) {
                if (called) {
                    this.skills.set(child, called);
                    this.words.set(called, child);
                } else this.skills.delete(child);
            }
            if (child instanceof SkillInvocationMessageComponent)
                called = calledSkill(child).userMessage ? child : undefined;
            else if (!(child instanceof Spacer)) called = undefined;
            if (child instanceof AssistantMessageComponent) {
                this.leads.set(child, lead);
                const message = (child as unknown as { lastMessage?: AssistantMessage })
                    .lastMessage;
                if (!message) return;
                lead = closesTurn(message) ? undefined : carryLead(child, message, lead);
                cut = message.stopReason === "aborted" || message.stopReason === "error";
                open = !cut && !closesTurn(message);
            } else if (child instanceof ToolExecutionComponent || inRound(child)) {
                open = !cut;
            } else if (this.opensWork(child)) {
                if (!open) lead = undefined;
                if (this.joined.has(child) === open) return;
                if (open) this.joined.add(child);
                else this.joined.delete(child);
                this.version++;
            } else if (!(child instanceof Spacer) && !(child instanceof CustomMessageComponent)) {
                lead = undefined;
                if (child.constructor?.name?.includes("Summary")) open = false;
            }
            const notice = child instanceof CustomMessageComponent;
            if (ends(child) || (notice && this.voiceOf(child)?.place === "closes")) {
                lead = undefined;
                open = false;
            }
        });
    }

    sync(
        parent: Container,
        isToolGroup: (component: Component) => boolean,
        inRound: (component: Component) => boolean = () => false,
        ends: (component: Component) => boolean = () => false,
    ): boolean {
        this.follow(parent, (child) => isToolGroup(child) || inRound(child), ends);
        let inTurn = false;
        // Whether the last turn row still waits on more: a notice arriving now sits inside it.
        let open = false;
        // The user message or voice that came last, whose rail runs on into what follows it.
        let asked: Component | undefined;
        // The message right above that closed its turn, which a voice may still go on from.
        let closing: Component | undefined;
        const goesOn = new Set<Component>();
        let changed = false;
        const assign = (child: Component, continued: boolean) => {
            const previous = this.roles.get(child);
            if (previous?.continued !== continued || previous.asked !== asked) {
                this.roles.set(child, { continued, asked });
                changed = true;
            }
            asked = undefined;
        };
        for (const child of parent.children) {
            if (this.opensWork(child)) {
                // A message that joins a turn steers it instead of opening one.
                if (!this.joins(child)) {
                    inTurn = false;
                    open = false;
                }
                asked = child;
                closing = undefined;
                continue;
            }
            if (child instanceof AssistantMessageComponent) {
                const above = asked;
                assign(child, inTurn);
                const internal = child as unknown as {
                    lastMessage?: AssistantMessage;
                    hasToolCalls?: boolean;
                };
                const message = internal.lastMessage;
                const hasThinking =
                    message?.content.some(
                        (block) => block.type === "thinking" && !!block.thinking.trim(),
                    ) ?? false;
                const hasTools =
                    !!internal.hasToolCalls ||
                    (message?.content.some((block) => block.type === "toolCall") ?? false);
                const hasText =
                    message?.content.some(
                        (block) => block.type === "text" && !!block.text.trim(),
                    ) ?? false;
                if (hasThinking || hasTools) inTurn = true;
                else if (hasText && !hasTools) inTurn = false;
                open = message ? !closesTurn(message) : hasTools;
                closing = open ? undefined : child;
                // A message that only calls tools draws nothing, so its first call comes right
                // under the user message.
                if (hasTools && !hasThinking && !hasText) asked = above;
                if (ends(child)) inTurn = open = false;
                continue;
            }
            if (child instanceof ToolExecutionComponent || isToolGroup(child)) {
                assign(child, inTurn);
                inTurn = open = !ends(child);
                closing = undefined;
                if (open && this.voiceOf(child)) asked = child;
                continue;
            }
            if (child instanceof CustomMessageComponent) {
                const voice = this.voiceOf(child);
                const closes = voice?.place === "closes";
                // A voice that tells why the work stopped still belongs to the turn that did.
                if (closes && !open && closing) goesOn.add(closing);
                assign(child, open || (closes && !!closing));
                // A notice after the turn closed starts the next stretch on its own.
                if (!open || closes) inTurn = open = false;
                if (voice && open) asked = child;
                closing = undefined;
                continue;
            }
            if (child.constructor?.name?.includes("Summary")) {
                inTurn = false;
                open = false;
                asked = undefined;
                closing = undefined;
            }
        }
        for (const child of parent.children) {
            if (this.runningOn.has(child) === goesOn.has(child)) continue;
            if (goesOn.has(child)) this.runningOn.add(child);
            else this.runningOn.delete(child);
            changed = true;
        }
        if (changed) this.version++;
        return changed;
    }
}
