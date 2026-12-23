import {
    AssistantMessageComponent,
    CustomMessageComponent,
    ToolExecutionComponent,
    UserMessageComponent,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
    Container,
    Spacer,
    truncateToWidth,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { LuneActivity } from "../protocol.ts";
import { narrative, stopNotice } from "./narrative.ts";
import { runExtent } from "./thinking-content.ts";

/** Three columns: leading space, rail or moon glyph, trailing space (` ◐ `, ` │ `, ` ╰─`, `   `). */
export const SPINE_GUTTER = 3;
export const SPINE_INDENT = "   ";

/** Opens a turn, in the place its rail starts from. */
export const OPENING_MOON = "◐";

export function spineMoon(theme: Theme): string {
    return ` ${theme.fg("accent", OPENING_MOON)} `;
}

export function spineRail(theme: Theme): string {
    return ` ${theme.fg("border", "│")} `;
}

export function spineStart(theme: Theme): string {
    return ` ${theme.fg("border", "╭")} `;
}

export function spineEnd(theme: Theme): string {
    return ` ${theme.fg("border", "╰─")}`;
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
                : spineRail(theme);
        return [truncateToWidth(line, width, "")];
    }
}

/** Pi's gap above a user message; the rail of a turn that the message joins runs on through it. */
export class SpineGap extends Spacer {
    private readonly getTheme: () => Theme;
    private readonly joined: () => boolean;

    constructor(getTheme: () => Theme, joined: () => boolean) {
        super(1);
        this.getTheme = getTheme;
        this.joined = joined;
    }

    override render(width: number): ReturnType<Spacer["render"]> {
        if (width <= 0 || !this.joined()) return super.render(width);
        return [truncateToWidth(spineRail(this.getTheme()), width, "")];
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
    /** True right under the user message whose rail runs down to this component. */
    readonly asked: boolean;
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

/** Tracks opening vs continuation spine roles across a transcript container's children. */
export class SpineTracker {
    private readonly roles = new WeakMap<Component, SpineRole>();
    private readonly leads = new WeakMap<Component, ThoughtLead | undefined>();
    private readonly joined = new WeakSet<Component>();
    private readonly places = new WeakMap<Component, { parent: Container; index: number }>();
    private version = 0;

    get revision(): number {
        return this.version;
    }

    role(component: Component): SpineRole {
        return this.roles.get(component) ?? { continued: false, asked: false };
    }

    /**
     * Whether a user message was sent into a turn still open, so it joins that turn's spine. Only
     * a narrative turn runs on through a message; the other displays start anew below it.
     */
    joins(message: Component): boolean {
        return narrative() && this.joined.has(message);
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
     * keeps one heading.
     */
    follow(parent: Container, inRound: (component: Component) => boolean): void {
        let lead: ThoughtLead | undefined;
        // Whether the turn still works, so a user message arriving now joins it.
        let open = false;
        // Whether Pi cut the last message short, so the calls it left behind go nowhere.
        let cut = false;
        parent.children.forEach((child, index) => {
            this.places.set(child, { parent, index });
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
            } else if (child instanceof UserMessageComponent) {
                if (!open) lead = undefined;
                if (this.joined.has(child) === open) return;
                if (open) this.joined.add(child);
                else this.joined.delete(child);
                this.version++;
            } else if (!(child instanceof Spacer) && !(child instanceof CustomMessageComponent)) {
                lead = undefined;
                if (child.constructor?.name?.includes("Summary")) open = false;
            }
        });
    }

    sync(
        parent: Container,
        isToolGroup: (component: Component) => boolean,
        inRound: (component: Component) => boolean = () => false,
    ): boolean {
        this.follow(parent, (child) => isToolGroup(child) || inRound(child));
        let inTurn = false;
        // Whether the last turn row still waits on more: a notice arriving now sits inside it.
        let open = false;
        // Whether a user message came last, whose rail runs on into what follows it.
        let asked = false;
        let changed = false;
        const assign = (child: Component, continued: boolean) => {
            const previous = this.roles.get(child);
            if (previous?.continued !== continued || previous.asked !== asked) {
                this.roles.set(child, { continued, asked });
                changed = true;
            }
            asked = false;
        };
        for (const child of parent.children) {
            if (child instanceof UserMessageComponent) {
                // A message that joins a turn steers it instead of opening one.
                if (!this.joins(child)) {
                    inTurn = false;
                    open = false;
                }
                asked = true;
                continue;
            }
            if (child instanceof AssistantMessageComponent) {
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
                continue;
            }
            if (child instanceof ToolExecutionComponent || isToolGroup(child)) {
                assign(child, inTurn);
                inTurn = true;
                open = true;
                continue;
            }
            if (child instanceof CustomMessageComponent) {
                assign(child, open);
                // A notice after the turn closed starts the next stretch on its own.
                if (!open) inTurn = false;
                continue;
            }
            if (child.constructor?.name?.includes("Summary")) {
                inTurn = false;
                open = false;
                asked = false;
            }
        }
        if (changed) this.version++;
        return changed;
    }
}
