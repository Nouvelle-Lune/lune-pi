import {
    AssistantMessageComponent,
    BranchSummaryMessageComponent,
    CompactionSummaryMessageComponent,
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
import type { LuneActivity, LuneRecord, LuneVoice } from "@lune_99/pi-lune-extensions-core/theme";
import { narrative, stopNotice } from "./narrative.ts";
import { runExtent } from "./thinking-content.ts";

/** Three columns: leading space, rail or moon glyph, trailing space (` ◐ `, ` │ `, ` ╰─`, `   `). */
export const SPINE_GUTTER = 3;
export const SPINE_INDENT = "   ";

/** Where a voice starts the spine, where one joins it, and where it ends. */
export const SPINE_OPENS = "╭─";
export const SPINE_JOINS = "├─";
export const SPINE_CLOSES = "╰─";
/** Where the rail starts beside an open box, which has an edge of its own to stand clear of. */
export const SPINE_STARTS = "╭";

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
 * Pi's gap above a user message, a compaction or an entry. The rail of a turn that a message joins
 * runs on through it, brightening toward the message. It closes above words that go on from the
 * skill they were sent with, and between a compaction and the record that belongs to it.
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

/** `opening` words start the turn's spine and `standalone` ones are all there is to it. */
export type SpineProseMode = "standalone" | "opening" | "rail" | "indented";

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
            currentMode === "standalone" || currentMode === "opening"
                ? this.innerPad
                    ? ` ${theme.fg("accent", OPENING_MOON)}`
                    : spineMoon(theme)
                : currentMode === "rail"
                  ? this.innerPad
                      ? ` ${theme.fg("border", "│")}`
                      : spineRail(theme)
                  : " ".repeat(gutter);
        const rest =
            currentMode === "rail" || currentMode === "opening"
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
    /** True when the notice starts a turn of its own, so its row turns into the rail below it. */
    readonly opens?: boolean;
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
    /** True for an entry of an extension, whose record tells itself as a row of the spine. */
    readonly entry?: boolean;
    /** Asked while a record draws, so a subject it reports on settles the calls that named it. */
    readonly report?: (record: LuneRecord) => void;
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
    /** The user message or notice right above, whose rail runs down to this component. */
    readonly asked?: Component;
    /** True for a notice that woke the agent again, so the turn above it goes on. */
    readonly resumes?: boolean;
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

/** What the spine runs on to below a component that would end it: more work, or a closing voice. */
type SpineWay = "work" | "voice";
/**
 * The line runs past a component to a row below it, waits for one while the agent works, or stops
 * at a `row` of the turn, which it stands beside if that draws no mark of its own.
 */
type SpinePass = "through" | "waiting" | "row";

/** What an assistant message shows, and whether its turn waits on more after it. */
function shapeOf(component: AssistantMessageComponent) {
    const { lastMessage: message, hasToolCalls } = component as unknown as {
        lastMessage?: AssistantMessage;
        hasToolCalls?: boolean;
    };
    const has = (type: string, shown: (block: AssistantMessage["content"][number]) => boolean) =>
        message?.content.some((block) => block.type === type && shown(block)) ?? false;
    const thinks = has("thinking", (block) => block.type === "thinking" && !!block.thinking.trim());
    const says = has("text", (block) => block.type === "text" && !!block.text.trim());
    const calls = !!hasToolCalls || has("toolCall", () => true);
    const draws = thinks || says || calls;
    // Pi notes nothing below a call the user stopped it in, so the turn ends without a word.
    const stopped = calls && message?.stopReason === "aborted";
    const open = message ? !stopped && !closesTurn(message) : calls;
    return { thinks, says, draws, stopped, open };
}

/** Whether a component is a compaction that a narrative transcript tells as a row of the turn. */
export const isCompaction = (component: Component) =>
    narrative() && component instanceof CompactionSummaryMessageComponent;

/**
 * Where a summary took the place of the transcript above it, so no turn goes on past it. The agent
 * works on through a compaction, and a narrative turn goes on with it.
 */
const cutsOff = (component: Component) =>
    component instanceof BranchSummaryMessageComponent ||
    (component instanceof CompactionSummaryMessageComponent && !narrative());

/** Tracks opening vs continuation spine roles across a transcript container's children. */
export class SpineTracker {
    private readonly roles = new WeakMap<Component, SpineRole>();
    private readonly leads = new WeakMap<Component, ThoughtLead | undefined>();
    private readonly joined = new WeakSet<Component>();
    private readonly messageRows = new WeakMap<Component, number>();
    private readonly skills = new WeakMap<Component, SkillInvocationMessageComponent>();
    private readonly words = new WeakMap<Component, UserMessageComponent>();
    private readonly places = new WeakMap<Component, { parent: Container; index: number }>();
    private readonly runningOn = new WeakMap<Component, SpineWay>();
    private readonly passed = new WeakMap<Component, SpinePass>();
    private readonly followed = new WeakMap<Component, string>();
    private readonly stops = new WeakSet<Component>();
    private version = 0;
    /** The voice a notice speaks with, or a round last did, in a transcript that tells voices. */
    voiceOf: (component: Component) => LuneVoice | undefined = () => undefined;
    /** Whether a notice tells itself as a row on the spine, in a transcript that has such rows. */
    tells: (component: Component) => boolean = () => false;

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
     * Whether the spine runs on below a component that would end it by itself: a message that
     * closed its turn, to whatever the agent did next, or a notice with no turn above it, to the
     * work it woke the agent for.
     */
    runsOn(component: Component): boolean {
        return this.runningOn.has(component);
    }

    /** Whether a voice right below a message says why its work stopped. */
    voicedBelow(message: Component): boolean {
        return this.runningOn.get(message) === "voice";
    }

    /** Whether a component is the last row of a turn the user stopped in the middle of a call. */
    stopsAt(component: Component): boolean {
        return this.stops.has(component);
    }

    /** How the line of a turn goes by a component, if it does. */
    pass(component: Component): SpinePass | undefined {
        return this.passed.get(component);
    }

    /** Whether a message now shows something other than when its turn was last followed. */
    stale(component: Component): boolean {
        const known = this.followed.get(component);
        return (
            known !== undefined &&
            component instanceof AssistantMessageComponent &&
            known !== JSON.stringify(shapeOf(component))
        );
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
                if (cutsOff(child)) open = false;
            }
            const notice = child instanceof CustomMessageComponent;
            if (ends(child) || (notice && this.voiceOf(child)?.place === "closes")) {
                lead = undefined;
                open = false;
            }
        });
    }

    /** What comes next in the turn of each component, if anything does before the turn ends. */
    private below(
        children: readonly Component[],
        isTool: (component: Component) => boolean,
    ): (SpineWay | undefined)[] {
        const ways: (SpineWay | undefined)[] = [];
        let way: SpineWay | undefined;
        for (let index = children.length - 1; index >= 0; index--) {
            const child = children[index]!;
            ways[index] = way;
            if (this.opensWork(child)) way = this.joins(child) ? "work" : undefined;
            else if (cutsOff(child)) way = undefined;
            else if (this.voiceOf(child)?.place === "closes") way = "voice";
            else if (isTool(child)) way = "work";
            else if (child instanceof AssistantMessageComponent && shapeOf(child).draws)
                way = "work";
        }
        return ways;
    }

    /**
     * Finds what each component is to the turn it stands in. A turn runs from the message or voice
     * that opens it to the next one: whatever the agent does in between goes on with it, in any
     * order, a compaction included, and whatever else stands there is run past. Only a branch
     * summary or a closing voice ends it earlier. Each row that goes on is linked to the one before
     * it, and the line passes everything between the two.
     */
    sync(
        parent: Container,
        isToolGroup: (component: Component) => boolean,
        inRound: (component: Component) => boolean = () => false,
        ends: (component: Component) => boolean = () => false,
    ): boolean {
        this.follow(parent, (child) => isToolGroup(child) || inRound(child), ends);
        const { children } = parent;
        const isTool = (child: Component) =>
            child instanceof ToolExecutionComponent || isToolGroup(child);
        const below = this.below(children, isTool);
        // Whether the agent showed work since the turn opened, so what comes next goes on with it.
        let inTurn = false;
        // Whether the last turn row still waits on more.
        let open = false;
        // The user message, voice or notice that came last, whose rail runs on into what follows it.
        let asked: Component | undefined;
        // The messages since the last row that ended the turn, until another row shows they did not.
        let closers: Component[] = [];
        // Whether the user stopped the last message in the middle of a call.
        let stopped = false;
        // The rows of calls stopped so, of which the last one ends its turn.
        const cuts = new Set<Component>();
        // Where the last row of the turn stands.
        let last: number | undefined;
        const goesOn = new Map<Component, SpineWay>();
        const passes = new Map<Component, SpinePass>();
        let changed = false;
        const assign = (child: Component, continued: boolean, resumes = false) => {
            const previous = this.roles.get(child);
            if (
                previous?.continued !== continued ||
                previous.asked !== asked ||
                !!previous.resumes !== resumes
            ) {
                this.roles.set(child, { continued, asked, resumes });
                changed = true;
            }
        };
        /** Makes a component the last row of the turn, on one line with the row before it. */
        const link = (index: number, way: SpineWay = "work") => {
            for (const message of closers) goesOn.set(message, way);
            closers = [];
            for (let at = last ?? index; at < index; at++) passes.set(children[at]!, "through");
            last = index;
        };
        const end = () => {
            inTurn = open = stopped = false;
            asked = last = undefined;
            closers = [];
        };
        /** Whether the turn has a last row that waits on the agent. */
        const waits = () => last !== undefined && !closers.length && (open || !inTurn);
        for (const [index, child] of children.entries()) {
            if (this.opensWork(child)) {
                // A message that joins a turn steers it instead of opening one.
                if (!this.joins(child)) end();
                link(index);
                asked = child;
                continue;
            }
            if (child instanceof AssistantMessageComponent) {
                const shape = shapeOf(child);
                this.followed.set(child, JSON.stringify(shape));
                assign(child, inTurn);
                if (shape.draws) {
                    link(index);
                    inTurn = true;
                }
                open = shape.open;
                stopped = shape.stopped;
                if (stopped) cuts.add(child);
                // With no row above it, there is no line for a message that draws none to go on.
                if (!open && last !== undefined) closers.push(child);
                // A message that says nothing draws nothing, so what follows comes right under
                // the user message.
                if (shape.thinks || shape.says) asked = undefined;
                if (ends(child)) end();
                continue;
            }
            if (isTool(child)) {
                assign(child, inTurn);
                link(index);
                passes.set(child, "row");
                inTurn = true;
                open = !stopped;
                if (stopped) {
                    cuts.add(child);
                    closers.push(child);
                }
                asked = this.voiceOf(child) ? child : undefined;
                if (ends(child)) end();
                continue;
            }
            const compacted = isCompaction(child);
            if (compacted || child instanceof CustomMessageComponent) {
                const voice = this.voiceOf(child);
                // A voice that tells why the work stopped still belongs to the turn that did.
                if (voice?.place === "closes") {
                    const inside = open || inTurn || closers.length > 0;
                    assign(child, inside);
                    if (inside) link(index, "voice");
                    end();
                    continue;
                }
                const waiting = waits();
                const way = below[index];
                const inside = waiting || (!!way && last !== undefined);
                // A card that is no row of the turn only stands beside its line.
                if (!compacted && !voice && !this.tells(child)) {
                    assign(child, inside && inTurn);
                    continue;
                }
                // One that came in after the reply, and that the agent then went on with.
                const resumes = inside && !waiting;
                // With no turn above it, the work it woke the agent for starts from it.
                const starts = !inside && way === "work";
                assign(child, inside, resumes);
                // One nobody went on with stands by itself.
                if (inside || starts) link(index);
                if (starts) goesOn.set(child, "work");
                if (resumes) open = true;
                asked = starts || (inside && (compacted || voice || !inTurn)) ? child : undefined;
                continue;
            }
            if (cutsOff(child)) end();
        }
        if (waits()) for (const child of children.slice(last! + 1)) passes.set(child, "waiting");
        for (const child of children) {
            const way = goesOn.get(child);
            const pass = passes.get(child);
            const stops = cuts.has(child) && !way;
            if (
                this.runningOn.get(child) === way &&
                this.passed.get(child) === pass &&
                this.stops.has(child) === stops
            )
                continue;
            if (way) this.runningOn.set(child, way);
            else this.runningOn.delete(child);
            if (pass) this.passed.set(child, pass);
            else this.passed.delete(child);
            if (stops) this.stops.add(child);
            else this.stops.delete(child);
            changed = true;
        }
        if (changed) this.version++;
        return changed;
    }
}
