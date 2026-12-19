import {
    AssistantMessageComponent,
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
import { stopNotice } from "./narrative.ts";
import { runExtent } from "./thinking-content.ts";

/** Three columns: leading space, rail or moon glyph, trailing space (` ◐ `, ` │ `, ` ╰─`, `   `). */
export const SPINE_GUTTER = 3;
export const SPINE_INDENT = "   ";

export function spineMoon(theme: Theme): string {
    return ` ${theme.fg("accent", "◐")} `;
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
        const line = current === "end" ? spineEnd(theme) : spineRail(theme);
        return [truncateToWidth(line, width, "")];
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
        const first =
            currentMode === "standalone"
                ? this.innerPad
                    ? ` ${theme.fg("accent", "◐")}`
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
        return lines.map((line, index) =>
            truncateToWidth(`${index === 0 ? first : rest}${line}`, width, ""),
        );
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

export interface SpineRole {
    /** True when an earlier thinking block or tool call in the same turn already opened the spine. */
    readonly continued: boolean;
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
    private readonly places = new WeakMap<Component, { parent: Container; index: number }>();
    private version = 0;

    get revision(): number {
        return this.version;
    }

    role(component: Component): SpineRole {
        return this.roles.get(component) ?? { continued: false };
    }

    /** The run heading the narrative turn an assistant message sits in, if one came before it. */
    lead(component: Component): ThoughtLead | undefined {
        return this.leads.get(component);
    }

    /** Where an assistant message sat in its container when the turns were last followed. */
    place(component: Component): { parent: Container; index: number } | undefined {
        return this.places.get(component);
    }

    /**
     * Follows narrative turns through a container. A turn runs through its messages and tool
     * calls, `inRound` telling those already grouped, and ends with the message that closes it or
     * at anything else.
     */
    follow(parent: Container, inRound: (component: Component) => boolean): void {
        let lead: ThoughtLead | undefined;
        parent.children.forEach((child, index) => {
            if (child instanceof AssistantMessageComponent) {
                this.leads.set(child, lead);
                this.places.set(child, { parent, index });
                const message = (child as unknown as { lastMessage?: AssistantMessage })
                    .lastMessage;
                if (message)
                    lead = closesTurn(message) ? undefined : carryLead(child, message, lead);
            } else if (
                !(child instanceof Spacer) &&
                !(child instanceof ToolExecutionComponent) &&
                !inRound(child)
            )
                lead = undefined;
        });
    }

    sync(
        parent: Container,
        isToolGroup: (component: Component) => boolean,
        inRound: (component: Component) => boolean = () => false,
    ): boolean {
        this.follow(parent, (child) => isToolGroup(child) || inRound(child));
        let inTurn = false;
        let changed = false;
        for (const child of parent.children) {
            if (child instanceof UserMessageComponent) {
                inTurn = false;
                continue;
            }
            if (child instanceof AssistantMessageComponent) {
                const previous = this.roles.get(child);
                if (!previous || previous.continued !== inTurn) {
                    this.roles.set(child, { continued: inTurn });
                    changed = true;
                }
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
                continue;
            }
            if (child instanceof ToolExecutionComponent || isToolGroup(child)) {
                const previous = this.roles.get(child);
                if (!previous || previous.continued !== inTurn) {
                    this.roles.set(child, { continued: inTurn });
                    changed = true;
                }
                inTurn = true;
                continue;
            }
            if (child.constructor?.name?.includes("Summary")) {
                inTurn = false;
            }
        }
        if (changed) this.version++;
        return changed;
    }
}
