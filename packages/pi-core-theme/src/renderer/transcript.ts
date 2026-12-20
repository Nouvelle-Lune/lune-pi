import {
    AssistantMessageComponent,
    CustomMessageComponent,
    ToolExecutionComponent,
    type ExtensionContext,
    type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
    Container,
    ScrollView,
    Spacer,
    truncateToWidth,
    visibleWidth,
    type Component,
    type TUI,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { config, configRevision } from "../config/config.ts";
import { lookupToolPresenter, type LuneToolPresenter } from "../protocol.ts";
import { framedRow, NATIVE_RENDERERS, type LuneRenderers } from "./cards.ts";
import { CallList } from "../ui/call-list.ts";
import { Disclosure, leadRoom, openHint } from "../ui/disclosure.ts";
import type { HoverState } from "../ui/hover.ts";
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
import { labelClip, presentToolHeading, renderToolLine } from "./tool/presentation.ts";
import { fitSummary, toolHref, toolSummary } from "./tool/summary.ts";
import { richDiffSummary } from "./tool/diff/index.ts";
import {
    branch,
    SHOW_LESS,
    statusMark,
    SHOW_MORE,
    toolStage,
    uniformStage,
    type Stage,
} from "../ui/style.ts";
import { digestLine, isFileEdit, liveThought, narrative, wordless } from "./narrative.ts";
import {
    FOLD_LIMIT,
    foldLine,
    foldRows,
    isLive,
    ledgerLine,
    ledgerRows,
    liveRow,
    type LedgerCall,
} from "./ledger.ts";
import { stripTerminalSequencesPreservingLayout } from "../utils/ansi-text.ts";
import {
    carryLead,
    SPINE_GUTTER,
    SpineConnector,
    SpineTracker,
    spineRail,
    spineStart,
    withSpineSlot,
    type SpineSlot,
} from "./spine.ts";
import { ThinkingAnimation, thinkingFrame } from "./thinking-animation.ts";

// Expanded group children sit after the 3-col spine gutter, framedRow's `│ `, and the tree branch.
const CHILD_INDENT = SPINE_GUTTER + 4;
/** Steps through a parent's children: back to the sibling before, on to the one after. */
const BEFORE = -1;
const AFTER = 1;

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
// Compact and narrative transcripts summarize every tool round, even a single call.
/** A call that leaves its command running, whether it asked to or its result says so. */
const inBackground = (args: Record<string, unknown> | undefined, details: unknown) =>
    args?.mode === "background" ||
    (details as { background?: unknown } | undefined)?.background === true;
const groupsSingleCalls = () => config.mode === "compact" || narrative();
const revision = (item: ToolInternals) =>
    (item.rendererState.luneCard as { revision?: number } | undefined)?.revision;
const cardStart = (item: ToolInternals) =>
    (item.rendererState.luneCard as { startedAt?: number } | undefined)?.startedAt;
/** A call still under way: its arguments stream, it runs, or it waits on someone. */
const inFlight = (item: ToolInternals) => !item.result || item.isPartial;

/** The thought streaming now, as a round that tells it reads it. */
export interface LiveThought {
    readonly since: number;
    readonly title?: string;
}
/** What a narrative round reads off the turn it sits in. */
export interface TurnState {
    /** Whether the agent is working through a turn. */
    running(): boolean;
    thought(): LiveThought | undefined;
}
const IDLE: TurnState = { running: () => false, thought: () => undefined };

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
) {
    const groups = new Set<ToolGroup>();
    const indexed = new Map<string, ToolInternals>();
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
    const forget = (component: Component) => {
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
        heading?: { summary?: string; detail?: string };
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
        order: Component[] = [];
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
        private cached?: {
            width: number;
            colors: unknown;
            config: number;
            continued: boolean;
            hover: boolean;
            hoverVersion: number;
            expanded: boolean;
            listed: boolean;
            frame?: number;
            thought?: string;
            tools: Snapshot[];
            lines: string[];
        };
        private get hovered() {
            return hover.has(this);
        }
        addTool(component: Component) {
            original.addChild.call(this, component);
            membership.set(component, this);
            indexed.set(tool(component).toolCallId, tool(component));
            this.cached = undefined;
            if (this.expanded && !tool(component).expanded) tool(component).setExpanded(true);
        }
        private get open() {
            return this.expanded || (this.listed && narrative());
        }
        setExpanded(expanded: boolean) {
            if (!expanded && this.listed) {
                this.listed = false;
                this.cached = undefined;
            }
            if (
                this.expanded === expanded &&
                this.children.every((child) => tool(child).expanded === expanded)
            )
                return;
            this.expanded = expanded;
            this.lastHostExpansion = expanded;
            this.cached = undefined;
            for (const child of this.children)
                if (tool(child).expanded !== expanded) tool(child).setExpanded(expanded);
        }
        /** What a click opens: a narrative round lists its calls; other groups open their cards. */
        reveal(open: boolean) {
            if (open && narrative()) {
                if (this.listed) return;
                this.listed = true;
                this.cached = undefined;
            } else this.setExpanded(open);
        }
        toggle() {
            expansion.set(this, !this.open, (open) => this.reveal(open));
            getTui()?.requestRender();
        }
        changed() {
            this.cached = undefined;
        }
        /** A group formed around an open card starts open, or the new call would close the card. */
        inheritExpansion(items: readonly ToolInternals[]) {
            if (this.expanded || !items.some((item) => item.expanded)) return;
            this.expanded = true;
            this.lastHostExpansion = true;
            this.cached = undefined;
            for (const item of items)
                expansion.transfer(item, this, (expanded) => this.setExpanded(expanded));
        }
        override invalidate() {
            this.cached = undefined;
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
            const colors = palette.colors;
            const configVersion = configRevision();
            const hovered = this.hovered;
            const continued = spine.role(this).continued;
            const narrated = narrative();
            const listed = narrated && this.listed;
            const thinking = this.thinking(this.children.map(tool));
            const thought = thinking
                ? `${thinkingFrame()}\0${thinking.thought?.title ?? ""}`
                : undefined;
            const cached = this.cached;
            if (
                cached &&
                cached.width === width &&
                cached.colors === colors &&
                cached.config === configVersion &&
                cached.continued === continued &&
                cached.hover === hovered &&
                // Collapsed rows only show this group's hover; any other target would rebuild
                // every group in the transcript on each pointer move.
                (!this.expanded || cached.hoverVersion === hover.version) &&
                cached.expanded === this.expanded &&
                cached.listed === listed &&
                (cached.frame === undefined || cached.frame === animationFrame()) &&
                cached.thought === thought &&
                cached.tools.length === this.children.length &&
                cached.tools.every((snapshot, index) => {
                    const item = tool(this.children[index]!);
                    return (
                        snapshot.item === item &&
                        snapshot.args === item.args &&
                        snapshot.result === item.result &&
                        snapshot.expanded === item.expanded &&
                        snapshot.partial === item.isPartial &&
                        snapshot.revision === revision(item) &&
                        snapshot.nested === activity.version(item.toolCallId) &&
                        snapshot.presenter === lookupToolPresenter(item.toolName)
                    );
                })
            )
                return cached.lines;
            const tools = this.children.map(tool);
            const hostExpansion = tools.length > 0 && tools.every((item) => item.expanded);
            if (hostExpansion !== this.lastHostExpansion) {
                this.expanded = hostExpansion;
                this.lastHostExpansion = hostExpansion;
            }
            const presentations = tools.map((item) => {
                const presenter = lookupToolPresenter(item.toolName);
                const isPartial = !item.result || item.isPartial;
                const isError = !!item.result?.isError;
                const heading = presentToolHeading(palette, presenter, {
                    toolName: item.toolName,
                    toolCallId: item.toolCallId,
                    args: item.args,
                    cwd: context.cwd,
                    isPartial,
                    isError,
                    result: item.result,
                });
                return {
                    presenter,
                    heading,
                    stage: heading?.stage ?? toolStage(item.toolName),
                    status: heading?.status ?? callStatus(isPartial, isError),
                };
            });
            const headerStage = uniformStage(presentations.map(({ stage }) => stage)) ?? null;
            const statuses = presentations.map(({ status }) => status);
            const pending = statuses.includes("running");
            const names = new Set(tools.map((item) => item.toolName));
            const label = names.size === 1 ? tools[0]!.toolName : "tools";
            this.callList.reset();
            this.digest.reset();
            this.childRows.length = 0;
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
                ? this.ledger(width, lead, tools, presentations, thinking)
                : [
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
                        rows.findIndex((row) => stripTerminalSequencesPreservingLayout(row).trim()),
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
            this.cached = {
                width,
                colors,
                config: configVersion,
                continued,
                hover: hovered,
                hoverVersion: hover.version,
                expanded: this.expanded,
                listed,
                frame: pending ? animationFrame() : undefined,
                thought,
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
                lines,
            };
            return lines;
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
            const current = summary && fitSummary(summary, inner, labelClip());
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
         * The round as ledger rows on the spine, such as `● Read 3 files (a, b, c)`. A long round
         * folds its middle rows behind `[+] more`; a listed round shows every row.
         */
        private ledger(
            width: number,
            lead: string,
            tools: readonly ToolInternals[],
            presentations: readonly Presentation[],
            thinking: { thought?: LiveThought } | undefined,
        ): string[] {
            const palette = context.ui.theme;
            const rail = spineRail(palette);
            const safeWidth = Math.max(1, width - 1);
            const rowWidth = Math.max(1, safeWidth - SPINE_GUTTER);
            const calls = tools.flatMap((item, index) => {
                const { heading, stage, status } = presentations[index]!;
                const flying = inFlight(item);
                const own: LedgerCall = {
                    name: item.toolName,
                    status,
                    summary: heading?.summary ?? toolSummary(item.toolName, item.args, context.cwd),
                    stage,
                    detail: heading?.detail || undefined,
                    background: inBackground(item.args, item.result?.details),
                    elapsedMs:
                        status === "running" && item.executionStarted
                            ? Date.now() - startedAt(item)
                            : undefined,
                };
                const nested = this.nested(item).map((call) => ({
                    call,
                    live: flying && isLive(call.status),
                }));
                if (!nested.length) return [{ call: own, live: flying }];
                // A script between the calls it makes is still what runs.
                return flying && !nested.some(({ live }) => live)
                    ? [...nested, { call: own, live: true }]
                    : nested;
            });
            // Settled calls only add rows, and a stretch's one live row stays while calls and
            // thoughts take turns in it, so a streaming turn never shrinks under the reader.
            const rows = ledgerRows(calls.filter(({ live }) => !live).map(({ call }) => call));
            const now = liveRow(calls.filter(({ live }) => live).map(({ call }) => call));
            const { head, hidden, tail } = this.listed
                ? { head: rows, hidden: [], tail: [] }
                : foldRows(rows);
            const gutter = (index: number) => (index === 0 ? lead : rail);
            const lines = head.map(
                (row, index) => `${gutter(index)}${ledgerLine(palette, row, rowWidth)}`,
            );
            if (this.listed && rows.length > FOLD_LIMIT)
                lines[0] = openHint(
                    palette,
                    safeWidth,
                    `${lead}${ledgerLine(palette, head[0]!, leadRoom(safeWidth, SHOW_LESS) - SPINE_GUTTER)}`,
                    SHOW_LESS,
                    "right",
                );
            if (hidden.length > 0)
                lines.push(
                    this.digest.render(
                        palette,
                        safeWidth,
                        lines.length,
                        this.hovered,
                        `${rail}${foldLine(palette, hidden, leadRoom(safeWidth, SHOW_MORE) - SPINE_GUTTER)}`,
                        SHOW_MORE,
                        "right",
                    ),
                );
            lines.push(...tail.map((row) => `${rail}${ledgerLine(palette, row, rowWidth)}`));
            const thought = thinking?.thought;
            const live = now
                ? ledgerLine(palette, now, rowWidth)
                : thinking &&
                  truncateToWidth(
                      liveThought(
                          palette,
                          animation.render(palette, Date.now()),
                          thought?.title,
                          thought && Date.now() - thought.since,
                      ),
                      rowWidth,
                      "",
                  );
            if (live) lines.push(`${lines.length ? rail : lead}${live}`);
            return lines.map((line) => truncateToWidth(line, width, ""));
        }
        /**
         * While the round is its turn's newest stretch and no call of it is under way, its last
         * row tells the turn thinking, so the row a settled call leaves waits for the next call.
         */
        private thinking(tools: readonly ToolInternals[]): { thought?: LiveThought } | undefined {
            if (!this.telling(tools)) return undefined;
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
                if (sibling === this) return found;
                if (!crossable(sibling)) return false;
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
            return calls.map((call) => ({
                name: call.name,
                status: call.status,
                summary: nestedSummary(call, context.cwd),
                background: inBackground(nestedArgs(call), call.result?.details),
                elapsedMs:
                    call.status === "running" && call.startedAt !== undefined
                        ? Date.now() - call.startedAt
                        : undefined,
            }));
        }
    }
    const isToolGroup = (component: Component) => component instanceof ToolGroup;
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
    // Pi's self-rendered ToolExecutionComponent hardcodes a leading `""` spacer row instead of
    // rendering `children[0]`; bridge that blank line with the vertical rail inside a continuing turn.
    // A narrative card sits on its turn's spine like a ledger row, so it drops that row instead.
    const toolPrototype = ToolExecutionComponent.prototype;
    const originalToolRender = toolPrototype.render;
    const originalToolMouse = toolPrototype.handleMouse;
    const lifted = new WeakSet<Component>();
    const bridgedToolRender = function (
        this: ToolExecutionComponent,
        width: number,
    ): readonly string[] {
        const lines = originalToolRender.call(this, width);
        const bridges =
            active &&
            owned(this) &&
            !membership.has(this) &&
            spine.role(this).continued &&
            lines.length > 1 &&
            lines[0] === "";
        if (bridges && narrative()) {
            lifted.add(this);
            return lines.slice(1);
        }
        lifted.delete(this);
        if (bridges) {
            const bridged = [...lines];
            bridged[0] = truncateToWidth(spineRail(context.ui.theme), width, "");
            return bridged;
        }
        return lines;
    };
    // Pi reads a row as one below where a lifted card drew it.
    const liftedToolMouse = function (this: ToolExecutionComponent, event: TuiMouseEvent) {
        return originalToolMouse.call(
            this,
            lifted.has(this) ? { ...event, y: event.y + 1 } : event,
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
    /** The file a change writes, as its heading names it, once its path has streamed. */
    const changeTarget = (item: ToolInternals) =>
        typeof (item.args.path ?? item.args.file_path) === "string"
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
    // A notice a narrative transcript tells on its spine sits inside its turn, so the row Pi leaves
    // above every custom message would break the rail. Pi renders that row from `children[0]`.
    const noticePrototype = CustomMessageComponent.prototype as unknown as Container;
    const ownNoticeRender = Object.hasOwn(noticePrototype, "render")
        ? noticePrototype.render
        : undefined;
    const baseNoticeRender = ownNoticeRender ?? Object.getPrototypeOf(noticePrototype).render;
    const seats = new WeakSet<Component>();
    const seatNotice = (notice: Container, width: number): string[] => {
        if (notice.children[0] instanceof Spacer) {
            // A blank row like Pi's spacer, until the notice seats itself inside a turn.
            const gap = new SpineConnector(
                () => context.ui.theme,
                () => "blank",
            );
            gap.collapse = () =>
                active && narrative() && seats.has(notice) && spine.role(notice).continued;
            notice.children[0] = gap;
        }
        const continued = spine.role(notice).continued;
        const draw = () => {
            const slot: SpineSlot = {
                lead: continued ? spineRail(context.ui.theme) : " ",
                continued,
                seated: false,
            };
            const lines: string[] = withSpineSlot(slot, () => baseNoticeRender.call(notice, width));
            return { slot, lines };
        };
        const first = draw();
        if (first.slot.seated === seats.has(notice)) return first.lines;
        if (first.slot.seated) seats.add(notice);
        else seats.delete(notice);
        return draw().lines;
    };
    const seatedNoticeRender = function (this: Container, width: number): string[] {
        if (!active || !narrative()) return baseNoticeRender.call(this, width);
        return seatNotice(this, width);
    };
    noticePrototype.render = seatedNoticeRender;
    const syncSpine = (parent: Container) => {
        if (
            parent instanceof ToolGroup ||
            parent instanceof ToolExecutionComponent ||
            parent instanceof ScrollView
        )
            return;
        spine.sync(parent, isToolGroup, groupable);
    };
    const groupChildren = (parent: Container) => {
        if (
            parent instanceof ToolGroup ||
            parent instanceof ToolExecutionComponent ||
            parent instanceof ScrollView
        )
            return;
        // Stretches are read off the calls before they are grouped, as they will be once grouped.
        if (narrative()) spine.follow(parent, inRound);
        const children: Component[] = [];
        let run: Component[] = [];
        // Messages a round runs through follow its group, which tells their calls.
        let crossed: Component[] = [];
        let span: Component[] = [];
        const flush = () => {
            if (run.length < 2 && !groupsSingleCalls()) children.push(...run);
            else if (run.length) {
                const group = previousGroups.get(run[0]!) ?? new ToolGroup();
                previousGroups.set(run[0]!, group);
                original.clear.call(group);
                group.inheritExpansion(run.map(tool));
                for (const child of run) group.addTool(child);
                group.order = span;
                group.host = parent;
                groups.add(group);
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
            } else if (run.length && crossable(child)) {
                crossed.push(child);
                span.push(child);
            } else {
                flush();
                children.push(child);
            }
        }
        flush();
        parent.children = children;
        syncSpine(parent);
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
    const installed = {
        addChild(this: Container, component: Component) {
            original.addChild.call(this, component);
            if (!active || rebuilding || this instanceof ToolGroup) return;
            if (!owned(component)) {
                syncSpine(this);
                return;
            }
            indexed.set(tool(component).toolCallId, tool(component));
            if (groupable(component)) {
                let back = this.children.length - 2;
                while (back >= 0 && crossable(this.children[back]!)) back--;
                const previous = this.children[back];
                if (previous instanceof ToolGroup) {
                    this.children.pop();
                    for (const message of this.children.slice(back + 1))
                        if (!previous.order.includes(message)) previous.order.push(message);
                    previous.order.push(component);
                    previous.addTool(component);
                } else if (previous && groupable(previous)) groupChildren(this);
                else if (groupsSingleCalls()) groupChildren(this);
            }
            syncSpine(this);
            reopen(tool(component));
        },
        removeChild(this: Container, component: Component) {
            const group = membership.get(component);
            if (group && this.children.includes(group)) {
                original.removeChild.call(group, component);
                forget(component);
                if (!group.children.length) {
                    groups.delete(group);
                    original.removeChild.call(this, group);
                }
                syncSpine(this);
                return;
            }
            forget(component);
            original.removeChild.call(this, component);
            syncSpine(this);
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
        /** Whether a narrative round above tells this message's live thought as its last row. */
        tellsThought(component: Component) {
            if (!crossable(component)) return false;
            for (const group of groups) if (group.tells(component)) return true;
            return false;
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
            return !!component && changeCard(component) && !!runNeighbor(component, BEFORE);
        },
        /** How many files the run of changes this one belongs to names, once their paths stream. */
        changeFiles(id: string) {
            const component = indexed.get(id);
            if (!component || !changeCard(component)) return 0;
            let first: Component = component;
            for (let card = runNeighbor(first, BEFORE); card; card = runNeighbor(first, BEFORE))
                first = card;
            const files = new Set<string>();
            for (let card: Component | undefined = first; card; card = runNeighbor(card, AFTER)) {
                const target = changeTarget(tool(card));
                if (target) files.add(target);
            }
            return files.size;
        },
        isGrouped(id: string) {
            const component = indexed.get(id);
            return !!component && membership.has(component);
        },
        isTurnStart(id: string) {
            const component = indexed.get(id);
            return !!component && !spine.role(component).continued;
        },
        spineRevision() {
            return spine.revision;
        },
        invalidateTool(id: string) {
            const component = indexed.get(id);
            if (component) membership.get(component)?.changed();
        },
        toggleTool(id: string, expanded: boolean) {
            const component = indexed.get(id);
            if (!component) return;
            const { target, apply } = opener(component);
            expansion.set(target, expanded, apply);
        },
        refresh() {
            rebuilding = true;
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
            ungroup();
            if (toolPrototype.render === bridgedToolRender)
                toolPrototype.render = originalToolRender;
            if (toolPrototype.handleMouse === liftedToolMouse)
                toolPrototype.handleMouse = originalToolMouse;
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
