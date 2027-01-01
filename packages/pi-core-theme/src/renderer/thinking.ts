import { AssistantMessageComponent, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
    Spacer,
    truncateToWidth,
    wrapTextWithAnsi,
    type Component,
    type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { config, configRevision } from "../config/config.ts";
import { Disclosure, leadRoom, openHint } from "../ui/disclosure.ts";
import type { ExpansionState } from "../ui/expansion.ts";
import type { HoverState } from "../ui/hover.ts";
import { ThinkingAnimation, thinkingFrame, TurnAnimation } from "./thinking-animation.ts";
import { framedRow } from "./cards.ts";
import { sanitizeToolResultText } from "../utils/tool-result-sanitize.ts";
import { SHOW_LESS, SHOW_MORE, THINKING_MARK, turningMoon } from "../ui/style.ts";
import {
    carryLead,
    NO_ROWS,
    SPINE_GUTTER,
    SpineConnector,
    type SpineConnectorKind,
    SpineProse,
    SpineTracker,
    OPENING_MOON,
    spineMoon,
    spineRail,
    type ThoughtLead,
} from "./spine.ts";
import { wakeLine } from "./spine-line.ts";
import { walkTranscript, type TranscriptTui } from "./transcript.ts";
import { runExtent, thinkingRun, type ThinkingRun } from "./thinking-content.ts";
import { firstLine, liveThought, narrative, thoughtHeading, thoughtMark } from "./narrative.ts";
import { liveThoughtRow, thoughtRow } from "./spine-row.ts";
import { turnTrace, type TurnWork } from "./turn-trace.ts";

interface AssistantInternals extends Component {
    lastMessage?: AssistantMessage;
    isStreaming: boolean;
    hideThinkingBlock: boolean;
    hasToolCalls: boolean;
    outputPad: number;
    markdownTheme: unknown;
    markdownTransformers: unknown;
    contentContainer: { children: Component[] };
    updateContent(message: AssistantMessage, streaming?: boolean): void;
}
interface ThinkingState {
    expanded: boolean;
}
/** One settled thought of a narrative turn, in whichever message of the turn it came. */
interface TurnRun {
    readonly message: AssistantMessage;
    readonly start: number;
}

/** How a message stands to the narrative rounds around it. */
export interface Rounds {
    /** Whether a round above tells the message's live thought as its last row. */
    tellsThought(assistant: Component): boolean;
    /** Whether a round comes right after the message. */
    leadsRound(assistant: Component): boolean;
    /** What the turn the message closes did, if it did any work. */
    turnWork(assistant: Component): TurnWork | undefined;
    /** Follows the turns again if the message shows something new. */
    followMessage(assistant: Component): void;
}
const NO_ROUNDS: Rounds = {
    tellsThought: () => false,
    leadsRound: () => false,
    turnWork: () => undefined,
    followMessage: () => undefined,
};

/** Thinking run assembly and plain-text preview, with Lune lifecycle and native prose. */
export function installThinking(
    context: ExtensionContext,
    getTui: () => TranscriptTui | undefined,
    hover: HoverState,
    expansion: ExpansionState,
    spine: SpineTracker = new SpineTracker(),
    rounds: Rounds = NO_ROUNDS,
    /** When the agent's turn under way began, while the agent works through it. */
    turn: () => number | undefined = () => undefined,
) {
    const prototype = AssistantMessageComponent.prototype as unknown as AssistantInternals;
    const original = prototype.updateContent;
    const states = new Map<string, ThinkingState>();
    const hostVisibility = new WeakMap<AssistantInternals, boolean>();
    const durations = new Map<string, number>();
    const cards = new WeakMap<AssistantInternals, Map<number, ThinkingCard>>();
    const native = new WeakMap<
        AssistantInternals,
        { key: unknown[]; prose: Map<number, Component>; tail: Component[] }
    >();
    const versions = new WeakMap<AssistantMessage, number>();
    let version = 0;
    let active:
        | {
              timestamp: number;
              start: number;
              index: number;
              since: number;
              message: AssistantMessage;
              version: number;
          }
        | undefined;
    const assistants = new Map<number, WeakRef<AssistantInternals>>();
    /** The newest message, which sits in the turn under way while the agent works. */
    let newest: WeakRef<AssistantInternals> | undefined;
    const aurora = new TurnAnimation();
    let installed = true;
    const repaint = () => getTui()?.requestRender();
    const key = (timestamp: number, index: number) => `${timestamp}:${index}`;
    const equal = (previous: readonly unknown[] | undefined, next: readonly unknown[]) =>
        previous?.length === next.length && previous.every((value, index) => value === next[index]);
    const thinkingNow = (message: AssistantMessage, start: number, end: number) =>
        active?.timestamp === message.timestamp && active.index >= start && active.index <= end;
    /** The settled thoughts a narrative heading stands for: its own and each later one in its turn. */
    const turnOf = (owner: AssistantInternals, start: number) => {
        const runs: TurnRun[] = [];
        const collect = (assistant: AssistantInternals, from: number) => {
            const message = assistant.lastMessage;
            if (!message) return;
            for (let index = from; index < message.content.length; index++) {
                if (message.content[index]!.type !== "thinking") continue;
                const { end, thought } = runExtent(message, index);
                // A live run speaks where it is until it settles.
                if (thought && !thinkingNow(message, index, end))
                    runs.push({ message, start: index });
                index = end;
            }
        };
        collect(owner, start);
        const place = spine.place(owner);
        if (!place) return runs;
        const siblings = place.parent.children;
        const at = siblings[place.index] === owner ? place.index : siblings.indexOf(owner);
        for (let index = at + 1; at >= 0 && index < siblings.length; index++) {
            const sibling = siblings[index]!;
            if (!(sibling instanceof AssistantMessageComponent)) continue;
            const lead = spine.lead(sibling);
            if (lead?.assistant !== owner || lead.start !== start) break;
            collect(sibling as unknown as AssistantInternals, 0);
        }
        return runs;
    };
    /** The thought heading the narrative turn the agent is working through now. */
    const openLead = (): ThoughtLead | undefined => {
        const since = turn();
        const assistant = newest?.deref();
        const message = assistant?.lastMessage;
        if (since === undefined || !assistant || !message || message.timestamp < since) return;
        return carryLead(assistant, message, spine.lead(assistant));
    };
    /** Thinking time across a turn's settled runs, kept only when every one of them was timed. */
    const thoughtFor = (runs: readonly TurnRun[]) => {
        let total = 0;
        for (const run of runs) {
            const spent = durations.get(key(run.message.timestamp, run.start));
            if (spent === undefined) return undefined;
            total += spent;
        }
        return total;
    };

    class ThinkingCard implements Component {
        private text = "";
        private preview = "";
        private title?: string;
        private readonly disclosure = new Disclosure();
        private readonly animation = new ThinkingAnimation();
        private layout?: { key: unknown[]; lines: string[] };
        /** What the heading drew last, from what it says itself and where the turns stood. */
        private rendered?: { stamp: number; own: unknown[]; key: unknown[]; lines: string[] };
        private bodyRevision = 0;
        private previewRevision = 0;
        readonly state: ThinkingState;
        readonly timestamp: number;
        readonly start: number;
        end: number;
        private readonly assistant: AssistantInternals;
        private readonly isFirstRun: boolean;
        constructor(assistant: AssistantInternals, run: ThinkingRun, isFirstRun: boolean) {
            this.assistant = assistant;
            this.isFirstRun = isFirstRun;
            this.timestamp = assistant.lastMessage!.timestamp;
            this.start = run.start;
            this.end = run.end;
            const id = key(this.timestamp, this.start);
            this.state = states.get(id) ?? { expanded: false };
            states.set(id, this.state);
            this.update(assistant, run);
        }
        update(assistant: AssistantInternals, run: ThinkingRun) {
            this.end = run.end;
            if (
                hostVisibility.has(assistant) &&
                hostVisibility.get(assistant) !== assistant.hideThinkingBlock
            )
                this.state.expanded = !assistant.hideThinkingBlock;
            this.title = run.title;
            if (run.text !== this.text) {
                this.text = run.text;
                this.bodyRevision++;
            }
            if (run.preview !== this.preview) {
                this.preview = run.preview;
                this.previewRevision++;
            }
        }
        invalidate() {
            this.rendered = undefined;
            this.layout = undefined;
        }
        /**
         * A settled narrative thought after its turn's first one speaks through that heading; a
         * live one after a round is told as that round's last row.
         */
        get folded() {
            const message = this.assistant.lastMessage;
            if (!narrative() || !message) return false;
            if (this.running) return rounds.tellsThought(this.assistant);
            return !!carryLead(this.assistant, message, spine.lead(this.assistant), this.start);
        }
        /** Whether the thought heads the narrative turn the agent is still working through. */
        private get leading() {
            const message = this.assistant.lastMessage;
            if (
                !message ||
                carryLead(this.assistant, message, spine.lead(this.assistant), this.start)
            )
                return false;
            if (this.running) return true;
            const open = openLead();
            return open?.assistant === this.assistant && open.start === this.start;
        }
        /** What the thought is about: its provider title, else its first line once text has streamed. */
        get subject() {
            return this.title || firstLine(this.text);
        }
        private get running() {
            return (
                active?.timestamp === this.timestamp &&
                active.index >= this.start &&
                active.index <= this.end
            );
        }
        render(width: number): readonly string[] {
            const narrated = narrative();
            if (narrated && this.folded) return NO_ROWS;
            const theme = context.ui.theme;
            const stamp = spine.stampOf(this.assistant);
            const open = this.state.expanded;
            const hovered = hover.has(this.state);
            const own = [
                width,
                open,
                hovered,
                theme.colors,
                this.title,
                this.bodyRevision,
                this.previewRevision,
            ];
            const running = this.running;
            const { rendered } = this;
            // Telling its turn takes a walk down all of it, so a settled heading stands until the
            // turns or its own thought change.
            if (!running && rendered?.stamp === stamp && equal(rendered.own, own))
                return rendered.lines;
            const opening = this.isFirstRun && !spine.role(this.assistant).continued;
            // Reserve column `width - 1` on collapsed rows so Pi's fullscreen scrollbar never clips text.
            const safeWidth = Math.max(1, width - 1);
            const boxWidth = Math.max(1, width - SPINE_GUTTER);
            const inner = open ? Math.max(1, boxWidth - 3) : Math.max(1, safeWidth - SPINE_GUTTER);
            // A narrative heading tells its whole turn: each settled thought and their summed time.
            const runs = narrated ? turnOf(this.assistant, this.start) : [];
            const told = runs.length > 1;
            // The heading of the turn under way keeps its words still; the turn's live line runs by
            // the prompt.
            const live = narrated && this.leading;
            // Its moon turns while it thinks. An open thought can push its heading off the screen,
            // where any change has Pi clear and redraw everything, so that one keeps its moon still.
            const turning = live && running && !open;
            const moon = opening ? (turning ? turningMoon() : OPENING_MOON) : undefined;
            const elapsedDone = told
                ? thoughtFor(runs)
                : durations.get(key(this.timestamp, this.start));
            const thought = told || !!this.text.trim();
            const story =
                told && open
                    ? runs
                          .map((run) => thinkingRun(run.message, run.start, -1).text)
                          .filter(Boolean)
                          .join("\n\n")
                    : undefined;
            // The heading names its turn's first thought; opening it tells every one that followed.
            const about = this.title || firstLine(this.text);
            const layoutKey = [
                width,
                open,
                hovered,
                theme.colors,
                configRevision(),
                open ? (story ?? this.bodyRevision) : this.previewRevision,
            ];
            const cacheKey = [
                ...layoutKey,
                moon,
                about,
                running && !live ? thinkingFrame() : undefined,
                running,
                elapsedDone,
                thought,
            ];
            if (rendered && equal(rendered.key, cacheKey)) {
                this.rendered = { ...rendered, stamp, own };
                return rendered.lines;
            }
            const rail = spineRail(theme);
            if (!equal(this.layout?.key, layoutKey)) {
                let source = open ? (story ?? this.text) : this.preview;
                if (!open) {
                    // Wrapping only a trailing window keeps incomplete Markdown from hiding streamed content.
                    const budget = Math.max(2000, inner * (config.previewLines + 2));
                    if (source.length > budget) {
                        const start = source.length - budget;
                        const newline = source.indexOf("\n", start);
                        source = source.slice(
                            newline < 0 || newline === source.length - 1 ? start : newline + 1,
                        );
                    }
                }
                const body = source
                    ? wrapTextWithAnsi(sanitizeToolResultText(source).replace(/\t/g, "   "), inner)
                    : [];
                // A narrative thought folds to its heading; prose carries the story.
                const shown = open
                    ? body
                    : config.previewLines > 0 && !narrative()
                      ? body.slice(-config.previewLines)
                      : [];
                const rows = shown.map((line) => {
                    const text = theme.italic(theme.fg("thinkingText", line));
                    return open
                        ? truncateToWidth(`${rail}${framedRow(theme, text, boxWidth)}`, width, "")
                        : truncateToWidth(`${rail}${text}`, safeWidth, "");
                });
                this.layout = { key: layoutKey, lines: rows };
            }
            const now = Date.now();
            const elapsed = running ? now - active!.since : elapsedDone;
            const lead = moon ? spineMoon(theme, moon) : rail;
            this.disclosure.reset();
            const hint = thought ? (open ? SHOW_LESS : SHOW_MORE) : "";
            // A heading still thinking its turn's first thought names it until it settles.
            const heading = () =>
                live || !running
                    ? thoughtHeading(
                          theme,
                          running ? undefined : elapsed,
                          about,
                          leadRoom(inner, hint),
                          thoughtMark(theme, running),
                      )
                    : liveThought(theme, this.animation.render(theme, now), this.title, elapsed);
            const seated = (rowWidth: number) =>
                live || !running
                    ? thoughtRow(
                          theme,
                          {
                              node: moon && theme.fg("accent", moon),
                              running,
                              elapsedMs: running ? undefined : elapsed,
                              about,
                          },
                          rowWidth,
                      )
                    : liveThoughtRow(
                          theme,
                          this.animation,
                          { title: this.title, elapsedMs: elapsed },
                          rowWidth,
                      );
            const row = narrated
                ? open
                    ? heading()
                    : seated(hint ? leadRoom(safeWidth, hint) : safeWidth)
                : `${open ? "" : lead}${liveThought(
                      theme,
                      running
                          ? this.animation.render(theme, now)
                          : `${theme.fg("dim", THINKING_MARK)} ${theme.fg("accent", "Thinking")}`,
                      this.title,
                      elapsed,
                  )}`;
            const top = open
                ? truncateToWidth(
                      `${lead}${framedRow(
                          theme,
                          hint ? openHint(theme, inner, row, hint, "right") : row,
                          boxWidth,
                          hovered,
                      )}`,
                      width,
                      "",
                  )
                : hint
                  ? this.disclosure.render(theme, safeWidth, 0, hovered, row, hint, "right")
                  : truncateToWidth(row, safeWidth, "");
            const lines = [top, ...this.layout!.lines];
            this.rendered = { stamp, own, key: cacheKey, lines };
            return lines;
        }
        handleMouse(event: TuiMouseEvent) {
            if (!config.fullscreenMouse) return undefined;
            const hint = this.disclosure.contains(event);
            if (event.type === "move")
                return {
                    handled: true,
                    render: hint ? hover.focus(this.state) : hover.blur(this.state),
                };
            if (
                event.type !== "click" ||
                event.button !== "left" ||
                (!this.state.expanded && !hint)
            )
                return undefined;
            hover.clear();
            expansion.set(this.state, !this.state.expanded, (expanded) => {
                this.state.expanded = expanded;
            });
            return { handled: true, render: true };
        }
    }

    const updateContent = function (
        this: AssistantInternals,
        message: AssistantMessage,
        streaming?: boolean,
    ) {
        if (!installed) return original.call(this, message, streaming);
        // Extension events precede Pi's component refresh; a late refresh must not rewind active reasoning.
        const receivedVersion = versions.get(message);
        if (
            streaming !== false &&
            active?.timestamp === message.timestamp &&
            receivedVersion !== undefined &&
            receivedVersion < active.version
        )
            message = active.message;
        const isStreaming = streaming ?? this.isStreaming;
        const hasToolCalls = message.content.some((block) => block.type === "toolCall");
        const nativeKey = [
            context.ui.theme.colors,
            isStreaming,
            this.hideThinkingBlock,
            this.outputPad,
            this.markdownTheme,
            this.markdownTransformers,
            message.stopReason,
            message.errorMessage,
            hasToolCalls,
            ...message.content.map((block) =>
                block.type === "text"
                    ? block.text.trim()
                    : block.type === "thinking"
                      ? !!block.thinking.trim()
                      : block.type,
            ),
        ];
        let skeleton = native.get(this);
        if (!equal(skeleton?.key, nativeKey)) {
            original.call(this, message, isStreaming);
            const nodes = this.contentContainer.children.filter(
                (component) => !(component instanceof Spacer),
            );
            const prose = new Map<number, Component>();
            let node = 0;
            for (let index = 0; index < message.content.length; index++) {
                const block = message.content[index]!;
                if (block.type === "text" && block.text.trim()) prose.set(index, nodes[node++]!);
                else if (block.type === "thinking") {
                    const run = thinkingRun(message, index);
                    if (run.text) node++;
                    index = run.end;
                }
            }
            skeleton = { key: nativeKey, prose, tail: nodes.slice(node) };
            native.set(this, skeleton);
        }
        // The heading of the turn tells the thoughts of a message once it settled.
        if (!isStreaming && (this.isStreaming || this.lastMessage !== message)) spine.touch(this);
        this.isStreaming = isStreaming;
        this.lastMessage = message;
        this.hasToolCalls = hasToolCalls;
        assistants.set(message.timestamp, new WeakRef(this));
        const last = newest?.deref();
        if (last !== this && (last?.lastMessage?.timestamp ?? -Infinity) <= message.timestamp)
            newest = new WeakRef(this);
        const activeIndex = active?.timestamp === message.timestamp ? active.index : -1;
        const hasThinking =
            message.content.some(
                (block, idx) =>
                    block.type === "thinking" && (!!block.thinking.trim() || idx === activeIndex),
            ) ?? false;
        const visible = message.content.some((block) =>
            block.type === "text"
                ? block.text.trim()
                : block.type === "thinking" && block.thinking.trim(),
        );
        const themeOf = () => context.ui.theme;
        // Only a settled message closes a narrative turn: one still streaming may yet call a tool,
        // and one with a voice right below it runs on to that.
        const unfinished = () => narrative() && (this.isStreaming || spine.runsOn(this));
        const foot = (width: number) => {
            const work = narrative() ? rounds.turnWork(this) : undefined;
            return work ? turnTrace(themeOf(), work, width) : "";
        };
        const ending = (kind: () => SpineConnectorKind) => {
            const connector = new SpineConnector(spine, this, themeOf, kind);
            connector.foot = foot;
            return connector;
        };
        const parts: Component[] = [];
        if (visible || message.content[activeIndex]?.type === "thinking") {
            const opening = ending(() =>
                !spine.role(this).continued
                    ? spine.role(this).asked
                        ? "rail"
                        : "blank"
                    : hasThinking || hasToolCalls || unfinished()
                      ? "rail"
                      : "end",
            );
            opening.fade = () => spine.gapFade(this);
            parts.push(opening);
        }
        let byStart = cards.get(this);
        if (!byStart) {
            byStart = new Map();
            cards.set(this, byStart);
        }
        let sawThinkingHere = false;
        for (let index = 0; index < message.content.length; index++) {
            const block = message.content[index]!;
            if (block.type === "text" && block.text.trim()) {
                const priorThinking = sawThinkingHere;
                const moreAfter =
                    hasToolCalls ||
                    message.content
                        .slice(index + 1)
                        .some((item) => item.type === "thinking" && item.thinking.trim());
                parts.push(
                    new SpineProse(
                        skeleton!.prose.get(index)!,
                        themeOf,
                        () => {
                            const hasPriorSpine = spine.role(this).continued || priorThinking;
                            if (moreAfter || unfinished())
                                return hasPriorSpine ? "rail" : "opening";
                            return hasPriorSpine ? "indented" : "standalone";
                        },
                        this.outputPad,
                    ),
                );
                continue;
            }
            if (block.type !== "thinking") continue;
            const run = thinkingRun(message, index, activeIndex);
            index = run.end;
            const running = activeIndex >= run.start && activeIndex <= run.end;
            if (!run.text && !running) continue;
            const isFirstRun = !sawThinkingHere;
            sawThinkingHere = true;
            if (
                parts.length &&
                !(parts.at(-1) instanceof Spacer) &&
                !(parts.at(-1) instanceof SpineConnector)
            )
                parts.push(new SpineConnector(spine, this, themeOf, () => "rail"));
            let card = byStart.get(run.start);
            if (card) card.update(this, run);
            else {
                card = new ThinkingCard(this, run, isFirstRun);
                byStart.set(run.start, card);
            }
            const shown = card;
            const before = parts.at(-1);
            if (before instanceof SpineConnector) before.collapse = () => shown.folded;
            parts.push(card);
            const rest = message.content.slice(index + 1);
            const hasMoreThinking = rest.some(
                (item) => item.type === "thinking" && item.thinking.trim(),
            );
            const hasMoreText = rest.some((item) => item.type === "text" && item.text.trim());
            if (hasMoreThinking || hasMoreText) {
                parts.push(
                    ending(() =>
                        hasMoreThinking || hasToolCalls || unfinished() ? "rail" : "end",
                    ),
                );
            }
        }
        // Prose leaves a rail row before the round after it, as a round does before prose.
        const lastProse = parts.findLastIndex((part) => part instanceof SpineProse);
        if (hasToolCalls && !skeleton!.tail.length && lastProse >= 0) {
            const after = parts.slice(lastProse).filter((part) => part instanceof ThinkingCard);
            const gap = new SpineConnector(spine, this, themeOf, () => "rail");
            gap.collapse = () =>
                !narrative() || !rounds.leadsRound(this) || after.some((card) => !card.folded);
            parts.push(gap);
        }
        // A voice right below already says why Pi stopped, so Pi's own notice steps aside.
        const cut = message.stopReason === "aborted" || message.stopReason === "error";
        const told = () => cut && narrative() && spine.voicedBelow(this);
        // A turn the user stops closes like an answered one, right above the words that end it. One
        // stopped in a call has none, so the line of the turn draws its foot below the last row.
        const stopped = message.stopReason === "aborted";
        const answered = parts.at(-1) instanceof SpineProse;
        const closes = () =>
            stopped && !answered && narrative() && (spine.role(this).continued || sawThinkingHere);
        for (const component of skeleton!.tail) {
            const gap = ending(() => (unfinished() ? "rail" : closes() ? "end" : "blank"));
            gap.collapse = told;
            const beside = new SpineProse(component, themeOf, () => "rail", this.outputPad);
            parts.push(gap, {
                render: (width) =>
                    told() ? NO_ROWS : (unfinished() ? beside : component).render(width),
                invalidate: () => component.invalidate(),
            });
        }
        this.contentContainer.children = parts;
        wakeLine(this);
        hostVisibility.set(this, this.hideThinkingBlock);
        rounds.followMessage(this);
    };
    prototype.updateContent = updateContent;
    const refresh = (timestamp?: number) => {
        walkTranscript(getTui(), (component) => {
            if (!(component instanceof AssistantMessageComponent)) return;
            const assistant = component as unknown as AssistantInternals;
            if (
                assistant.lastMessage &&
                (timestamp === undefined || assistant.lastMessage.timestamp === timestamp)
            )
                assistant.updateContent(assistant.lastMessage);
        });
        repaint();
    };
    const finish = (message?: AssistantMessage) => {
        if (!active) return;
        const finished = active;
        active = undefined;
        const assistant = assistants.get(finished.timestamp)?.deref();
        spine.touch(assistant);
        const id = key(finished.timestamp, finished.start);
        durations.set(id, (durations.get(id) ?? 0) + Date.now() - finished.since);
        if (assistant)
            assistant.updateContent(
                message?.timestamp === finished.timestamp ? message : finished.message,
            );
        repaint();
    };
    return {
        get active() {
            return !!active;
        },
        /** Whether a narrative turn is under way, so its live line animates until the turn ends. */
        get narrating() {
            return narrative() && turn() !== undefined;
        },
        /**
         * The live line of the narrative turn under way, for the working status by the prompt: its
         * animated verb and how long the turn has run, since the transcript's own rows tell the
         * thoughts.
         */
        status(width: number) {
            const since = turn();
            if (!narrative() || since === undefined) return undefined;
            const theme = context.ui.theme;
            const now = Date.now();
            const ran = now - since;
            return truncateToWidth(
                thoughtHeading(theme, ran, undefined, width, aurora.render(theme, now, ran)),
                width,
                "",
            );
        },
        /** Whether a message is done, so it draws the same rows until its content is set again. */
        settled(message: Component) {
            const { isStreaming, lastMessage } = message as AssistantInternals;
            return !!lastMessage && !isStreaming && active?.timestamp !== lastMessage.timestamp;
        },
        /** The thought under way: when it began and, once streamed, what it is about. */
        live() {
            if (!active) return undefined;
            const assistant = assistants.get(active.timestamp)?.deref();
            const card = assistant && cards.get(assistant)?.get(active.start);
            return { since: active.since, title: card?.subject };
        },
        start(message: AssistantMessage, index: number) {
            let start = index;
            while (start > 0 && message.content[start - 1]?.type === "thinking") start--;
            const receivedVersion = ++version;
            versions.set(message, receivedVersion);
            const assistant = assistants.get(message.timestamp)?.deref();
            if (active?.timestamp !== message.timestamp || active.start !== start) {
                finish();
                active = {
                    timestamp: message.timestamp,
                    start,
                    index,
                    since: Date.now(),
                    message,
                    version: receivedVersion,
                };
                spine.touch(assistant);
            } else {
                active.index = index;
                active.message = message;
                active.version = receivedVersion;
            }
            if (!assistant) return;
            const card = cards.get(assistant)?.get(start);
            if (!card) assistant.updateContent(message, true);
            else {
                assistant.lastMessage = message;
                card.update(assistant, thinkingRun(message, start, index));
            }
            repaint();
        },
        finish,
        refresh,
        dispose() {
            finish();
            installed = false;
            if (prototype.updateContent === updateContent) prototype.updateContent = original;
            refresh();
            states.clear();
            durations.clear();
            assistants.clear();
        },
    };
}
