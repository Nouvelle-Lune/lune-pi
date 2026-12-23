import { homedir } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import {
    getAgentDir,
    getLastAssistantUsage,
    SessionManager,
    SettingsManager,
    type ExtensionContext,
    type MessageEndEvent,
    type MessageStartEvent,
    type MessageUpdateEvent,
    type ReadonlyFooterDataProvider,
    type SessionEntry,
    type Theme,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/** Nerd Font glyphs, written as escapes so the source stays free of invisible private-use characters. */
const FOLDER_ICON = "";
const BRANCH_ICON = "";

export const CELL_SEPARATOR = " │ ";
const SEPARATOR_WIDTH = visibleWidth(CELL_SEPARATOR);

/**
 * Every statistic owns a slot whose width is fixed up front. Values change on every turn, and a
 * slot that tracked its text would shift every neighbour with it, so each value is padded to the
 * widest text it can take instead.
 */
const COUNT_WIDTH = 4; // "999", "9.9k", "999k", "9.9M"
const PERCENT_WIDTH = 5; // "9.9%", "99.9%", "100%"
const COST_WIDTH = 7; // "$99.999"

export interface DockUsage {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: number;
    /** Share of the latest prompt served from cache, in percent. */
    cacheHitRate: number | undefined;
}

export interface DockTokenSpeed {
    tokensPerSecond: number | undefined;
    generating: boolean;
}

export type DockMessageEvent = MessageStartEvent | MessageUpdateEvent | MessageEndEvent;

type DockAssistantMessage = Extract<DockMessageEvent["message"], { role: "assistant" }>;

/** Responses that end this way carry partial or missing usage, so they never produce a rate. */
const EXCEPTIONAL_STOP_REASONS: ReadonlySet<DockAssistantMessage["stopReason"]> = new Set([
    "error",
    "aborted",
]);

/**
 * A shorter decode window sits within stream chunking jitter: a response delivered in one burst
 * would read as thousands of tokens per second.
 */
const MIN_DECODE_WINDOW_MS = 100;

/** The first token closes the wait for it, so only the tokens after it fall inside the window. */
const TOKENS_BEFORE_DECODE_WINDOW = 1;

/**
 * Decode speed: tokens generated after the first one over the time from the first token to the
 * end of the response, so the request, queueing and prompt processing before it do not count.
 */
function decodeRate(
    message: DockAssistantMessage,
    firstTokenAt: number | undefined,
): number | undefined {
    if (firstTokenAt === undefined || EXCEPTIONAL_STOP_REASONS.has(message.stopReason))
        return undefined;
    const { durationMs, timestamp, usage } = message;
    if (durationMs === undefined) return undefined;
    // Pi times the response from its request timestamp, so this is where the response ended.
    const windowMs = timestamp + durationMs - firstTokenAt;
    if (!Number.isFinite(windowMs) || windowMs < MIN_DECODE_WINDOW_MS) return undefined;
    // Reasoning that never streamed was generated before the first visible token, outside the window.
    const hiddenReasoning = message.content.some((block) => block.type === "thinking")
        ? 0
        : (usage.reasoning ?? 0);
    const decoded = usage.output - hiddenReasoning - TOKENS_BEFORE_DECODE_WINDOW;
    if (!Number.isFinite(decoded) || decoded <= 0) return undefined;
    return (decoded / windowMs) * 1000;
}

/** Everything the info rows display, so rendering never touches Pi. */
export interface DockStatus {
    cwd: string;
    branch: string | null;
    sessionName: string | undefined;
    model: { provider: string; id: string; thinking: string | undefined } | undefined;
    /** Pi names the provider only when more than one is available. */
    showProvider: boolean;
    tokenSpeed: DockTokenSpeed;
    usage: DockUsage;
    billing?: "(sub)" | "(payg)";
    /** Pi reports no tokens or share until the first response after a compaction. */
    context: { tokens: number | null; percent: number | null; window: number };
    autoCompact: boolean;
    extensionStatuses: readonly string[];
}

/**
 * Pi keeps its formatter private; this matches the rounding of its own footer. The extra `G` tier
 * keeps every result within four columns, which is all a counter slot reserves.
 */
function formatTokens(count: number): string {
    if (count < 1000) return String(count);
    const units = ["k", "M", "G"];
    let scaled = count / 1000;
    for (let unit = 0; ; unit++) {
        const text = scaled < 9.95 ? scaled.toFixed(1) : String(Math.round(scaled));
        // Rounding can carry into the next unit (999.6k), which must read 1.0M, not 1000k.
        if (Number(text) < 1000 || unit === units.length - 1) return text + units[unit];
        scaled /= 1000;
    }
}

/** Whole percent once the decimal would no longer fit, so 100% costs no extra column. */
function formatPercent(percent: number): string {
    return percent >= 99.95 ? `${Math.round(percent)}%` : `${percent.toFixed(1)}%`;
}

function renderCost({ usage, billing }: DockStatus, theme: Theme): string {
    return theme.fg("muted", formatCost(usage.cost) + (billing ? ` ${billing}` : ""));
}

/** Spends fewer decimals as the amount grows so the text never outgrows its slot. */
function formatCost(cost: number): string {
    for (const decimals of [3, 2, 1, 0]) {
        const text = `$${cost.toFixed(decimals)}`;
        if (text.length <= COST_WIDTH) return text;
    }
    return `$${Math.round(cost)}`;
}

function abbreviateHome(cwd: string): string {
    const fromHome = relative(homedir(), cwd);
    if (fromHome === "") return "~";
    if (fromHome === ".." || fromHome.startsWith(`..${sep}`) || isAbsolute(fromHome)) return cwd;
    return `~${sep}${fromHome}`;
}

interface UsageLike {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: { total: number };
}

/** Totals span every session entry, not just the current branch, as Pi's footer does. */
function summarizeUsage(entries: SessionEntry[]): DockUsage {
    const usage: DockUsage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        cost: 0,
        cacheHitRate: undefined,
    };
    const add = (part: UsageLike): void => {
        usage.input += part.input;
        usage.output += part.output;
        usage.cacheRead += part.cacheRead;
        usage.cacheWrite += part.cacheWrite;
        usage.cost += part.cost.total;
    };
    for (const entry of entries) {
        if (entry.type === "usage") {
            add(entry.usage);
        } else if (entry.type === "message") {
            if (entry.message.role === "assistant") add(entry.message.usage);
            else if (entry.message.role === "toolResult" && entry.message.usage) {
                add(entry.message.usage);
            }
        } else if (
            (entry.type === "branch_summary" || entry.type === "compaction") &&
            entry.usage
        ) {
            add(entry.usage);
        }
    }
    const latest = getLastAssistantUsage(entries);
    if (latest) {
        const prompt = latest.input + latest.cacheRead + latest.cacheWrite;
        usage.cacheHitRate = prompt > 0 ? (latest.cacheRead / prompt) * 100 : undefined;
    }
    return usage;
}

function readAutoCompact(ctx: ExtensionContext): boolean {
    return SettingsManager.create(ctx.cwd, getAgentDir(), {
        projectTrusted: ctx.isProjectTrusted(),
    }).getCompactionEnabled();
}

/** Reads the statistics Pi publishes to extensions; the dock replaces Pi's footer, so it must show them. */
export class DockStatusSource {
    private stats?: {
        sessionId: string;
        leaf: string | null;
        count: number;
        model: ExtensionContext["model"];
        usage: DockUsage;
        contextUsage: ReturnType<ExtensionContext["getContextUsage"]>;
    };
    private autoCompact: { ctx: ExtensionContext; value: boolean } | undefined;
    private readonly readAutoCompact: (ctx: ExtensionContext) => boolean;
    private readonly now: () => number;
    private response:
        | {
              ui: ExtensionContext["ui"];
              sessionId: string;
              requestTimestamp: number;
              provider: string | undefined;
              model: string | undefined;
              speed: DockTokenSpeed;
              /** Only a response seen from its start shows when its first token arrived. */
              observedStart: boolean;
              /** Wall-clock time of the first content event, on the clock of the request timestamp. */
              firstTokenAt: number | undefined;
          }
        | undefined;

    observeMessage(event: DockMessageEvent, ctx: ExtensionContext): boolean {
        const message = event.message;
        if (message.role !== "assistant") return false;
        const sessionId = ctx.sessionManager.getSessionId();
        const previous = this.response;
        const continuing =
            event.type !== "message_start" &&
            previous?.ui === ctx.ui &&
            previous.sessionId === sessionId &&
            previous.requestTimestamp === message.timestamp;
        const generating = event.type !== "message_end";
        const observedStart =
            event.type === "message_start" || (continuing && previous.observedStart);
        // Every update carries streamed content, so the first one marks the first token.
        const firstTokenAt = continuing
            ? (previous.firstTokenAt ??
              (event.type === "message_update" && observedStart ? this.now() : undefined))
            : undefined;
        // Partial usage is not a provider-neutral live token counter; only the finished response is measured.
        const rate = generating ? undefined : decodeRate(message, firstTokenAt);
        // Virtual selections route to physical message models; keep the selection that began this response.
        const provider = continuing ? previous.provider : ctx.model?.provider;
        const model = continuing ? previous.model : ctx.model?.id;
        const sameSelection =
            previous?.ui === ctx.ui &&
            previous.sessionId === sessionId &&
            previous.provider === provider &&
            previous.model === model;
        this.response = {
            ui: ctx.ui,
            sessionId,
            requestTimestamp: message.timestamp,
            provider,
            model,
            speed: {
                // An unfinished or cancelled response must not erase the last measured rate.
                tokensPerSecond:
                    rate !== undefined && Number.isFinite(rate) && rate > 0
                        ? rate
                        : sameSelection
                          ? previous.speed.tokensPerSecond
                          : undefined,
                generating,
            },
            observedStart,
            firstTokenAt,
        };
        return true;
    }

    resetTokenSpeed(): void {
        this.response = undefined;
    }

    private collectTokenSpeed(ctx: ExtensionContext): DockTokenSpeed {
        const response = this.response;
        const model = ctx.model;
        return model &&
            response?.ui === ctx.ui &&
            response.sessionId === ctx.sessionManager.getSessionId() &&
            response.provider === model.provider &&
            response.model === model.id
            ? response.speed
            : { tokensPerSecond: undefined, generating: false };
    }

    /** `now` must share the clock of Pi's request timestamps, which is `Date.now`. */
    constructor(
        readCompaction: (ctx: ExtensionContext) => boolean = readAutoCompact,
        now: () => number = Date.now,
    ) {
        this.readAutoCompact = readCompaction;
        this.now = now;
    }

    collect(ctx: ExtensionContext, footerData: ReadonlyFooterDataProvider): DockStatus {
        const model = ctx.model;
        const level = ctx.thinkingLevel ?? "off";
        const { usage, contextUsage } = this.sessionStats(ctx);
        const statuses = [...footerData.getExtensionStatuses()]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([, text]) =>
                text
                    .replace(/[\r\n\t]/g, " ")
                    .replace(/ +/g, " ")
                    .trim(),
            )
            .filter((text) => text.length > 0);
        return {
            cwd: abbreviateHome(ctx.sessionManager.getCwd()),
            branch: footerData.getGitBranch(),
            sessionName: ctx.sessionManager.getSessionName(),
            model: model && {
                provider: model.provider,
                id: model.id,
                thinking: model.reasoning ? (level === "off" ? "thinking off" : level) : undefined,
            },
            showProvider: footerData.getAvailableProviderCount() > 1,
            tokenSpeed: this.collectTokenSpeed(ctx),
            usage,
            context: {
                tokens: contextUsage?.tokens ?? null,
                percent: contextUsage?.percent ?? null,
                window: contextUsage?.contextWindow ?? model?.contextWindow ?? 0,
            },
            autoCompact: this.collectAutoCompact(ctx),
            extensionStatuses: statuses,
        };
    }

    /** Both getEntries and the context projection walk the transcript. Pi can count entries without copying them. */
    private sessionStats(ctx: ExtensionContext) {
        const manager = ctx.sessionManager;
        const sessionId = manager.getSessionId();
        const leaf = manager.getLeafId();
        const model = ctx.model;
        // The read-only extension interface exposes the entries, but only SessionManager has a count.
        const snapshot =
            manager instanceof SessionManager ? manager.getEntryCount() : manager.getEntries();
        const count = typeof snapshot === "number" ? snapshot : snapshot.length;
        const previous = this.stats;
        // Branching back can leave the same leaf with more billable entries on other branches.
        if (
            leaf !== null &&
            previous &&
            previous.sessionId === sessionId &&
            previous.leaf === leaf &&
            previous.count === count &&
            previous.model === model
        )
            return previous;
        this.stats = {
            sessionId,
            leaf,
            count,
            model,
            usage: summarizeUsage(typeof snapshot === "number" ? manager.getEntries() : snapshot),
            contextUsage: ctx.getContextUsage(),
        };
        return this.stats;
    }

    /** Settings files are read once per session context, not per frame. */
    private collectAutoCompact(ctx: ExtensionContext): boolean {
        if (this.autoCompact?.ctx !== ctx) {
            this.autoCompact = { ctx, value: this.readAutoCompact(ctx) };
        }
        return this.autoCompact.value;
    }
}

const MAX_SPEED_VALUE_WIDTH = 6;

function formatTokenSpeed(rate: number | undefined): string | undefined {
    if (rate === undefined || !Number.isFinite(rate) || rate <= 0) return undefined;
    if (rate < 0.1) return "<0.1";
    for (const decimals of [1, 0]) {
        const text = rate.toFixed(decimals);
        if (text.length <= MAX_SPEED_VALUE_WIDTH) return text;
    }
    return rate.toExponential(0);
}

/** Drop optional segments whole before spending any of the model's own columns. */
export function modelSegmentVariants(status: DockStatus, theme: Theme): string[] {
    const model = status.model;
    const name = model?.id ?? "no-model";
    const thinking = model?.thinking ? theme.fg("dim", ` · ${model.thinking}`) : "";
    const bare = name + thinking;
    const withProvider =
        status.showProvider && model ? theme.fg("dim", `(${model.provider}) `) + bare : bare;
    if (!model) return [bare];
    const value = formatTokenSpeed(status.tokenSpeed.tokensPerSecond);
    if (value === undefined) return [...new Set([withProvider, bare])];
    const speed = theme.fg(status.tokenSpeed.generating ? "accent" : "dim", ` · ${value} tok/s`);
    return [...new Set([withProvider + speed, bare + speed, withProvider, bare])];
}

export function renderModelSegment(status: DockStatus, theme: Theme, width: number): string {
    const variants = modelSegmentVariants(status, theme);
    return (
        variants.find((text) => visibleWidth(text) <= width) ??
        truncateToWidth(variants.at(-1)!, width)
    );
}

/**
 * Left-aligned, so a label stays one column after its bar and a growing number spends only the
 * padding behind it.
 */
function padEnd(text: string, width: number): string {
    const gap = width - visibleWidth(text);
    return gap >= 0 ? text + " ".repeat(gap) : truncateToWidth(text, width);
}

/** Right-aligned, for the numerator of a fraction, so its slash never moves. */
function padStart(text: string, width: number): string {
    const gap = width - visibleWidth(text);
    return gap >= 0 ? " ".repeat(gap) + text : truncateToWidth(text, width);
}

const CONTEXT_JOINER = " · ";
const CONTEXT_WIDTH = COUNT_WIDTH + 1 + COUNT_WIDTH + visibleWidth(CONTEXT_JOINER) + PERCENT_WIDTH;

/**
 * Tokens in use over the window, then the share. Turns warning/error at the same thresholds as Pi's
 * own footer. The window is constant for a model, so only the used count and share need room to grow.
 */
export function renderContextCell(status: DockStatus, theme: Theme): string {
    const { tokens, percent, window } = status.context;
    const used = padStart(tokens === null ? "?" : formatTokens(tokens), COUNT_WIDTH);
    const share = percent === null ? "?" : formatPercent(percent);
    return theme.fg(
        (percent ?? 0) > 90 ? "error" : (percent ?? 0) > 70 ? "warning" : "muted",
        padEnd(`${used}/${formatTokens(window)}${CONTEXT_JOINER}${share}`, CONTEXT_WIDTH),
    );
}

interface StatSlot {
    /** Higher survives longer when the row is too narrow. */
    keep: number;
    /** Columns reserved for the slot with every part present, whatever the values are. */
    width: number;
    /** A slot without data keeps its columns but draws neither its bar nor any text. */
    hasData(status: DockStatus): boolean;
    render(status: DockStatus, theme: Theme): string;
}

/**
 * Each counter keeps its own columns, so one that is still zero is blank rather than absent and the
 * counter after it never moves.
 */
function counters(theme: Theme, ...parts: [label: string, count: number][]): string {
    return parts
        .map(([label, count]) =>
            padEnd(
                count > 0 ? theme.fg("muted", label + formatTokens(count)) : "",
                1 + COUNT_WIDTH,
            ),
        )
        .join(" ");
}

/** A single counter with a slot to itself, drawn only once it is above zero. */
function counterSlot(keep: number, label: string, count: (usage: DockUsage) => number): StatSlot {
    return {
        keep,
        width: 1 + COUNT_WIDTH,
        hasData: ({ usage }) => count(usage) > 0,
        render: ({ usage }, theme) => theme.fg("muted", label + formatTokens(count(usage))),
    };
}

/**
 * Which slots exist depends on the session, never on the numbers: auto-compaction is a setting
 * read once per session, so (auto) only claims its columns when it will be shown. Whether a slot
 * is drawn is a separate question, answered by `hasData`.
 *
 * Slots run from the one most likely to stay empty to the ones always drawn, so blank slots gather
 * on the left, where they read as part of the gap after the directory, not as a hole between numbers.
 * `keep` orders the drop independently: the counters and cost give way first, while the hit rate
 * stays until only context and (auto) share the row.
 */
function statSlots(status: DockStatus): StatSlot[] {
    const slots: StatSlot[] = [
        // Cache writes come first: many providers never report them, and their slot then stays blank.
        counterSlot(1, "W", (usage) => usage.cacheWrite),
        counterSlot(2, "R", (usage) => usage.cacheRead),
        {
            keep: 5,
            width: 3 + PERCENT_WIDTH,
            // A provider that reports no cache traffic has no hit rate worth quoting.
            hasData: ({ usage }) =>
                (usage.cacheRead > 0 || usage.cacheWrite > 0) && usage.cacheHitRate !== undefined,
            render: ({ usage }, theme) =>
                theme.fg("muted", `CH ${formatPercent(usage.cacheHitRate ?? 0)}`),
        },
        {
            keep: 3,
            width: 2 * (1 + COUNT_WIDTH) + 1,
            hasData: ({ usage }) => usage.input > 0 || usage.output > 0,
            render: ({ usage }, theme) => counters(theme, ["↑", usage.input], ["↓", usage.output]),
        },
        {
            keep: 4,
            width: COST_WIDTH + (status.billing ? visibleWidth(" (payg)") : 0),
            hasData: ({ usage, billing }) => usage.cost > 0 || !!billing,
            render: renderCost,
        },
        {
            keep: 7,
            width: CONTEXT_WIDTH,
            hasData: () => true,
            render: (current, theme) => renderContextCell(current, theme),
        },
    ];
    if (status.autoCompact) {
        slots.push({
            keep: 6,
            width: 6,
            hasData: () => true,
            render: (_current, theme) => theme.fg("dim", "(auto)"),
        });
    }
    return slots;
}

/** Every slot spends one separator, before it: the first one divides the statistics from the directory. */
function slotsWidth(slots: readonly StatSlot[]): number {
    return slots.reduce((sum, slot) => sum + SEPARATOR_WIDTH + slot.width, 0);
}

/**
 * Drops the least important slots until the rest fit. Only the reserved widths are compared, so
 * the same terminal width always yields the same slots, whatever the numbers currently say.
 */
function fitSlots(slots: StatSlot[], budget: number): StatSlot[] {
    const kept = [...slots];
    while (kept.length > 1 && slotsWidth(kept) > budget) {
        const weakest = kept.reduce((low, slot) => (slot.keep < low.keep ? slot : low));
        kept.splice(kept.indexOf(weakest), 1);
    }
    return kept;
}

/** The full path first, then fewer leading segments, down to the folder that names the project. */
function pathVariants(path: string): string[] {
    const segments = path.split(sep);
    const variants = [path];
    for (let count = segments.length - 1; count >= 1; count--) {
        const candidate = `…${sep}${segments.slice(-count).join(sep)}`;
        if (visibleWidth(candidate) < visibleWidth(variants.at(-1)!)) variants.push(candidate);
    }
    return variants;
}

interface WorkspaceText {
    folder: string;
    branch: string;
    session: string;
}

function branchOnly(status: DockStatus): WorkspaceText | undefined {
    return status.branch
        ? { folder: "", branch: ` ${BRANCH_ICON} (${status.branch})`, session: "" }
        : undefined;
}

/**
 * The directory side of the info row, richest first. Leading path segments go first, then the
 * session name, then the project folder; the branch stays as long as anything is drawn.
 */
function workspaceVariants(status: DockStatus): WorkspaceText[] {
    const branch = status.branch ? `  ${BRANCH_ICON} (${status.branch})` : "";
    const session = status.sessionName ? ` · ${status.sessionName}` : "";
    const folders = pathVariants(status.cwd).map((path) => ` ${FOLDER_ICON}  ${path}`);
    const variants = folders.map((folder) => ({ folder, branch, session: "" }));
    if (session) variants.unshift(...folders.map((folder) => ({ folder, branch, session })));
    const bare = branchOnly(status);
    if (bare) variants.push(bare);
    return variants;
}

function workspaceWidth(text: WorkspaceText): number {
    return visibleWidth(text.folder + text.branch + text.session);
}

export interface InfoRowParts {
    workspace: boolean;
    usage: boolean;
}

/**
 * The most the project folder and branch claim before any statistic is placed. Past it only the
 * branch is reserved, so a long branch name costs the folder, not a statistic.
 */
const MAX_WORKSPACE_RESERVE = 40;

/**
 * Room kept for the project folder and branch; the leading path segments and the session name
 * only use what the statistics leave. Neither the folder nor the branch changes with the numbers,
 * so a counter appears or vanishes only when the terminal width or the branch changes.
 */
function workspaceReserve(status: DockStatus): number {
    const variants = workspaceVariants(status);
    const project = variants.findLast((text) => text.folder !== "")!;
    const bare = branchOnly(status);
    return Math.min(
        workspaceWidth(project),
        Math.max(MAX_WORKSPACE_RESERVE, bare ? workspaceWidth(bare) : 0),
    );
}

function reserveSlots(status: DockStatus, width: number, workspace: boolean): StatSlot[] {
    return fitSlots(statSlots(status), width - (workspace ? workspaceReserve(status) : 0));
}

/**
 * Where the info row draws the bar before each reserved slot, counted in columns from the right
 * edge, leftmost first. The dock row reuses one for its model divider so both rows share a bar.
 */
export function statColumns(status: DockStatus, width: number, workspace: boolean): number[] {
    const slots = reserveSlots(status, width, workspace);
    return slots.map((_slot, index) => slotsWidth(slots.slice(index)));
}

/**
 * Working directory and branch on the left, usage statistics on a grid of reserved slots against
 * the right edge. The grid follows from the terminal width, project folder and branch, and every
 * slot keeps its columns whether or not it has data, so arriving or changing numbers never move a
 * bar or a label.
 */
export function renderInfoRow(
    status: DockStatus,
    width: number,
    theme: Theme,
    parts: InfoRowParts = { workspace: true, usage: true },
): string {
    const reserved = parts.usage ? reserveSlots(status, width, parts.workspace) : [];
    const reservedWidth = slotsWidth(reserved);
    const firstDrawn = reserved.findIndex((slot) => slot.hasData(status));
    const grid = reserved
        .map((slot, index) => {
            if (!slot.hasData(status)) return " ".repeat(SEPARATOR_WIDTH + slot.width);
            // With no directory beside it, the leftmost bar would divide the statistics from nothing.
            const bar =
                index === firstDrawn && !parts.workspace
                    ? " ".repeat(SEPARATOR_WIDTH)
                    : theme.fg("borderMuted", CELL_SEPARATOR);
            return bar + padEnd(slot.render(status, theme), slot.width);
        })
        .join("");
    // Only the context slot is left once even it overflows; its blank leading columns give way first.
    const right =
        firstDrawn < 0
            ? ""
            : visibleWidth(grid) > width
              ? truncateToWidth(grid.trimStart(), width)
              : grid;

    let left = "";
    if (parts.workspace) {
        // Fitted against the whole grid, not the drawn slots, so the directory does not move either.
        const room = width - reservedWidth;
        const text = workspaceVariants(status).find((variant) => workspaceWidth(variant) <= room);
        if (text) {
            left =
                (text.folder && theme.fg("muted", text.folder)) +
                (text.branch && theme.fg("text", text.branch)) +
                (text.session && theme.fg("dim", text.session));
        }
    }
    return left + " ".repeat(Math.max(0, width - visibleWidth(left) - visibleWidth(right))) + right;
}

/** The two sides of the composer frame's bottom border, each already spaced for embedding. */
export interface BorderInfoParts {
    left: string;
    right: string;
}

/** Sharing statistics with the workspace means the middot, not the wide bar of a standalone row. */
const BORDER_JOINER = " · ";

interface BorderStat {
    /** Higher survives longer when the border is narrow. */
    keep: number;
    text: string;
}

/**
 * The same statistics as the info row, richest first in display order. Context use stays longest,
 * then (auto), the hit rate, the cost and the token counters; the silence of an unused cache goes first.
 */
function borderStats(status: DockStatus, theme: Theme): BorderStat[] {
    const { usage, context } = status;
    const stats: BorderStat[] = [];
    if (usage.cacheWrite > 0)
        stats.push({ keep: 1, text: theme.fg("muted", "W" + formatTokens(usage.cacheWrite)) });
    if (usage.cacheRead > 0)
        stats.push({ keep: 2, text: theme.fg("muted", "R" + formatTokens(usage.cacheRead)) });
    if ((usage.cacheRead > 0 || usage.cacheWrite > 0) && usage.cacheHitRate !== undefined)
        stats.push({ keep: 6, text: theme.fg("muted", `CH ${formatPercent(usage.cacheHitRate)}`) });
    if (usage.input > 0 || usage.output > 0)
        stats.push({
            keep: 4,
            text: theme.fg("muted", `↑${formatTokens(usage.input)} ↓${formatTokens(usage.output)}`),
        });
    if (usage.cost > 0 || status.billing) stats.push({ keep: 5, text: renderCost(status, theme) });
    const { tokens, percent, window } = context;
    stats.push({
        keep: 9,
        text: theme.fg(
            (percent ?? 0) > 90 ? "error" : (percent ?? 0) > 70 ? "warning" : "muted",
            `${tokens === null ? "?" : formatTokens(tokens)}/${formatTokens(window)}${BORDER_JOINER}${percent === null ? "?" : formatPercent(percent)}`,
        ),
    });
    if (status.autoCompact) stats.push({ keep: 8, text: theme.fg("dim", "(auto)") });
    return stats;
}

function joinBorderStats(stats: readonly BorderStat[], theme: Theme): string {
    return stats.length
        ? ` ${stats.map((stat) => stat.text).join(theme.fg("dim", BORDER_JOINER))} `
        : "";
}

/** Drops the weakest statistic until the rest fit, the way the info row drops whole slots. */
function fitBorderStats(stats: BorderStat[], budget: number, theme: Theme): string {
    const kept = [...stats];
    while (kept.length > 0 && visibleWidth(joinBorderStats(kept, theme)) > budget) {
        const weakest = kept.reduce((low, stat) => (stat.keep < low.keep ? stat : low));
        kept.splice(kept.indexOf(weakest), 1);
    }
    return joinBorderStats(kept, theme);
}

/** Folder, branch and session keep the row's colours, trimmed to one space on each side. */
function borderWorkspace(status: DockStatus, theme: Theme, budget: number): string {
    const text = workspaceVariants(status).find((variant) => {
        const trimmed = (variant.folder + variant.branch + variant.session).trim();
        return visibleWidth(trimmed) + 2 <= budget;
    });
    if (!text) return "";
    // Strip leading padding before styling so ANSI escapes never defeat trimming.
    const folder = text.folder.trimStart();
    const branch = folder ? text.branch : text.branch.trimStart();
    const styled =
        (folder && theme.fg("muted", folder)) +
        (branch && theme.fg("text", branch)) +
        (text.session && theme.fg("dim", text.session));
    return ` ${styled} `;
}

/**
 * Directory on the left, usage on the right, sized for the composer's bottom border: middot
 * separators replace the info row's fixed columns, so both sides contract instead of overlapping.
 * The row needs one dash between them, and nothing is returned once even that cannot fit.
 */
export function renderBorderInfoParts(
    status: DockStatus,
    maxTotalWidth: number,
    theme: Theme,
    parts: InfoRowParts,
): BorderInfoParts | undefined {
    const room = maxTotalWidth - 1;
    const stats = parts.usage ? borderStats(status, theme) : [];
    // Context use is the last statistic to go, so only its columns are reserved for the right side.
    const essential = stats.reduce<BorderStat | undefined>(
        (best, stat) => (best === undefined || stat.keep > best.keep ? stat : best),
        undefined,
    );
    const reserve = essential ? visibleWidth(joinBorderStats([essential], theme)) : 0;
    let left = parts.workspace ? borderWorkspace(status, theme, Math.max(0, room - reserve)) : "";
    let right = fitBorderStats(stats, room - visibleWidth(left), theme);
    if (parts.usage && stats.length > 0 && !right && left) {
        // The statistics outrank the directory, so a directory that crowds them out gives way.
        left = "";
        right = fitBorderStats(stats, room, theme);
    }
    if (!left && !right) return undefined;
    return { left, right };
}

/**
 * Statuses set through `ctx.ui.setStatus()` lived in Pi's footer, so the dock keeps showing them.
 * A status that does not fit is dropped whole, last first, and a `+N` count stands in for it.
 */
export function renderStatusRow(
    statuses: readonly string[],
    width: number,
    theme: Theme,
): string | undefined {
    if (statuses.length === 0) return undefined;
    for (let shown = statuses.length; shown >= 0; shown--) {
        const hidden = statuses.length - shown;
        const parts = statuses.slice(0, shown);
        if (hidden > 0) parts.push(theme.fg("dim", `+${hidden}`));
        const row = ` ${parts.join(" ")}`;
        if (visibleWidth(row) <= width) return row;
    }
    return "";
}
