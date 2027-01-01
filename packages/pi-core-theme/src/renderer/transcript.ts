import {
    AssistantMessageComponent,
    CustomMessageComponent,
    SkillInvocationMessageComponent,
    ToolExecutionComponent,
    UserMessageComponent,
    type ExtensionContext,
    type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
    Container,
    ScrollView,
    Spacer,
    stripTerminalSequences,
    truncateToWidth,
    visibleWidth,
    type Component,
    type TUI,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { config, configRevision } from "../config/config.ts";
import type {
    LuneActivity,
    LuneRecord,
    LuneToolHeadingPresentation,
    LuneToolPresenter,
    LuneToolSubject,
    LuneVoice,
} from "@lune_99/pi-lune-extensions-core/theme";
import { framedRow, NATIVE_RENDERERS, type CardState, type LuneRenderers } from "./cards.ts";
import { CallList } from "../ui/call-list.ts";
import { Disclosure, leadRoom, openHint } from "../ui/disclosure.ts";
import { patchMethod, type HoverState } from "../ui/hover.ts";
import type { ExpansionState } from "../ui/expansion.ts";
import {
    animationFrame,
    callStatus,
    nestedArgs,
    nestedCalls,
    nestedSummary,
    ToolActivity,
    type CallStatus,
} from "./tool/activity.ts";
import { presentToolHeading, renderToolLine } from "./tool/presentation.ts";
import { presenterOf, presenterRevision } from "./tool/presenters.ts";
import { fitSummary, toolBrief, toolHref, toolSummary } from "./tool/summary.ts";
import { richDiffStats, richDiffSummary } from "./tool/diff/index.ts";
import {
    branch,
    SHOW_LESS,
    stageNode,
    statusMark,
    SHOW_MORE,
    toolStage,
    uniformStage,
    type Stage,
} from "../ui/style.ts";
import {
    baseName,
    digestLine,
    isFileEdit,
    narrative,
    SKILLS,
    toldPhrase,
    wordless,
} from "./narrative.ts";
import { MemoryCatalog } from "./memory.ts";
import { SkillCatalog } from "./skill.ts";
import { liveThoughtRow } from "./spine-row.ts";
import { activityCalls } from "./activity-card.ts";
import {
    callRow,
    isLive,
    isSignRow,
    ledgerLine,
    ledgerRows,
    liveRow,
    signPad,
    type LedgerCall,
    type LedgerRow,
} from "./ledger.ts";
import {
    BRANCH_FADE,
    carryLead,
    isCompaction,
    isEntry,
    isRow,
    NO_ROWS,
    SPINE_CLOSES,
    SPINE_GUTTER,
    SPINE_JOINS,
    SPINE_OPENS,
    SPINE_STARTS,
    SpineConnector,
    spineEnd,
    SpineGap,
    SpineTracker,
    spineRail,
    spineStart,
    withSpineSlot,
    type SpineSlot,
    type VoiceSeat,
} from "./spine.ts";
import { ThinkingAnimation, thinkingFrame } from "./thinking-animation.ts";
import { holdLine, releaseLine, wakeLine, type SpineLineHost } from "./spine-line.ts";
import { turnTrace, type TraceStage, type TurnWork } from "./turn-trace.ts";
import { pinVoice, voiceRows } from "./voice.ts";

// Expanded group children sit after the 3-col spine gutter, framedRow's `│ `, and the tree branch.
const CHILD_INDENT = SPINE_GUTTER + 4;
/** Steps through a parent's children: back to the sibling before, on to the one after. */
const BEFORE = -1;
const AFTER = 1;
/** The place of the child before a parent's newest one. */
const BEFORE_LAST = -2;

export interface TranscriptTui {
    readonly mode: TUI["mode"];
    readonly terminal: TUI["terminal"];
    requestRender(force?: boolean): void;
    children?: Component[];
    getMountedRoots?(): readonly Component[];
}
interface ToolInternals extends Component {
    toolName: string;
    toolCallId: string;
    args: Record<string, unknown>;
    expanded: boolean;
    isPartial: boolean;
    executionStarted: boolean;
    result?: Parameters<NonNullable<ToolRenderers["renderResult"]>>[0] & {
        isError?: boolean;
        durationMs?: number;
    };
    toolDefinition?: ToolRenderers;
    rendererState: Record<string, unknown>;
    children: Component[];
    contentBox: Component;
    contentTextRegion: Component;
    selfRenderContainer: Component;
    callRendererComponent?: Component;
    resultRendererComponent?: Component;
    setExpanded(expanded: boolean): void;
    updateDisplay(): void;
}
const tool = (value: Component) => value as unknown as ToolInternals;
const isTool = (value: Component) => value instanceof ToolExecutionComponent;
const owned = (value: Component) =>
    isTool(value) &&
    !!tool(value).toolDefinition &&
    NATIVE_RENDERERS in tool(value).toolDefinition!;
/** A call that runs other calls; a narrative ledger tells its calls as rows of their own. */
const composite = (item: ToolInternals) =>
    item.toolName === "codemode" ||
    item.toolName === "multi_tool_use.parallel" ||
    Array.isArray(item.args.tool_uses);
const groupable = (value: Component) =>
    owned(value) && (narrative() ? !isFileEdit(tool(value).toolName) : !composite(tool(value)));
/** A call that leaves its command running, whether it asked to or its result says so. */
const inBackground = (args: Record<string, unknown> | undefined, details: unknown) =>
    args?.mode === "background" ||
    (details as { background?: unknown } | undefined)?.background === true;
/** What both slots of a call's card share, once it has one. */
const cardOf = (item: ToolInternals) => item.rendererState.luneCard as CardState | undefined;
const revision = (item: ToolInternals) => cardOf(item)?.revision;
const cardStart = (item: ToolInternals) => cardOf(item)?.startedAt;
/** A call still under way: its arguments stream, it runs, or it waits on someone. */
const inFlight = (item: ToolInternals) => !item.result || item.isPartial;

/** The thought streaming now, as a round that tells it reads it. */
export interface LiveThought {
    readonly since: number;
    readonly title?: string;
}
/** A notice's activity, and whether its full box is open. */
interface Heard {
    readonly activity: LuneActivity;
    readonly open: boolean;
}
/** What the surface of a notice turned out to be to the turn it came in. */
interface Nature {
    readonly surface: Component;
    /** The voice it speaks with. */
    readonly voice: LuneVoice | undefined;
    /** Whether it has an activity, which a round tells among its own rows. */
    readonly tells: boolean;
    /** Whether it is a step of the turn by itself: an activity, or a record. */
    readonly steps: boolean;
    /** Whether it turned out to draw nothing at all. */
    readonly blank: boolean;
}
/** Whether two surfaces of a notice are the same to the rows around it. */
const alike = (one: Nature, other: Nature) =>
    one.tells === other.tells &&
    one.steps === other.steps &&
    one.blank === other.blank &&
    !one.voice === !other.voice &&
    one.voice?.place === other.voice?.place &&
    one.voice?.quiet === other.voice?.quiet;
/** A round's call or notice as its ledger tells it, and whether it is still under way. */
interface Told {
    readonly call: LedgerCall;
    readonly live: boolean;
    readonly notice?: Component;
}
/** What a narrative round reads off the turn it sits in. */
export interface TurnState {
    /** Whether the agent is working through a turn. */
    running(): boolean;
    thought(): LiveThought | undefined;
    /** Whether a message is done, and wakes its row should it change after all. */
    settled(message: Component): boolean;
}
const IDLE: TurnState = {
    running: () => false,
    thought: () => undefined,
    settled: () => false,
};
const NO_COMPONENTS: ReadonlySet<Component> = new Set();

export function walkTranscript(
    root: TranscriptTui | Component | undefined,
    visit: (component: Component) => void,
) {
    const seen = new Set<object>();
    const walk = (value: TranscriptTui | Component) => {
        if (seen.has(value)) return;
        seen.add(value);
        if ("render" in value) visit(value);
        for (const child of ("children" in value ? value.children : undefined) ?? []) walk(child);
        if ("getMountedRoots" in value)
            for (const child of value.getMountedRoots?.() ?? []) walk(child);
    };
    if (root) walk(root);
}
function setRenderers(component: ToolInternals, renderers: ToolRenderers | undefined) {
    if (component.toolDefinition === renderers) return;
    const previous = component.toolDefinition as LuneRenderers | undefined;
    const leaving =
        previous && NATIVE_RENDERERS in previous && !(renderers && NATIVE_RENDERERS in renderers);
    if (leaving) {
        // Pi retains inactive shell variants and lastComponent, so dropping only the wrapper leaks its caches.
        if (component.selfRenderContainer instanceof Container)
            component.selfRenderContainer.clear();
        component.callRendererComponent = undefined;
        component.resultRendererComponent = undefined;
    }
    component.toolDefinition = renderers;
    const shell = renderers
        ? renderers.renderShell === "self"
            ? component.selfRenderContainer
            : component.contentBox
        : component.contentTextRegion;
    const index = component.children.findIndex(
        (child) =>
            child === component.contentBox ||
            child === component.selfRenderContainer ||
            child === component.contentTextRegion,
    );
    if (index >= 0) component.children[index] = shell;
    component.invalidate();
    if (leaving) delete component.rendererState.luneCard;
}
export function refreshToolRenderers(
    tui: TranscriptTui | undefined,
    resolve: (name: string, native: ToolRenderers | undefined) => ToolRenderers | undefined,
    enabled: boolean,
) {
    walkTranscript(tui, (component) => {
        if (!isTool(component)) return;
        const current = tool(component);
        const wrapped = current.toolDefinition as LuneRenderers | undefined;
        const native = wrapped && NATIVE_RENDERERS in wrapped ? wrapped[NATIVE_RENDERERS] : wrapped;
        setRenderers(current, enabled ? resolve(current.toolName, native) : native);
    });
}

/** Pi has no transcript-group API; this session-owned adapter restores every method it replaces. */
export function installTranscriptGroups(
    context: ExtensionContext,
    getTui: () => TranscriptTui | undefined,
    hover: HoverState,
    expansion: ExpansionState,
    spine: SpineTracker = new SpineTracker(),
    activity: ToolActivity = new ToolActivity(),
    turn: TurnState = IDLE,
    skills: SkillCatalog = new SkillCatalog(() => []),
    memory: MemoryCatalog = new MemoryCatalog(() => []),
) {
    const groups = new Set<ToolGroup>();
    const indexed = new Map<string, ToolInternals>();
    /** By call, because Pi recreates the cards on compaction and tree navigation. */
    const closedChanges = new Set<string>();
    const membership = new WeakMap<Component, ToolGroup>();
    const prototype = Container.prototype;
    const original = {
        addChild: prototype.addChild,
        removeChild: prototype.removeChild,
        clear: prototype.clear,
    };
    const previousGroups = new WeakMap<Component, ToolGroup>();
    /** The round each message comes right before, as the calls were last grouped. */
    const leading = new WeakMap<Component, ToolGroup>();
    // A collapsed narrative round never renders its cards, so it times the call it waits on.
    const started = new WeakMap<ToolInternals, number>();
    const startedAt = (item: ToolInternals) => {
        const at = cardStart(item) ?? started.get(item) ?? Date.now();
        started.set(item, at);
        return at;
    };
    const animation = new ThinkingAnimation();
    let active = true;
    let rebuilding = false;
    /** The round that tells each notice among its own rows. */
    const tellers = new WeakMap<Component, ToolGroup>();
    /** What each call and subject goes by, so a later notice can name what a call started. */
    const names = new Map<string, string>();
    const nameOf = (id: string) => names.get(id);
    /** Subject states that notice records reported, by notice, to settle the calls that named them. */
    const reports = new Map<Component, readonly LuneToolSubject[]>();
    let reportVersion = 0;
    const noteReport = (component: Component, record: LuneRecord) => {
        const subjects = Array.isArray(record?.subjects)
            ? record.subjects.filter(
                  (subject): subject is LuneToolSubject =>
                      !!subject && typeof subject.id === "string" && subject.id.length > 0,
              )
            : [];
        const known = reports.get(component);
        if (
            known &&
            known.length === subjects.length &&
            subjects.every(
                (subject, index) =>
                    known[index] === subject ||
                    (known[index]!.id === subject.id &&
                        known[index]!.label === subject.label &&
                        known[index]!.status === subject.status &&
                        known[index]!.detail === subject.detail),
            )
        )
            return;
        if (subjects.length) reports.set(component, subjects);
        else reports.delete(component);
        reportVersion++;
    };
    const reportedSubject = (id: string) => {
        let found: LuneToolSubject | undefined;
        for (const subjects of reports.values())
            for (const subject of subjects) if (subject.id === id) found = subject;
        return found;
    };
    /** Has the turns followed again from a row that tells them something else as it is drawn. */
    const tellAnew = (row: Component) => {
        const place = spine.place(row);
        if (place) fallBehind(place.parent, place.index);
        // The rows above it are already drawn by what it told before.
        getTui()?.requestRender();
    };
    /** What each notice is to its turn, as the surface it draws now answered when first asked. */
    const natures = new WeakMap<Component, Nature>();
    /** What a notice draws below Pi's gap; Pi builds another whenever that changes. */
    const surfaceOf = (component: Component) =>
        component instanceof CustomMessageComponent && narrative()
            ? component.children.at(-1)
            : undefined;
    /** Asks a surface what it has to tell, in place of having it draw. */
    const ask = (notice: Component, surface: Component): Heard | undefined => {
        let heard: Heard | undefined;
        let record: LuneRecord | undefined;
        let voice: LuneVoice | undefined;
        const slot: SpineSlot = {
            lead: "",
            continued: true,
            seated: false,
            ask: (activity, open) => {
                if (activity.told) heard = { activity, open };
            },
            hear: (value) => {
                voice = value;
            },
            report: (value) => {
                record = value;
            },
        };
        const drawn = withSpineSlot(slot, () => surface.render(1));
        if (record) noteReport(notice, record);
        const known = natures.get(notice);
        const tells = !!heard;
        const steps = tells || !!record;
        if (known?.surface === surface && known.tells === tells && known.steps === steps)
            return heard;
        const nature = { surface, voice, tells, steps, blank: !steps && !voice && !drawn.length };
        natures.set(notice, nature);
        if (known && !alike(known, nature)) tellAnew(notice);
        return heard;
    };
    /** Checks that notices still draw what they do now. */
    const sameSurfaces = (notices: readonly Component[]) => {
        const surfaces = notices.map(surfaceOf);
        return () => notices.every((notice, index) => surfaceOf(notice) === surfaces[index]);
    };
    const natureOf = (component: Component): Nature | undefined => {
        const surface = surfaceOf(component);
        if (!surface) return undefined;
        if (natures.get(component)?.surface !== surface) ask(component, surface);
        return natures.get(component);
    };
    /** The activity a notice tells on the spine now, if the extension says how to tell it. */
    const hear = (component: Component): Heard | undefined => {
        const surface = surfaceOf(component);
        const known = natures.get(component);
        // One with no activity to tell has none until Pi builds it anew.
        if (!surface || (known?.surface === surface && !known.tells)) return undefined;
        return ask(component, surface);
    };
    /** Whether a notice has an activity to tell on the spine. */
    const tells = (component: Component) => !!natureOf(component)?.tells;
    const noticeVoice = (component: Component) => natureOf(component)?.voice;
    /** Whether a notice leaves its words to a call that already told them. */
    const silent = (component: Component) => !!natureOf(component)?.blank;
    const headingOf = (item: ToolInternals, presenter: LuneToolPresenter | undefined) =>
        presentToolHeading(context.ui.theme, presenter, {
            toolName: item.toolName,
            toolCallId: item.toolCallId,
            args: item.args,
            cwd: context.cwd,
            isPartial: !item.result || item.isPartial,
            isError: !!item.result?.isError,
            result: item.result,
        });
    /** The voice a finished call speaks with, kept by its result: every turn is followed by it. */
    const spoken = new WeakMap<object, { presenter: LuneToolPresenter; voice?: LuneVoice }>();
    const callVoice = (item: ToolInternals): LuneVoice | undefined => {
        const { result } = item;
        const presenter = presenterOf(item.toolName);
        if (!narrative() || !presenter || !result || item.isPartial || result.isError)
            return undefined;
        const known = spoken.get(result);
        if (known?.presenter === presenter) return known.voice;
        const voice = headingOf(item, presenter)?.voice;
        spoken.set(result, { presenter, voice });
        return voice;
    };
    /** The call of a round, or of a card by itself, that spoke last. */
    const lastCall = (component: Component): ToolInternals | undefined => {
        const last = component instanceof ToolGroup ? component.children.at(-1) : component;
        return last && groupable(last) ? tool(last) : undefined;
    };
    const lastVoice = (component: Component) => {
        const call = lastCall(component);
        return call && callVoice(call);
    };
    spine.voiceOf = (component) => noticeVoice(component) ?? lastVoice(component);
    spine.steps = (component) => !!natureOf(component)?.steps;
    spine.wake = wakeLine;
    /** Whether a row comes after the work above it, rather than going on with it or saying nothing. */
    const comesAfter = (component: Component) =>
        !(
            component instanceof AssistantMessageComponent ||
            component instanceof Spacer ||
            isCall(component) ||
            silent(component)
        );
    /**
     * Where the work ends that a call's voice closed: the call's round and the messages it runs
     * through. `next` is the row that came after it, once one did. Undefined when the voice closed
     * nothing, or the run went on after it.
     */
    const closedBy = (
        siblings: readonly Component[],
        at: number,
    ): { end: number; next?: number } | undefined => {
        const round = siblings[at]!;
        if (lastVoice(round)?.place !== "closes") return undefined;
        const own = round instanceof ToolGroup ? round.before(round.children.at(-1)!) : undefined;
        let end = at;
        for (let index = at + 1; index < siblings.length; index++) {
            const next = siblings[index]!;
            if (own?.has(next)) end = index;
            else if (next instanceof AssistantMessageComponent || isCall(next)) return undefined;
            else if (comesAfter(next)) return { end, next: index };
        }
        return { end };
    };
    /** The components a call's voice closed a turn at, from row `from` of a container on. */
    const turnEnds = (parent: Container, from: number) => {
        const { children } = parent;
        const ends = new Set<Component>();
        for (let index = from; index < children.length; index++) {
            const closed = closedBy(children, index);
            if (closed) ends.add(children[closed.end]!);
        }
        return (component: Component) => ends.has(component);
    };
    const forget = (component: Component) => {
        tellers.delete(component);
        if (reports.delete(component)) reportVersion++;
        if (component instanceof ToolGroup) {
            groups.delete(component);
            for (const child of component.children) forget(child);
        } else if (
            isTool(component) &&
            indexed.get(tool(component).toolCallId) === tool(component)
        ) {
            indexed.delete(tool(component).toolCallId);
            membership.delete(component);
        }
    };
    type Snapshot = {
        item: ToolInternals;
        args: unknown;
        result: ToolInternals["result"];
        expanded: boolean;
        partial: boolean;
        revision: number | undefined;
        /** The nested calls' version, which a ledger reads without rendering the card. */
        nested: number;
        presenter: LuneToolPresenter | undefined;
    };
    type Presentation = {
        presenter: LuneToolPresenter | undefined;
        heading?: LuneToolHeadingPresentation;
        stage: Stage | undefined;
        status: CallStatus;
    };
    // These groups replace adjacent tool slots, leaving assistant prose and native navigation untouched.
    class ToolGroup extends Container {
        /** The container the group sits in, which tells whether later messages ran on from it. */
        host?: Container;
        /**
         * Its calls and the messages the round runs through, in the order Pi placed them: grouping
         * moves those messages after the group, so ungrouping puts them back between the calls.
         */
        readonly order = new Set<Component>();
        private expanded = false;
        private lastHostExpansion = false;
        /** A clicked narrative round lists its calls as rows; Pi's own toggle opens their cards. */
        private listed = false;
        private readonly callList = new CallList();
        private readonly digest = new Disclosure();
        private readonly childRows: {
            item: ToolInternals;
            row: number;
            height: number;
            width: number;
        }[] = [];
        /** Where an open round drew its notices, which take their own clicks. */
        private readonly noticeRows: { notice: Component; row: number; height: number }[] = [];
        /** The notices that were open by themselves when the round was last drawn. */
        private apart: ReadonlySet<Component> = NO_COMPONENTS;
        private cached?: {
            /** Where the turns stood when the round last read its place in them. */
            stamp: number;
            width: number;
            colors: unknown;
            config: number;
            reportVersion: number;
            continued: boolean;
            hover: boolean;
            hoverVersion: number;
            expanded: boolean;
            listed: boolean;
            frame?: number;
            thought?: string;
            /** The rail row a voice right above leaves to the round, and the foot below its own. */
            above?: string;
            foot?: string;
            tools: Snapshot[];
            notices: readonly Component[];
            heard: readonly (Heard | undefined)[];
            lines: string[];
        };
        private get hovered() {
            return hover.has(this);
        }
        addTool(component: Component) {
            original.addChild.call(this, component);
            membership.set(component, this);
            indexed.set(tool(component).toolCallId, tool(component));
            this.changed();
            // A round the user stopped takes in more calls once a notice wakes the agent.
            closed.delete(this);
            if (this.expanded && !tool(component).expanded) tool(component).setExpanded(true);
        }
        private get open() {
            return this.expanded || (this.listed && narrative());
        }
        /** Draws the round anew, and the rows around it that go by whether it is open. */
        private refold() {
            this.changed();
            spine.touch(this);
        }
        setExpanded(expanded: boolean) {
            if (!expanded && this.listed) {
                this.listed = false;
                this.refold();
            }
            if (
                this.expanded === expanded &&
                this.children.every((child) => tool(child).expanded === expanded)
            )
                return;
            this.expanded = expanded;
            this.lastHostExpansion = expanded;
            this.refold();
            for (const child of this.children)
                if (tool(child).expanded !== expanded) tool(child).setExpanded(expanded);
        }
        /** What a click opens: a narrative round lists its calls; other groups open their cards. */
        reveal(open: boolean) {
            if (open && narrative()) {
                if (this.listed) return;
                this.listed = true;
                this.refold();
            } else this.setExpanded(open);
        }
        toggle() {
            expansion.set(this, !this.open, (open) => this.reveal(open));
            getTui()?.requestRender();
        }
        changed() {
            this.cached = undefined;
            wakeLine(this);
        }
        /** Whether the round draws the same rows until a call or notice of it or its turn changes. */
        get rests() {
            const { cached } = this;
            return (
                !!cached &&
                cached.frame === undefined &&
                cached.thought === undefined &&
                this.children.every((child) => callRests(tool(child), this)) &&
                (!cached.notices.length || sameSurfaces(cached.notices))
            );
        }
        /** Takes in what Pi placed after the round, up to a call or notice that joins it. */
        follow(components: Iterable<Component>) {
            for (const component of components) {
                this.order.add(component);
                if (component instanceof CustomMessageComponent) tellers.set(component, this);
            }
            this.changed();
        }
        private notices() {
            return [...this.order].filter((component) => tellers.get(component) === this);
        }
        /** What the round took in before a call: the calls and messages above it. */
        before(call: Component): ReadonlySet<Component> {
            const order = [...this.order];
            return new Set(order.slice(0, order.indexOf(call)));
        }
        /** The notices that came right after each call. */
        private noticesByCall() {
            const after = new Map<Component, Component[]>();
            let since: Component[] = [];
            for (const component of this.order)
                if (membership.get(component) === this) after.set(component, (since = []));
                else if (tellers.get(component) === this) since.push(component);
            return after;
        }
        /** Whether the round draws this notice; one opened on its own keeps its box below. */
        shows(notice: Component) {
            return narrative() && (this.open || !this.apart.has(notice));
        }
        /** Draws a notice in its place in an open round, where it takes its own clicks. */
        private placeNotice(notice: Component, width: number, lead: string, lines: string[]) {
            const box = drawNotice(notice as Container, width, lead);
            this.noticeRows.push({ notice, row: lines.length, height: box.length });
            lines.push(...box);
        }
        /** A group formed around an open card starts open, or the new call would close the card. */
        inheritExpansion(items: readonly ToolInternals[]) {
            if (this.expanded || !items.some((item) => item.expanded)) return;
            this.expanded = true;
            this.lastHostExpansion = true;
            this.refold();
            for (const item of items)
                expansion.transfer(item, this, (expanded) => this.setExpanded(expanded));
        }
        override invalidate() {
            this.changed();
            super.invalidate();
        }
        override handleMouse(event: TuiMouseEvent) {
            const target = {
                component: this,
                originX: event.screenX - event.x,
                originY: event.screenY - event.y,
                width: event.width,
                height: event.height,
            };
            if (
                config.fullscreenMouse &&
                this.expanded &&
                (event.type === "click" || event.type === "move")
            ) {
                const child = this.childRows.find(
                    (entry) => event.y >= entry.row && event.y < entry.row + entry.height,
                );
                const handled = child?.item.handleMouse?.({
                    ...event,
                    x: event.x - CHILD_INDENT,
                    y: event.y - child.row,
                    width: child.width,
                    height: child.height,
                });
                if (handled?.handled) return { ...handled, handled: true as const, target };
            }
            const notice = this.noticeRows.find(
                (entry) => event.y >= entry.row && event.y < entry.row + entry.height,
            );
            if (config.fullscreenMouse && notice) {
                const handled = notice.notice.handleMouse?.({
                    ...event,
                    y: event.y - notice.row,
                    height: notice.height,
                });
                if (handled?.handled) {
                    // Opening the notice closes what a click opened before it, which is this list.
                    if (!this.expanded) this.listed = true;
                    this.refold();
                    return { ...handled, handled: true as const, target };
                }
            }
            const hint = this.callList.contains(event) || this.digest.contains(event);
            if (config.fullscreenMouse) {
                if (event.type === "move")
                    return {
                        handled: true as const,
                        render: hint ? hover.focus(this) : hover.blur(this),
                        target,
                    };
                if (event.type === "click" && event.button === "left" && (this.open || hint)) {
                    hover.clear();
                    this.toggle();
                    return { handled: true as const, render: true, target };
                }
            }
            return event.type === "click" || event.type === "move"
                ? { handled: true as const, render: false, target }
                : undefined;
        }
        override render(width: number): string[] {
            const palette = context.ui.theme;
            const { colors } = palette;
            const known =
                this.cached && this.unchanged(this.cached.tools) ? this.cached : undefined;
            if (!known && spine.stale(this)) tellAnew(this);
            const stamp = spine.stampOf(this);
            const configVersion = configRevision();
            const hovered = this.hovered;
            const narrated = narrative();
            const listed = narrated && this.listed;
            const cached =
                known &&
                known.width === width &&
                known.colors === colors &&
                known.config === configVersion &&
                known.listed === listed &&
                known.expanded === this.expanded
                    ? known
                    : undefined;
            // What the round reads off its turn stands until the turns change.
            const settled = cached?.stamp === stamp ? cached : undefined;
            const continued = settled ? settled.continued : spine.role(this).continued;
            const above = settled ? settled.above : narrated ? this.railAbove(width) : undefined;
            const foot = settled ? settled.foot : narrated ? this.foot(width) : undefined;
            const notices = settled ? settled.notices : narrated ? this.notices() : [];
            const heard = notices.map(hear);
            const thinking =
                settled && settled.thought === undefined
                    ? undefined
                    : this.thinking(this.children.map(tool));
            const thought = thinking
                ? `${thinkingFrame()}\0${thinking.thought?.title ?? ""}`
                : undefined;
            if (
                cached &&
                cached.heard.length === heard.length &&
                cached.heard.every(
                    (told, index) =>
                        told?.activity === heard[index]?.activity &&
                        told?.open === heard[index]?.open,
                ) &&
                cached.reportVersion === reportVersion &&
                cached.continued === continued &&
                cached.hover === hovered &&
                // Collapsed rows only show this group's hover; any other target would rebuild
                // every group in the transcript on each pointer move.
                (!this.open || cached.hoverVersion === hover.version) &&
                (cached.frame === undefined || cached.frame === animationFrame()) &&
                cached.thought === thought &&
                cached.above === above &&
                cached.foot === foot
            ) {
                cached.stamp = stamp;
                return cached.lines;
            }
            const tools = this.children.map(tool);
            const hostExpansion = tools.length > 0 && tools.every((item) => item.expanded);
            if (hostExpansion !== this.lastHostExpansion) {
                this.expanded = hostExpansion;
                this.lastHostExpansion = hostExpansion;
                spine.touch(this);
            }
            const presentations = tools.map((item) => this.present(item));
            const headerStage = uniformStage(presentations.map(({ stage }) => stage)) ?? null;
            const statuses = presentations.map(({ status }) => status);
            const pending = statuses.includes("running");
            const names = new Set(tools.map((item) => item.toolName));
            const label = names.size === 1 ? tools[0]!.toolName : "tools";
            this.callList.reset();
            this.digest.reset();
            this.childRows.length = 0;
            this.noticeRows.length = 0;
            const lead = continued ? spineRail(palette) : spineStart(palette);
            const rail = spineRail(palette);
            const safeWidth = Math.max(1, width - 1);
            const boxWidth = Math.max(1, width - SPINE_GUTTER);
            const inner = Math.max(1, boxWidth - 3);
            const active = tools.findLastIndex(
                (item, index) => item.executionStarted && statuses[index] === "running",
            );
            const current =
                active >= 0 ? active : tools.findLastIndex((item) => item.executionStarted);
            // A narrative round tells its calls as ledger rows until Pi's own toggle opens them.
            const ledger = narrated && !this.expanded;
            const lines = ledger
                ? this.ledger(width, lead, tools, presentations, thinking, above)
                : [
                      ...(above === undefined ? [] : [above]),
                      narrated
                          ? truncateToWidth(
                                this.digestHeader(
                                    lead,
                                    { boxWidth, inner },
                                    tools,
                                    presentations,
                                    active,
                                ),
                                width,
                                "",
                            )
                          : this.expanded
                            ? truncateToWidth(
                                  `${lead}${framedRow(
                                      palette,
                                      this.callList.renderHeader(
                                          palette,
                                          inner,
                                          label,
                                          statuses,
                                          true,
                                          false,
                                          "",
                                          undefined,
                                          "right",
                                          headerStage,
                                      ),
                                      boxWidth,
                                  )}`,
                                  width,
                                  "",
                              )
                            : this.callList.renderHeader(
                                  palette,
                                  safeWidth,
                                  label,
                                  statuses,
                                  false,
                                  hovered,
                                  lead,
                                  undefined,
                                  "right",
                                  headerStage,
                              ),
                  ];
            // An open narrative round shows every card; the ledger already told the rest.
            const start =
                ledger || narrated
                    ? 0
                    : this.callList.previewStart(tools.length, this.expanded, pending, current);
            const shown = ledger
                ? []
                : tools.slice(
                      start,
                      narrated
                          ? tools.length
                          : start + this.callList.previewCount(tools.length, this.expanded),
                  );
            const reports = narrated && this.expanded ? this.noticesByCall() : undefined;
            for (const [index, item] of shown.entries()) {
                const fork = branch(palette, index === shown.length - 1);
                if (this.expanded) {
                    const childWidth = Math.max(1, inner - 2);
                    const rows = item.render(childWidth);
                    this.childRows.push({
                        item,
                        row: lines.length,
                        height: rows.length,
                        width: childWidth,
                    });
                    // Pi leads each tool with a spacer row; the branch belongs on its heading.
                    const anchor = Math.max(
                        0,
                        rows.findIndex((row) => stripTerminalSequences(row).trim()),
                    );
                    lines.push(
                        ...rows.map((row, rowIndex) =>
                            truncateToWidth(
                                `${rail}${framedRow(
                                    palette,
                                    rowIndex < anchor
                                        ? ""
                                        : `${rowIndex === anchor ? fork : " "} ${row}`,
                                    boxWidth,
                                )}`,
                                width,
                                "",
                            ),
                        ),
                    );
                    for (const notice of reports?.get(this.children[start + index]!) ?? [])
                        this.placeNotice(notice, width, rail, lines);
                    continue;
                }
                // A collapsed call is one row without live output: rows that grow while a tool
                // runs and go when it settles move the bottom-pinned transcript twice.
                const { heading, stage, status } = presentations[start + index]!;
                const summary = heading?.summary;
                const detail = heading?.detail;
                const diff =
                    detail === undefined && !item.isPartial && !item.result?.isError
                        ? richDiffSummary(palette, item.toolName, item.args, item.result?.details)
                        : undefined;
                lines.push(
                    truncateToWidth(
                        renderToolLine(
                            palette,
                            safeWidth,
                            {
                                name: item.toolName,
                                stage,
                                summary:
                                    summary ?? toolSummary(item.toolName, item.args, context.cwd),
                                href:
                                    summary === undefined
                                        ? toolHref(item.toolName, item.args, context.cwd)
                                        : undefined,
                                status,
                                durationMs: item.result?.durationMs,
                                detail: (detail ?? diff) || undefined,
                            },
                            `${rail}  ${fork} `,
                            detail ? "right" : "inline",
                        ),
                        safeWidth,
                        "…",
                    ),
                );
            }
            if (!ledger && !narrated)
                lines.push(
                    ...this.callList.renderOverflow(
                        palette,
                        safeWidth,
                        lines.length,
                        tools.length,
                        this.expanded,
                        hovered,
                        `${rail}  `,
                    ),
                );
            if (foot !== undefined) lines.push(foot);
            this.apart = new Set(notices.filter((_, index) => heard[index]?.open));
            this.cached = {
                stamp,
                width,
                colors,
                config: configVersion,
                reportVersion,
                continued,
                hover: hovered,
                hoverVersion: hover.version,
                expanded: this.expanded,
                listed,
                frame:
                    pending ||
                    heard.some((told) =>
                        told?.activity.entries.some(({ status }) => isLive(status)),
                    )
                        ? animationFrame()
                        : undefined,
                thought,
                above,
                foot,
                tools: tools.map((item, index) => ({
                    item,
                    args: item.args,
                    result: item.result,
                    expanded: item.expanded,
                    partial: item.isPartial,
                    revision: revision(item),
                    nested: activity.version(item.toolCallId),
                    presenter: presentations[index]?.presenter,
                })),
                notices,
                heard,
                lines,
            };
            return lines;
        }
        /** Whether the round's calls are still what they were when it was last drawn. */
        private unchanged(tools: readonly Snapshot[]) {
            return (
                tools.length === this.children.length &&
                tools.every((snapshot, index) => {
                    const item = tool(this.children[index]!);
                    return (
                        snapshot.item === item &&
                        snapshot.args === item.args &&
                        snapshot.result === item.result &&
                        snapshot.expanded === item.expanded &&
                        snapshot.partial === item.isPartial &&
                        snapshot.revision === revision(item) &&
                        snapshot.nested === activity.version(item.toolCallId) &&
                        snapshot.presenter === presenterOf(item.toolName)
                    );
                })
            );
        }
        private present(item: ToolInternals): Presentation {
            const presenter = presenterOf(item.toolName);
            const heading = headingOf(item, presenter);
            return {
                presenter,
                heading,
                stage: heading?.stage ?? toolStage(item.toolName),
                status: heading?.status ?? callStatus(inFlight(item), !!item.result?.isError),
            };
        }
        /** The round's calls and notices, for what tells the whole turn. */
        calls(): Told[] {
            const tools = this.children.map(tool);
            return this.told(
                tools,
                tools.map((item) => this.present(item)),
            );
        }
        /**
         * The framed digest row an open narrative round leads with. While a call runs, the moon
         * leads and the round names that call.
         */
        private digestHeader(
            lead: string,
            frame: { boxWidth: number; inner: number },
            tools: readonly ToolInternals[],
            presentations: readonly Presentation[],
            active: number,
        ): string {
            const palette = context.ui.theme;
            const { boxWidth, inner } = frame;
            const statuses = presentations.map(({ status }) => status);
            const live = active >= 0 ? active : statuses.lastIndexOf("running");
            const waitingOn = tools[live];
            const summary = waitingOn
                ? (presentations[live]!.heading?.summary ??
                  toolSummary(waitingOn.toolName, waitingOn.args, context.cwd))
                : undefined;
            const mark = live >= 0 ? `${statusMark("running", palette)} ` : "";
            const calls = tools.map((item, index) => ({
                name: item.toolName,
                status: statuses[index]!,
            }));
            const current = summary && fitSummary(summary, inner, config.toolLabelClip);
            const room = leadRoom(inner, SHOW_LESS) - visibleWidth(mark);
            return `${lead}${framedRow(
                palette,
                openHint(
                    palette,
                    inner,
                    `${mark}${digestLine(palette, calls, current, room)}`,
                    SHOW_LESS,
                    "right",
                ),
                boxWidth,
            )}`;
        }
        /**
         * The round as ledger rows on the spine, one per kind of call, such as
         * ` ● Read 3 files  a, b, c`. `[+] more` lists each call and notice in the order it came.
         */
        private ledger(
            width: number,
            lead: string,
            tools: readonly ToolInternals[],
            presentations: readonly Presentation[],
            thinking: { thought?: LiveThought } | undefined,
            above: string | undefined,
        ): string[] {
            const palette = context.ui.theme;
            const rail = spineRail(palette);
            const safeWidth = Math.max(1, width - 1);
            const told = this.told(tools, presentations);
            // Settled calls only add to rows, and a stretch's one live row stays while calls and
            // thoughts take turns in it, so a streaming turn never shrinks under the reader.
            const settled = told.filter(({ live }) => !live);
            const rows: ({ row: LedgerRow; notice?: Component } | { voice: LuneVoice })[] = [];
            // A voice keeps its place: the calls before it and those after are told apart.
            let stretch: LedgerCall[] = [];
            const tellStretch = () => {
                rows.push(...ledgerRows(stretch).map((row) => ({ row })));
                stretch = [];
            };
            for (const { call, notice } of settled) {
                if (call.voice) {
                    tellStretch();
                    rows.push({ voice: call.voice });
                } else if (this.listed) rows.push({ row: callRow(call), notice });
                else stretch.push(call);
            }
            tellStretch();
            const hint = this.listed
                ? SHOW_LESS
                : settled.length > rows.length || settled.some(({ notice }) => notice)
                  ? SHOW_MORE
                  : "";
            // Every row leaves the hint's column free, so outcomes line up down the stretch.
            const rowWidth = Math.max(1, hint ? leadRoom(safeWidth, hint) : safeWidth);
            const lines: string[] = above === undefined ? [] : [above];
            const drawn = new Set<Component>();
            type Step =
                | { kind: "notice"; notice: Component }
                | { kind: "row"; row: LedgerRow; width: number }
                | { kind: "voice"; voice: LuneVoice }
                | { kind: "thought" };
            const steps: Step[] = [];
            for (const told of rows) {
                if ("voice" in told) {
                    steps.push({ kind: "voice", voice: told.voice });
                    continue;
                }
                const { row, notice } = told;
                if (notice) {
                    // One notice can report on several subjects, and draws them all.
                    if (drawn.has(notice)) continue;
                    drawn.add(notice);
                    steps.push({ kind: "notice", notice });
                } else steps.push({ kind: "row", row, width: rowWidth });
            }
            const now = liveRow(told.filter(({ live }) => live).map(({ call }) => call));
            const thought = thinking?.thought;
            if (now) steps.push({ kind: "row", row: now, width: safeWidth });
            else if (thinking) steps.push({ kind: "thought" });
            const { continued, asked } = spine.role(this);
            let started = false;
            // The first row told has the hint that opens the round.
            let hinted = false;
            const place = () => ({
                opens: !continued && !asked && !started,
                listed: this.listed,
            });
            const isSign = (step: Step | undefined) => step?.kind === "row" && isSignRow(step.row);
            const pad = (row: LedgerRow, opens: boolean) =>
                lines.push(signPad(palette, row, width, opens));
            // Rail rows set a voice off from the steps around it, unless its words end the round.
            const gap = (fade?: number) =>
                lines.push(truncateToWidth(spineRail(palette, fade), width, ""));
            steps.forEach((step, index) => {
                const sign = isSign(step);
                const opens = !continued && !asked && !started;
                if (step.kind === "voice") {
                    const { voice } = step;
                    if (opens) lines.push("");
                    // A voice right before this one already left its row below it.
                    else if (steps[index - 1]?.kind !== "voice" && (started || !this.belowGap()))
                        gap(voice.quiet ? undefined : BRANCH_FADE);
                    lines.push(
                        ...voiceRows(palette, width, voice, {
                            lead: opens ? SPINE_OPENS : SPINE_JOINS,
                            rail: true,
                        }),
                    );
                    started = true;
                    if (steps[index + 1]) gap();
                    return;
                }
                if (sign && !isSign(steps[index - 1]) && step.kind === "row") pad(step.row, opens);
                if (step.kind === "notice") {
                    this.placeNotice(step.notice, width, started ? rail : lead, lines);
                    started = true;
                    hinted = true;
                    return;
                }
                if (step.kind === "thought") {
                    lines.push(
                        liveThoughtRow(
                            palette,
                            animation,
                            {
                                title: thought?.title,
                                elapsedMs: thought && Date.now() - thought.since,
                            },
                            safeWidth,
                        ),
                    );
                    started = true;
                    return;
                }
                const line = ledgerLine(palette, step.row, step.width, place());
                const first = !hinted;
                hinted = true;
                lines.push(
                    first && hint
                        ? this.listed
                            ? openHint(palette, safeWidth, line, hint, "right")
                            : this.digest.render(
                                  palette,
                                  safeWidth,
                                  lines.length,
                                  this.hovered,
                                  line,
                                  hint,
                                  "right",
                              )
                        : line,
                );
                started = true;
                if (sign && !isSign(steps[index + 1])) pad(step.row, false);
            });
            return lines.map((line) => truncateToWidth(line, width, ""));
        }
        /**
         * Whether a voice or a compaction stands right above the round, which owes it a rail row as
         * a message does.
         */
        private belowHead() {
            const { asked } = spine.role(this);
            return !!asked && (!!noticeVoice(asked) || isCompaction(asked));
        }
        /** The rail row the round owes a head right above it. */
        private railAbove(width: number) {
            return this.belowHead()
                ? truncateToWidth(spineRail(context.ui.theme, spine.gapFade(this)), width, "")
                : undefined;
        }
        /** Whether the row above the round is a gap: its own below a head, or the one prose leaves. */
        private belowGap() {
            if (this.belowHead()) return true;
            const place = siblingsOf(this);
            const above = place?.siblings[place.at - 1];
            if (!(above instanceof AssistantMessageComponent)) return false;
            const { lastMessage } = above as unknown as { lastMessage?: AssistantMessage };
            return !wordless(lastMessage);
        }
        /** The row that ends the spine below the voice that closed the round's work. */
        private foot(width: number): string | undefined {
            const place = siblingsOf(this);
            const closed = place && closedBy(place.siblings, place.at);
            if (!closed || (closed.next === undefined && turn.running())) return undefined;
            const work = workOf(this, place.siblings, place.at, closed.end + 1);
            return work && closingRow(work, width);
        }
        /** The round's calls and notices in the order they came, a composite's calls as its own. */
        private told(
            tools: readonly ToolInternals[],
            presentations: readonly Presentation[],
        ): Told[] {
            const at = new Map<unknown, number>(tools.map((item, index) => [item, index]));
            const told = [...this.order].flatMap((component): Told[] => {
                const index = at.get(component);
                if (index !== undefined) return this.toldCall(tools[index]!, presentations[index]!);
                const heard = tellers.get(component) === this ? hear(component) : undefined;
                if (!heard) return [];
                return activityCalls(context.ui.theme, heard.activity, nameOf).map((call) => ({
                    call,
                    live: false,
                    notice: component,
                }));
            });
            // A saved script keeps neither a clipped call's mode nor its result, so only the
            // notice tells that the call started a shell.
            const reported = new Set(
                told.flatMap(({ call, notice }) =>
                    notice ? (call.subjects ?? []).map(({ id }) => id) : [],
                ),
            );
            for (const { call, notice } of told)
                if (!notice && !call.subjects && call.id && reported.has(call.id)) {
                    call.background = true;
                    call.subjects = [{ id: call.id, label: nameOf(call.id) }];
                }
            return told;
        }
        private toldCall(item: ToolInternals, { heading, stage, status }: Presentation): Told[] {
            const flying = inFlight(item);
            const own = tellCall(item.toolName, item.args, heading, {
                id: item.toolCallId,
                status,
                stage,
                background: inBackground(item.args, item.result?.details),
                elapsedMs:
                    status === "running" && item.executionStarted
                        ? Date.now() - startedAt(item)
                        : undefined,
            });
            own.voice = callVoice(item);
            const nested = this.nested(item).map((call) => ({
                call,
                live: flying && isLive(call.status),
            }));
            if (!nested.length) return [{ call: own, live: flying }];
            // A script between the calls it makes is still what runs.
            return flying && !nested.some(({ live }) => live)
                ? [...nested, { call: own, live: true }]
                : nested;
        }
        /**
         * While the round is its turn's newest stretch and no call of it is under way, its last
         * row tells the turn thinking, so the row a settled call leaves waits for the next call.
         */
        private thinking(tools: readonly ToolInternals[]): { thought?: LiveThought } | undefined {
            if (!this.telling(tools)) return undefined;
            // Work a voice closed goes on only with a message below it, which tells its own.
            const place = siblingsOf(this);
            if (place && closedBy(place.siblings, place.at)) return undefined;
            const thought = turn.thought();
            if (!thought && !turn.running()) return undefined;
            return this.runsOn() ? { thought } : undefined;
        }
        /** A round tells the turn's thinking only as ledger rows, with none of its calls under way. */
        private telling(tools: readonly ToolInternals[]) {
            return narrative() && !this.expanded && !tools.some(inFlight);
        }
        /**
         * Whether everything after the round is a message it runs through, and, given one, whether
         * that message is among them.
         */
        private runsOn(message?: Component): boolean {
            const siblings = this.host?.children ?? [];
            let found = !message;
            for (let index = siblings.length - 1; index >= 0; index--) {
                const sibling = siblings[index]!;
                if (spine.stopsAt(sibling)) return false;
                if (sibling === this) return found;
                if (!passable(sibling)) return false;
                if (sibling === message) found = true;
            }
            return false;
        }
        /** Whether the round tells this message's live thought as its last row. */
        tells(message: Component) {
            return this.telling(this.children.map(tool)) && this.runsOn(message);
        }
        /** The calls a composite such as codemode ran, each told as a call of its own. */
        private nested(item: ToolInternals): LedgerCall[] {
            const partial = !item.result || item.isPartial;
            const calls = nestedCalls(
                item.args,
                item.result?.details,
                activity.children(item.toolCallId),
                partial,
                !!item.result?.isError,
            );
            return calls.map((call) => {
                const args = nestedArgs(call);
                const heading =
                    args &&
                    presentToolHeading(context.ui.theme, presenterOf(baseName(call.name)), {
                        toolName: baseName(call.name),
                        toolCallId: call.id,
                        args,
                        cwd: context.cwd,
                        isPartial: call.status === "running",
                        isError: call.status === "failed",
                        result: call.result,
                    });
                return tellCall(call.name, args, heading && { ...heading, detail: undefined }, {
                    id: call.id,
                    status: call.status,
                    fallback: nestedSummary(call, context.cwd),
                    background: inBackground(args, call.result?.details),
                    elapsedMs:
                        call.status === "running" && call.startedAt !== undefined
                            ? Date.now() - call.startedAt
                            : undefined,
                });
            });
        }
    }
    /** A call as a ledger tells it, by its owner's heading where it has one. */
    const tellCall = (
        name: string,
        args: Record<string, unknown> | undefined,
        heading: LuneToolHeadingPresentation | undefined,
        call: Pick<LedgerCall, "id" | "status" | "stage" | "background" | "elapsedMs"> & {
            fallback?: string;
        },
    ): LedgerCall => {
        const { fallback, ...rest } = call;
        const own = fallback ?? (args ? toolSummary(name, args, context.cwd) : "");
        const brief = args && toolBrief(name, args, context.cwd);
        if (call.id && (brief || own)) names.set(call.id, brief || own);
        for (const { id, label } of heading?.subjects ?? []) if (label) names.set(id, label);
        const skill = args && skills.called(name, args, context.cwd);
        // A command left running is told by its shell, whatever it runs.
        const recalled =
            skill || !args || call.background ? undefined : memory.called(name, args, context.cwd);
        const written =
            skill?.name ?? (recalled?.phrase ? recalled.summary : undefined) ?? heading?.summary;
        const subjects = heading?.subjects?.map((subject) => {
            const reported = reportedSubject(subject.id);
            const merged = reported
                ? {
                      ...subject,
                      ...reported,
                      status: reported.status ?? subject.status,
                      detail: reported.detail,
                  }
                : subject;
            return {
                ...merged,
                label: subject.label ?? reported?.label ?? nameOf(subject.id),
            };
        });
        const told: LedgerCall = {
            ...rest,
            name,
            phrase: skill
                ? SKILLS
                : (recalled?.phrase ?? (heading?.told && toldPhrase(heading.told))),
            about:
                skill?.description ??
                (recalled?.phrase && typeof args?.command === "string" ? own : undefined),
            recalls: recalled && !recalled.phrase,
            stage: call.stage ?? heading?.stage,
            summary: written ?? own,
            // A summary its owner wrote is already the name to tell the call by.
            brief: written === undefined ? brief : undefined,
            detail: heading?.detail || undefined,
            subjects,
        };
        // A waiting call whose subjects all settled, such as a question answered by a later
        // record, reads as settled instead of waiting on an answer that already came.
        if (
            subjects?.length &&
            isLive(told.status) &&
            subjects.every(({ status }) => status !== undefined && !isLive(status))
        ) {
            told.status = subjects.some(({ status }) => status === "failed") ? "failed" : "done";
        }
        return told;
    };
    const isToolGroup = (component: Component) => component instanceof ToolGroup;
    const isCall = (component: Component) => isTool(component) || isToolGroup(component);
    const inRound = (component: Component) => isToolGroup(component) || groupable(component);
    /**
     * A narrative round runs on through a message that only thinks and calls tools, so one digest
     * tells the stretch; a message whose thought heads the turn keeps its calls after it.
     */
    const crossable = (component: Component) => {
        if (!narrative() || !(component instanceof AssistantMessageComponent)) return false;
        const message = (component as unknown as { lastMessage?: AssistantMessage }).lastMessage;
        if (!wordless(message)) return false;
        return (
            !message ||
            carryLead(component, message, spine.lead(component))?.assistant !== component
        );
    };
    /** Whether a notice starts the next stretch, as the last call before it closed the work. */
    const startsAnew = (call: Component, notice: Component) =>
        lastVoice(call)?.place === "closes" && tells(notice);
    /** What a round runs on past: a message that says nothing, or a notice the round tells. */
    const passable = (component: Component) =>
        crossable(component) || tells(component) || silent(component);
    // Pi's self-rendered ToolExecutionComponent hardcodes a leading `""` spacer row instead of
    // rendering `children[0]`; bridge that blank line with the vertical rail inside a continuing turn.
    // A narrative card sits on its turn's spine like a ledger row, so it drops that row instead.
    const toolPrototype = ToolExecutionComponent.prototype;
    const originalToolRender = toolPrototype.render;
    const originalToolMouse = toolPrototype.handleMouse;
    /** A card by itself as it stands in its turn, and what that was worked out from. */
    interface Bridged {
        readonly stamp: number;
        readonly width: number;
        readonly colors: unknown;
        readonly source: readonly string[];
        /** Whether it lost Pi's spacer row, so its rows sit one higher than Pi drew them. */
        readonly lifted: boolean;
        readonly rows: readonly string[];
    }
    const bridges = new WeakMap<Component, Bridged>();
    /** Joins a card to the turn it continues, in place of the spacer row Pi leads it with. */
    const bridge = (
        card: Component,
        source: readonly string[],
        width: number,
    ): Pick<Bridged, "rows" | "lifted"> => {
        const { continued, asked } = spine.role(card);
        const spaced = source.length > 1 && source[0] === "";
        if (!active || !continued || !spaced || !owned(card) || membership.has(card))
            return { rows: source, lifted: false };
        const belowHead = !!asked && (!!spine.voiceOf(asked) || isCompaction(asked));
        if (narrative() && !belowHead) return { rows: source.slice(1), lifted: true };
        const rail = spineRail(context.ui.theme, spine.gapFade(card));
        return { rows: [truncateToWidth(rail, width, ""), ...source.slice(1)], lifted: false };
    };
    const bridgedToolRender = function (
        this: ToolExecutionComponent,
        width: number,
    ): readonly string[] {
        const source = originalToolRender.call(this, width);
        const stamp = spine.stampOf(this);
        const { colors } = context.ui.theme;
        const known = bridges.get(this);
        if (
            known?.source === source &&
            known.stamp === stamp &&
            known.width === width &&
            known.colors === colors
        )
            return known.rows;
        const bridged = { stamp, width, colors, source, ...bridge(this, source, width) };
        bridges.set(this, bridged);
        return bridged.rows;
    };
    // Pi reads a row as one below where a lifted card drew it.
    const liftedToolMouse = function (this: ToolExecutionComponent, event: TuiMouseEvent) {
        return originalToolMouse.call(
            this,
            bridges.get(this)?.lifted ? { ...event, y: event.y + 1 } : event,
        );
    };
    toolPrototype.render = bridgedToolRender;
    toolPrototype.handleMouse = liftedToolMouse;
    /** The siblings around a component, as the turns were last followed. */
    const siblingsOf = (component: Component) => {
        const place = spine.place(component);
        if (!place) return undefined;
        const siblings = place.parent.children;
        const at = siblings[place.index] === component ? place.index : siblings.indexOf(component);
        return at < 0 ? undefined : { siblings, at };
    };
    const changePath = ({ args }: ToolInternals): unknown => args.path ?? args.file_path;
    /** The file a change writes, as its heading names it, once its path has streamed. */
    const changeTarget = (item: ToolInternals) =>
        typeof changePath(item) === "string"
            ? toolSummary(item.toolName, item.args, context.cwd)
            : "";
    /** A narrative change's own card, told on the spine rather than in a round. */
    const changeCard = (component: Component | undefined) =>
        !!component &&
        narrative() &&
        owned(component) &&
        !membership.has(component) &&
        isFileEdit(tool(component).toolName);
    /**
     * The change on either side of this one that tells the same call under one heading with it,
     * past only messages a round runs through.
     */
    const runNeighbor = (component: Component, step: typeof BEFORE | typeof AFTER) => {
        const place = siblingsOf(component);
        if (!place) return undefined;
        let at = place.at + step;
        while (at >= 0 && at < place.siblings.length && crossable(place.siblings[at]!)) at += step;
        const neighbor = place.siblings[at];
        return neighbor &&
            changeCard(neighbor) &&
            tool(neighbor).toolName === tool(component).toolName
            ? neighbor
            : undefined;
    };
    /** Changes told one after another under the heading of the first, and the files they name. */
    interface ChangeRun {
        readonly cards: readonly Component[];
        /** What the count was made from: paths still stream while nothing around the cards changes. */
        paths?: readonly unknown[];
        files: number;
    }
    const changeRuns = new WeakMap<Component, { stamp: number; run: ChangeRun }>();
    /** The run a change belongs to, which its card asks for whenever it draws. */
    const changeRun = (card: Component): ChangeRun => {
        const known = changeRuns.get(card);
        if (known?.stamp === spine.stampOf(card)) return known.run;
        const cards = [card];
        for (let at = runNeighbor(card, BEFORE); at; at = runNeighbor(at, BEFORE))
            cards.unshift(at);
        for (let at = runNeighbor(card, AFTER); at; at = runNeighbor(at, AFTER)) cards.push(at);
        const run: ChangeRun = { cards, files: 0 };
        for (const member of cards) changeRuns.set(member, { stamp: spine.stampOf(member), run });
        return run;
    };
    // A notice a narrative transcript tells on its spine sits inside its turn, so the row Pi leaves
    // above every custom message would break the rail. Pi renders that row from `children[0]`.
    const noticePrototype = CustomMessageComponent.prototype as unknown as Container;
    const ownNoticeRender = Object.hasOwn(noticePrototype, "render")
        ? noticePrototype.render
        : undefined;
    const baseNoticeRender = ownNoticeRender ?? Object.getPrototypeOf(noticePrototype).render;
    const seats = new WeakSet<Component>();
    /** Notes whether a notice or an entry takes its place on the spine, for the rows around it. */
    const seat = (component: Component, seated: boolean) => {
        if (seats.has(component) === seated) return;
        if (seated) seats.add(component);
        else seats.delete(component);
        spine.touch(component);
    };
    /** Whether a notice stands on the rail of the turn it came in. */
    const seatedInside = (notice: Component) =>
        noticeVoice(notice)?.place === "opens" ? spine.joins(notice) : spine.role(notice).continued;
    /** Whether a notice woke the agent again, below the reply its turn had ended with. */
    const resumes = (notice: Component) => !!spine.role(notice).resumes;
    /** The row that ends the spine with what the work above it came to. */
    const closingRow = (work: TurnWork, width: number) => {
        const palette = context.ui.theme;
        const room = Math.max(0, width - 1 - SPINE_GUTTER);
        return truncateToWidth(`${spineEnd(palette)}${turnTrace(palette, work, room)}`, width, "");
    };
    /** Where the voice of a notice stands; one that closes no work ends the spine by itself. */
    const voiceSeat = (
        notice: Component,
        { place }: LuneVoice,
        continued: boolean,
        width: number,
    ): VoiceSeat => {
        const lead = continued ? SPINE_JOINS : SPINE_OPENS;
        const drew = (rows: number) => spine.drew(notice, rows);
        if (place !== "closes" || !continued)
            return { lead, rail: continued || place === "opens" || spine.runsOn(notice), drew };
        const at = siblingsOf(notice);
        const work = at && workOf(notice, at.siblings, at.at, at.at);
        return work
            ? { lead, rail: true, foot: closingRow(work, width) }
            : { lead: SPINE_CLOSES, rail: false };
    };
    /** Pi's gap above a notice, a blank row until the notice seats itself inside a turn. */
    const noticeGap = (notice: Container) => {
        const gap = new SpineConnector(
            spine,
            notice,
            () => context.ui.theme,
            () =>
                active && seatedInside(notice) && (noticeVoice(notice) || resumes(notice))
                    ? "rail"
                    : "blank",
        );
        gap.collapse = () =>
            active &&
            narrative() &&
            seats.has(notice) &&
            seatedInside(notice) &&
            !noticeVoice(notice) &&
            !resumes(notice);
        gap.fade = () => {
            const voice = noticeVoice(notice);
            return voice && !voice.quiet ? BRANCH_FADE : undefined;
        };
        return gap;
    };
    /** The slot a notice draws itself in; a round that draws it gives it the `lead` of its row. */
    const slotOf = (notice: Component, width: number, lead: string | undefined): SpineSlot => {
        const theme = context.ui.theme;
        const voice = noticeVoice(notice);
        const continued = seatedInside(notice);
        const opens = !continued && spine.runsOn(notice);
        if (opens) spine.drew(notice, 1);
        const own = () => {
            if (continued) return spineRail(theme);
            return opens ? spineRail(theme, 1, SPINE_STARTS) : " ";
        };
        return {
            lead: lead ?? own(),
            continued: continued || opens,
            opens,
            seated: false,
            nameOf,
            voice: voice && voiceSeat(notice, voice, continued, width),
        };
    };
    /** The slot each notice drew itself in last, which stands until the turns change. */
    const slots = new WeakMap<
        Component,
        { stamp: number; width: number; colors: unknown; lead: string | undefined; slot: SpineSlot }
    >();
    /** Draws a notice in its slot; one that seats itself inside a turn drops Pi's gap above it. */
    const drawNotice = (notice: Container, width: number, lead?: string): readonly string[] => {
        if (silent(notice)) return NO_ROWS;
        if (notice.children[0] instanceof Spacer) notice.children[0] = noticeGap(notice);
        const stamp = spine.stampOf(notice);
        const { colors } = context.ui.theme;
        let known = slots.get(notice);
        if (
            known?.stamp !== stamp ||
            known.width !== width ||
            known.colors !== colors ||
            known.lead !== lead
        ) {
            known = { stamp, width, colors, lead, slot: slotOf(notice, width, lead) };
            slots.set(notice, known);
        }
        const { slot } = known;
        const draw = () => {
            slot.seated = false;
            return withSpineSlot(slot, () => baseNoticeRender.call(notice, width));
        };
        const rows = draw();
        if (slot.seated === seats.has(notice)) return rows;
        seat(notice, slot.seated);
        return draw();
    };
    /** Whether a round tells a notice among its own rows, so it draws none itself. */
    const toldAbove = (notice: Component) => {
        const teller = tellers.get(notice);
        return !!teller && groups.has(teller) && teller.shows(notice);
    };
    const seatedNoticeRender = function (this: Container, width: number): readonly string[] {
        if (!active || !narrative()) return baseNoticeRender.call(this, width);
        return toldAbove(this) ? NO_ROWS : drawNotice(this, width);
    };
    noticePrototype.render = seatedNoticeRender;
    /** What stands right above a component, past Pi's blank rows. */
    const above = (component: Component) => {
        const place = siblingsOf(component);
        let at = (place?.at ?? 0) - 1;
        while (place?.siblings[at] instanceof Spacer) at--;
        return place?.siblings[at];
    };
    /** A compaction and the record beside it are one event, so no gap parts them. */
    const joinsAbove = (component: Component) => {
        const next = above(component);
        return !!next && (isCompaction(component) ? seats.has(next) : isCompaction(next));
    };
    const joinedGap = (component: Component) =>
        new SpineGap(
            spine,
            component,
            () => context.ui.theme,
            () => (active && joinsAbove(component) ? "closed" : "blank"),
        );
    /** Draws an entry of an extension, whose record takes its place on the spine as a row. */
    const seatEntry = (
        entry: Container,
        width: number,
        draw: Container["render"],
    ): readonly string[] => {
        const [gap] = entry.children;
        if (gap instanceof Spacer && !(gap instanceof SpineGap))
            entry.children[0] = joinedGap(entry);
        const slot: SpineSlot = { lead: "", continued: false, seated: false };
        const lines = withSpineSlot(slot, () => draw.call(entry, width));
        seat(entry, slot.seated);
        return lines;
    };
    let restoreEntries: (() => void) | undefined;
    /** The first entry in the transcript leads to the prototype they all share. */
    const seatEntries = (component: Component) => {
        if (!isEntry(component)) return;
        restoreEntries ??= patchMethod<Container["render"]>(
            Object.getPrototypeOf(component) as object,
            "render",
            (original) =>
                function (this: Container, width) {
                    return active && narrative()
                        ? seatEntry(this, width, original)
                        : original.call(this, width);
                },
        );
    };
    /** Whether a component draws its place on the spine, or leaves the gutter blank for the line. */
    const seated = (component: Component) =>
        component instanceof AssistantMessageComponent ||
        component instanceof Spacer ||
        component instanceof SpineConnector ||
        component instanceof UserMessageComponent ||
        component instanceof SkillInvocationMessageComponent ||
        isCompaction(component) ||
        isToolGroup(component) ||
        owned(component) ||
        seats.has(component) ||
        !!noticeVoice(component) ||
        silent(component);
    let presenters = presenterRevision();
    /** Whether the frame that Pi is drawing has looked for other presenters. */
    let looked = false;
    /** Whether the host tells when a frame ends; until then every row looks for itself. */
    let framed = false;
    const followPresenters = () => {
        if (looked) return;
        looked = framed;
        const revision = presenterRevision();
        if (revision === presenters) return;
        presenters = revision;
        // A presenter also decides what a call says, and so where the rows of its turn stand.
        spine.touch();
    };
    /** Whether a call shows what it came to, in a row that its card wakes should that change. */
    const callRests = (item: ToolInternals, row: Component) => {
        const card = cardOf(item);
        if (!card || card.moves || inFlight(item)) return false;
        card.row = row;
        return true;
    };
    const line: SpineLineHost = {
        theme: () => context.ui.theme,
        stamp: (component) => spine.stampOf(component),
        shown: () => {
            followPresenters();
            return spine.settled + hover.version + expansion.version + reportVersion;
        },
        rests: (component) => {
            if (component instanceof AssistantMessageComponent) return turn.settled(component);
            if (component instanceof ToolGroup) return component.rests;
            if (owned(component)) return callRests(tool(component), component);
            if (toldAbove(component)) return sameSurfaces([component]);
            return component instanceof Spacer;
        },
        passes: (component) => {
            if (!active || !narrative()) return false;
            const pass = spine.pass(component);
            if (pass === "waiting") return turn.running();
            return pass === "through" || (pass === "row" && !seated(component));
        },
        seated,
        starts: (component) => {
            // An entry is no step of a turn, so the line only ever runs past one.
            if (component instanceof Spacer || isEntry(component) || spine.joins(component))
                return false;
            const { continued, asked } = spine.role(component);
            return !continued && !asked;
        },
        // What an extension draws in its own way is a step of the turn all the same.
        node: (component) =>
            component instanceof CustomMessageComponent || isEntry(component)
                ? stageNode(context.ui.theme, "done")
                : undefined,
        foot: (component, width) => {
            if (!active || !narrative() || !spine.stopsAt(component)) return undefined;
            const place = siblingsOf(component);
            const work = place && workOf(component, place.siblings, place.at, place.at + 1);
            return work && closingRow(work, width);
        },
    };
    /** The containers whose rows make a transcript; Pi builds most of the screen from others. */
    const transcripts = new WeakSet<Container>();
    /** Whether a container holds a transcript, given the components that may be rows of one. */
    const holdsRows = (parent: Container, components: readonly Component[]) => {
        if (transcripts.has(parent)) return true;
        if (
            parent instanceof ToolGroup ||
            parent instanceof ToolExecutionComponent ||
            parent instanceof ScrollView ||
            !components.some(isRow)
        )
            return false;
        transcripts.add(parent);
        return true;
    };
    /** Readies a row for the line of its turn, which runs beside it and through the gap above it. */
    const lineUp = (parent: Container, index: number) => {
        const child = parent.children[index]!;
        seatEntries(child);
        holdLine(child, line);
        const gap = parent.children[index - 1];
        if (!(gap instanceof Spacer) || gap instanceof SpineGap) return;
        if (isCompaction(child)) parent.children[index - 1] = joinedGap(child);
        else if (
            child instanceof UserMessageComponent ||
            child instanceof SkillInvocationMessageComponent
        )
            parent.children[index - 1] = new SpineGap(
                spine,
                child,
                () => context.ui.theme,
                () => {
                    if (!active) return "blank";
                    if (spine.skillOf(child)) return "closed";
                    return spine.joins(child) ? "rail" : "blank";
                },
            );
    };
    /** How many children each container had when its turns were last followed, and by which settings. */
    const synced = new WeakMap<Container, { rows: number; config: number }>();
    /** The containers with rows that came, went or changed since then, and the first such row. */
    const behind = new Map<Container, number>();
    /** Where to follow the turns of a container from, given that nothing changed above row `at`. */
    const openingAt = (parent: Container, at: number) =>
        synced.get(parent)?.config === configRevision()
            ? spine.opening(parent, Math.min(at, behind.get(parent) ?? at))
            : 0;
    const catchUp = () => {
        const parents = [...behind.keys()].map((parent) => ({
            parent,
            from: openingAt(parent, Infinity),
        }));
        behind.clear();
        for (const { parent, from } of parents) {
            const rows = parent.children.length;
            // Lined up before the turns are followed, so the line runs through the new gaps.
            for (let index = from; index < rows; index++) lineUp(parent, index);
            const ends = narrative() ? turnEnds(parent, from) : undefined;
            spine.sync(parent, isToolGroup, groupable, ends, from);
            mindRunning(parent);
            synced.set(parent, { rows, config: configRevision() });
        }
    };
    /** Has a container's turns followed again from the row that changed, before anything reads them. */
    const fallBehind = (parent: Container, at: number) => {
        behind.set(parent, Math.min(at, behind.get(parent) ?? at));
        spine.catchUp = catchUp;
    };
    /** Where the last call above row `at` stands, unless a turn started since, which it has no say in. */
    const callAbove = (children: readonly Component[], at: number): number | undefined => {
        for (let index = at - 1; index >= 0; index--) {
            const child = children[index]!;
            if (isCall(child)) return index;
            if (spine.startsTurn(child)) return undefined;
        }
        return undefined;
    };
    /**
     * A call under way can still say that it closed the turn above the rows that came since, so
     * what they made of the turn is not gone by when the next one comes.
     */
    const mindRunning = (parent: Container) => {
        const { children } = parent;
        const at = callAbove(children, children.length);
        if (at === undefined) return;
        const call = lastCall(children[at]!);
        if (call && inFlight(call) && children.slice(at + 1).some(comesAfter))
            spine.retrace(parent);
    };
    /** Follows a narrative turn on to a container's newest row, which its next call is grouped by. */
    const followOn = (parent: Container) => {
        const { children } = parent;
        const newest = children.length - 1;
        let ended = false;
        if (comesAfter(children[newest]!)) {
            const at = callAbove(children, newest);
            ended = at !== undefined && closedBy(children, at)?.next === newest;
        }
        if (!spine.followOn(parent, inRound, ended)) {
            const from = openingAt(parent, newest);
            spine.follow(parent, inRound, turnEnds(parent, from), from);
        }
        mindRunning(parent);
    };
    /** Puts calls, and the messages the round runs through between them, in one round. */
    const gather = (parent: Container, calls: readonly Component[], span: Iterable<Component>) => {
        const group = previousGroups.get(calls[0]!) ?? new ToolGroup();
        previousGroups.set(calls[0]!, group);
        original.clear.call(group);
        group.inheritExpansion(calls.map(tool));
        for (const call of calls) group.addTool(call);
        group.order.clear();
        group.follow(span);
        group.host = parent;
        groups.add(group);
        return group;
    };
    const groupChildren = (parent: Container) => {
        if (!holdsRows(parent, parent.children)) return;
        // Stretches are read off the calls before they are grouped, as they will be once grouped.
        if (narrative()) spine.follow(parent, inRound, turnEnds(parent, 0));
        const children: Component[] = [];
        let run: Component[] = [];
        // Messages a round runs through follow its group, which tells their calls.
        let crossed: Component[] = [];
        let span: Component[] = [];
        const flush = () => {
            // A narrative transcript tells every round as rows, even a single call.
            if (run.length < 2 && !narrative()) children.push(...run);
            else if (run.length) {
                const group = gather(parent, run, span);
                const before = children.at(-1);
                if (before) leading.set(before, group);
                children.push(group);
            }
            children.push(...crossed);
            run = [];
            crossed = [];
            span = [];
        };
        for (const child of parent.children) {
            if (groupable(child)) {
                indexed.set(tool(child).toolCallId, tool(child));
                run.push(child);
                span.push(child);
            } else if (run.length && passable(child) && !startsAnew(run.at(-1)!, child)) {
                crossed.push(child);
                span.push(child);
            } else {
                flush();
                children.push(child);
            }
        }
        flush();
        parent.children = children;
        joinable.delete(parent);
        spine.retrace(parent);
        fallBehind(parent, 0);
    };
    const ungroup = () => {
        walkTranscript(getTui(), (component) => {
            if (!(component instanceof Container) || component instanceof ToolGroup) return;
            const siblings = new Set(component.children);
            // Each call goes back after the message it followed, so an entry Pi spliced in
            // among those messages without addChild keeps its place before the next one.
            const following = new Map<Component, Component[]>();
            for (const child of component.children) {
                if (!(child instanceof ToolGroup)) continue;
                const calls = new Set(child.children);
                let anchor: Component = child;
                for (const item of child.order) {
                    if (calls.has(item))
                        following.set(anchor, [...(following.get(anchor) ?? []), item]);
                    else if (siblings.has(item)) anchor = item;
                }
                for (const item of child.children) membership.delete(item);
                for (const item of child.order) tellers.delete(item);
            }
            component.children = component.children.flatMap((child) => [
                ...(child instanceof ToolGroup ? [] : [child]),
                ...(following.get(child) ?? []),
            ]);
        });
        groups.clear();
        indexed.clear();
    };
    // A call opens as whatever shows it now: its own card, or the group it joined.
    const opener = (component: ToolInternals) => {
        const group = membership.get(component);
        return {
            target: group ?? component,
            apply(expanded: boolean) {
                if (group) group.reveal(expanded);
                else if (component.expanded !== expanded) component.setExpanded(expanded);
            },
        };
    };
    /**
     * Pi recreates every transcript component on compaction, tree navigation and some setting
     * changes, so a card or group opened with a click is found again by its calls.
     */
    const reopen = (component: ToolInternals) => {
        const owner = expansion.owner;
        const calls =
            owner instanceof ToolGroup && !groups.has(owner)
                ? owner.children.map((child) => tool(child).toolCallId)
                : owner instanceof ToolExecutionComponent &&
                    indexed.get(tool(owner).toolCallId) !== tool(owner)
                  ? [tool(owner).toolCallId]
                  : [];
        if (!calls.includes(component.toolCallId)) return;
        const { target, apply } = opener(component);
        expansion.transfer(owner!, target, apply);
        apply(true);
    };
    /**
     * The round a container's calls join, and where the last row stands that it took in. A round
     * can run through thousands of messages, so the way back to it is not walked for every call.
     */
    const joinable = new WeakMap<Container, { group: ToolGroup; last: Component; at: number }>();
    /** Has a round take in the newest rows of a container, down to its last one. */
    const joinRound = (parent: Container, group: ToolGroup, rows: readonly Component[]) => {
        group.follow(rows);
        const at = parent.children.length - 1;
        joinable.set(parent, { group, last: parent.children[at]!, at });
    };
    /** The round a parent's newest child joins, and what sits between them. */
    const roundBefore = (parent: Container) => {
        const siblings = parent.children;
        const known = joinable.get(parent);
        const taken = known && siblings[known.at] === known.last ? known.at : undefined;
        let back = siblings.length + BEFORE_LAST;
        while (back >= 0 && back !== taken && passable(siblings[back]!)) back--;
        // A message under way can have thought or said something since the round ran through it.
        const group =
            known && back === taken && passable(known.last) ? known.group : siblings[back];
        if (!(group instanceof ToolGroup)) return undefined;
        const between = siblings.slice(back + 1, -1);
        if ([...between, siblings.at(-1)!].some((next) => startsAnew(group, next)))
            return undefined;
        return { group, between };
    };
    /**
     * A closed turn does nothing more, so its work is read once from the message that closed it,
     * until its calls are grouped anew.
     */
    let closed = new WeakMap<object, { work: TurnWork | undefined }>();
    /** What a turn did up to `end`, read once for what closed it. */
    const workOf = (
        closer: object,
        siblings: readonly Component[],
        at: number,
        end: number,
    ): TurnWork | undefined => {
        const known = closed.get(closer);
        if (known) return known.work;
        const work = turnWork(siblings, at, end);
        closed.set(closer, { work });
        return work;
    };
    const turnWork = (
        siblings: readonly Component[],
        at: number,
        end: number,
    ): TurnWork | undefined => {
        let first = at;
        while (first > 0 && !spine.opens(siblings[first]!)) first--;
        const steps: { stage?: TraceStage; failed: boolean; ids: readonly string[] }[] = [];
        const files = new Set<string>();
        const lines = { added: 0, removed: 0 };
        let counted = true;
        let began: number | undefined;
        let ended: number | undefined;
        // What the turn worked until each reply it went on after; the wait in between is no work.
        const stretches: (number | undefined)[] = [];
        const stretch = () => {
            if (began === undefined) return;
            stretches.push(ended === undefined ? undefined : ended - began);
            began = undefined;
        };
        // A shell or agent that failed later marks the call that set it to work.
        const report = ({ status, subjects = [] }: LedgerCall) => {
            if (status !== "failed") return;
            const step = steps.find((entry) => subjects.some(({ id }) => entry.ids.includes(id)));
            if (step) step.failed = true;
        };
        for (const sibling of siblings.slice(first, end)) {
            if (sibling instanceof CustomMessageComponent) {
                const heard = hear(sibling);
                if (heard) activityCalls(context.ui.theme, heard.activity, nameOf).forEach(report);
            } else if (sibling instanceof AssistantMessageComponent) {
                const { lastMessage } = sibling as unknown as { lastMessage?: AssistantMessage };
                if (!lastMessage) continue;
                const { timestamp, durationMs } = lastMessage;
                began ??= timestamp;
                ended = durationMs === undefined ? undefined : timestamp + durationMs;
                if (spine.runsOn(sibling)) stretch();
            } else if (sibling instanceof ToolGroup)
                for (const { call, notice } of sibling.calls()) {
                    if (notice) {
                        report(call);
                        continue;
                    }
                    const work = call.stage ?? (call.background ? "run" : toolStage(call.name));
                    steps.push({
                        stage: call.phrase?.sign ?? work,
                        failed: call.status === "failed",
                        // A shell goes by the id of the call that started it.
                        ids: [
                            ...(call.id ? [call.id] : []),
                            ...(call.subjects ?? []).map(({ id }) => id),
                        ],
                    });
                    if (isFileEdit(baseName(call.name)) && call.status === "done") {
                        files.add(call.summary);
                        // A script's saved calls keep no diff to count.
                        counted = false;
                    }
                }
            else if (isTool(sibling)) {
                const item = tool(sibling);
                const failed = !!item.result?.isError;
                steps.push({ stage: toolStage(item.toolName), failed, ids: [] });
                if (failed || !isFileEdit(item.toolName)) continue;
                files.add(changeTarget(item));
                const stats = richDiffStats(item.toolName, item.args, item.result?.details);
                lines.added += stats?.added ?? 0;
                lines.removed += stats?.removed ?? 0;
                counted &&= !!stats;
            }
        }
        if (!steps.length) return undefined;
        stretch();
        return {
            steps,
            files: files.size,
            lines: files.size && counted ? lines : undefined,
            elapsedMs: stretches.length
                ? stretches.reduce((sum, ms) =>
                      sum === undefined || ms === undefined ? undefined : sum + ms,
                  )
                : undefined,
        };
    };
    /** Puts a call Pi just placed in the round it belongs to, or in one of its own. */
    const place = (parent: Container, call: Component) => {
        // Another load of the theme can have put it in a round of its own already.
        if (parent.children.at(-1) !== call) return;
        const round = roundBefore(parent);
        if (round) {
            parent.children.pop();
            round.group.addTool(call);
            joinRound(parent, round.group, [...round.between, call]);
            return;
        }
        const previous = parent.children.at(BEFORE_LAST);
        const calls = previous && groupable(previous) ? [previous, call] : [call];
        // Only a narrative transcript tells a single call as a round.
        if (calls.length < 2 && !narrative()) return;
        const group = gather(parent, calls, calls);
        parent.children.splice(-calls.length, calls.length, group);
        const before = parent.children.at(BEFORE_LAST);
        if (before) leading.set(before, group);
        joinRound(parent, group, []);
    };
    const installed = {
        addChild(this: Container, component: Component) {
            original.addChild.call(this, component);
            if (!active || rebuilding || !holdsRows(this, [component])) return;
            const rows = this.children.length;
            if (owned(component)) {
                indexed.set(tool(component).toolCallId, tool(component));
                if (groupable(component)) place(this, component);
            } else if (tells(component) || silent(component)) {
                const round = roundBefore(this);
                const rows = round && [...round.between, component];
                // A call under way can still say that it closed the work above the notice.
                if (round && inFlight(lastCall(round.group)!)) round.group.follow(rows!);
                else if (round) joinRound(this, round.group, rows!);
            }
            // A call that joined a round above is no row of its own. The turn goes on from the gap Pi
            // placed last, which lining up the row below it puts another in place of.
            if (narrative() && this.children.length === rows) followOn(this);
            lineUp(this, this.children.length - 1);
            fallBehind(this, this.children.length - 1);
            if (owned(component)) reopen(tool(component));
        },
        removeChild(this: Container, component: Component) {
            const group = membership.get(component);
            const at = this.children.indexOf(group ?? component);
            if (group && at >= 0) {
                original.removeChild.call(group, component);
                forget(component);
                if (!group.children.length) {
                    groups.delete(group);
                    original.removeChild.call(this, group);
                }
            } else {
                forget(component);
                original.removeChild.call(this, component);
            }
            if (transcripts.has(this)) fallBehind(this, Math.max(0, at));
        },
        clear(this: Container) {
            for (const child of this.children) forget(child);
            original.clear.call(this);
        },
    };
    prototype.addChild = installed.addChild;
    prototype.removeChild = installed.removeChild;
    prototype.clear = installed.clear;
    return {
        /**
         * Follows the turns again once a message shows something new. Pi also puts entries of
         * extensions before a message under way, without a word to the container.
         */
        followMessage(component: Component) {
            const place = active ? spine.place(component) : undefined;
            if (!place || rebuilding) return;
            const { parent, index } = place;
            spine.retrace(parent);
            if (spine.stale(component) || synced.get(parent)?.rows !== parent.children.length)
                fallBehind(parent, index);
        },
        /** Whether a narrative round above tells this message's live thought as its last row. */
        tellsThought(component: Component) {
            if (!crossable(component)) return false;
            // Only the last round can run on through the message, down to the newest row.
            const siblings = spine.place(component)?.parent.children ?? [];
            const round = siblings.findLast(isToolGroup);
            return round instanceof ToolGroup && round.tells(component);
        },
        /** What the turn this message closes did, for the row that ends its spine. */
        turnWork(component: Component): TurnWork | undefined {
            const message = (component as unknown as { lastMessage?: AssistantMessage })
                .lastMessage;
            if (!message) return undefined;
            const place = siblingsOf(component);
            return place && workOf(message, place.siblings, place.at, place.at + 1);
        },
        /** The short form of a notice's voice for the top of the screen. */
        renderPinned(component: Component, width: number): readonly string[] | undefined {
            const voice = noticeVoice(component);
            return voice && pinVoice(context.ui.theme, width, voice);
        },
        /** Whether a narrative round, or a change card on the spine, comes right after this message. */
        leadsRound(component: Component) {
            const group = leading.get(component);
            if (group && groups.has(group)) return true;
            const place = siblingsOf(component);
            return !!place && changeCard(place.siblings[place.at + 1]);
        },
        /**
         * Whether a narrative change goes on with the one before it, the same call past only
         * messages a round runs through, so it hangs under that card's heading.
         */
        continuesEdit(id: string) {
            const component = indexed.get(id);
            if (!component || !changeCard(component)) return false;
            return changeRun(component).cards[0] !== component;
        },
        /** How many files the run of changes this one belongs to names, once their paths stream. */
        changeFiles(id: string) {
            const component = indexed.get(id);
            if (!component || !changeCard(component)) return 0;
            const run = changeRun(component);
            const { cards, paths } = run;
            if (!paths || cards.some((card, index) => changePath(tool(card)) !== paths[index])) {
                run.paths = cards.map((card) => changePath(tool(card)));
                const targets = cards.map((card) => changeTarget(tool(card)));
                const files = new Set(targets.filter(Boolean)).size;
                if (paths && files !== run.files) {
                    // The cards above it are already drawn with the count before.
                    cards.forEach(wakeLine);
                    getTui()?.requestRender();
                }
                run.files = files;
            }
            return run.files;
        },
        isGrouped(id: string) {
            const component = indexed.get(id);
            return !!component && membership.has(component);
        },
        isTurnStart(id: string) {
            const component = indexed.get(id);
            return !!component && !spine.role(component).continued;
        },
        invalidateTool(id: string) {
            const component = indexed.get(id);
            if (!component) return;
            membership.get(component)?.changed();
            wakeLine(component);
        },
        /** Has the next frame look again for what no extension announces. */
        endFrame() {
            framed = true;
            looked = false;
        },
        closedByHand(id: string) {
            return closedChanges.has(id);
        },
        toggleTool(id: string, expanded: boolean) {
            const component = indexed.get(id);
            if (!component) return;
            if (expanded) closedChanges.delete(id);
            else if (config.autoExpandDiffs && changeCard(component)) closedChanges.add(id);
            const { target, apply } = opener(component);
            expansion.set(target, expanded, apply);
        },
        refresh() {
            rebuilding = true;
            closed = new WeakMap();
            try {
                ungroup();
                walkTranscript(getTui(), (component) => {
                    if (owned(component)) indexed.set(tool(component).toolCallId, tool(component));
                    if (component instanceof Container) groupChildren(component);
                });
            } finally {
                rebuilding = false;
            }
        },
        dispose() {
            active = false;
            behind.clear();
            spine.catchUp = undefined;
            // The gaps that stay in place go back to Pi's blank rows.
            spine.touch();
            spine.voiceOf = () => undefined;
            spine.steps = () => false;
            spine.wake = () => undefined;
            ungroup();
            // Once every row a round had taken in is back in its place.
            walkTranscript(getTui(), releaseLine);
            if (toolPrototype.render === bridgedToolRender)
                toolPrototype.render = originalToolRender;
            if (toolPrototype.handleMouse === liftedToolMouse)
                toolPrototype.handleMouse = originalToolMouse;
            restoreEntries?.();
            if (noticePrototype.render === seatedNoticeRender) {
                if (ownNoticeRender) noticePrototype.render = ownNoticeRender;
                else delete (noticePrototype as { render?: unknown }).render;
            }
            if (prototype.addChild === installed.addChild) prototype.addChild = original.addChild;
            if (prototype.removeChild === installed.removeChild)
                prototype.removeChild = original.removeChild;
            if (prototype.clear === installed.clear) prototype.clear = original.clear;
        },
    };
}
