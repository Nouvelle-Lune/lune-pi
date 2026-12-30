import { posix, win32 } from "node:path";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { hyperlink, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { config } from "../config/config.ts";
import type { LuneActivityTold } from "@lune_99/pi-lune-extensions-core/theme";
import {
    inkText,
    meta,
    SEPARATOR,
    stageNode,
    stageText,
    THINKING_MARK,
    type Stage,
} from "../ui/style.ts";
import type { CallStatus } from "./tool/activity.ts";
import { attentionCounts } from "./tool/presentation.ts";
import { fitSummary, singleLine, toolSummary } from "./tool/summary.ts";

const ELLIPSIS = "…";

/** Narrative mode tells the work between the assistant's prose as a few ledger rows. */
export const narrative = () => config.mode === "narrative";

/**
 * Edits keep their own card in a narrative transcript, so a change is never folded away. Each
 * card heads with its verb, such as `Update(src/a.ts)`.
 */
const FILE_EDITS = new Map([
    ["edit", "Update"],
    ["write", "Write"],
]);
export const isFileEdit = (name: string) => FILE_EDITS.has(name);
export const fileEditVerb = (name: string) => FILE_EDITS.get(name) ?? name;

/** A change's heading on the spine, such as ` ● Update(src/a.ts)`; the path gives way within `width`. */
export function changeTitle(
    theme: Theme,
    change: { status: CallStatus; verb: string; stage: Stage; path: string; href?: string },
    width: number,
): string {
    const head = ` ${stageNode(theme, change.status, change.stage)} ${theme.bold(
        stageText(theme, change.stage, change.verb),
    )}`;
    const path = fitSummary(change.path, width - visibleWidth(head) - visibleWidth("()"), 0);
    return `${head}${theme.fg("muted", "(")}${theme.fg(
        "text",
        change.href ? hyperlink(path, change.href) : path,
    )}${theme.fg("muted", ")")}`;
}
const lineCount = (theme: Theme, count: number) =>
    `${theme.bold(inkText(theme, String(count)))} ${theme.fg("text", count === 1 ? "line" : "lines")}`;
/** What an edit changed, such as `Added 3 lines, removed 1 line`; empty when nothing did. */
export function changeCounts(theme: Theme, added: number, removed: number): string {
    return (
        [
            ["Added", "added", added],
            ["Removed", "removed", removed],
        ] as const
    )
        .filter(([, , count]) => count > 0)
        .map(
            ([first, later, count], index) =>
                `${theme.fg("text", index === 0 ? first : later)} ${lineCount(theme, count)}`,
        )
        .join(theme.fg("text", ", "));
}
/** A file a change row names, linked when its path resolves. */
const fileLink = (theme: Theme, path: string, href?: string) =>
    theme.fg("accent", href ? hyperlink(path, href) : path);
/** What a write did, such as `Wrote 9 lines to src/a.ts`. */
export function writeCount(theme: Theme, written: number, path: string, href?: string): string {
    return `${theme.fg("text", "Wrote")} ${lineCount(theme, written)} ${theme.fg(
        "text",
        "to",
    )} ${fileLink(theme, path, href)}`;
}
/**
 * A change named by its file, for a heading that names several: `Added 3 lines in src/a.ts`, or
 * `Updated src/a.ts` when its counts are unknown.
 */
export function changeIn(
    theme: Theme,
    name: string,
    told: string,
    path: string,
    href?: string,
): string {
    const file = fileLink(theme, path, href);
    return told
        ? `${told} ${theme.fg("text", "in")} ${file}`
        : `${theme.fg("text", phrase(name).done)} ${file}`;
}
/** What a run of changes names in its heading's parentheses once it spans several files. */
export const changeFiles = (files: number) => `${files} files`;

/** Pi prints a notice under a reply cut off by its length, or stopped or failed before any call. */
export function stopNotice(message: AssistantMessage): boolean {
    if (message.stopReason === "length") return true;
    if (message.content.some((block) => block.type === "toolCall")) return false;
    return message.stopReason === "aborted" || message.stopReason === "error";
}

/** A message that only thinks and calls tools says nothing, so a narrative stretch runs on through it. */
export function wordless(message: AssistantMessage | undefined): boolean {
    if (!message) return true;
    return (
        !stopNotice(message) &&
        !message.content.some((block) => block.type === "text" && !!block.text.trim())
    );
}

/** Calls that steer the work rather than do any, which a row of their own sets off. */
export type Sign = "skill" | "memory";
/** A kind of call as a digest names it: its verb in both tenses and its noun in both numbers. */
export interface Phrase {
    readonly done: string;
    readonly live: string;
    readonly one: string;
    readonly many: string;
    /** Names no noun to count, such as a notice's title told in place of a verb. */
    readonly bare?: boolean;
    /** Counts what its calls name rather than the calls, so one file read twice is one file. */
    readonly distinct?: boolean;
    /** The phrase for calls of several kinds about one thing, such as a shell started and checked. */
    readonly thread?: Phrase;
    /** The stage all of a thread's calls share, whatever each of them does. */
    readonly stage?: Stage;
    /** Sets what it is about to work, so that is under way until a later call or notice reports. */
    readonly begins?: boolean;
    readonly sign?: Sign;
}
const words = (done: string, live: string, one: string, many = `${one}s`): Phrase => ({
    done,
    live,
    one,
    many,
});
export const CALLS: Phrase = words("Called", "Calling", "tool");
const COMMANDS = words("Ran", "Running", "command");
const PATTERNS = words("Searched", "Searching", "pattern");
const QUERIES = words("Searched", "Searching", "web query", "web queries");
const AGENT: Phrase = { ...words("Worked with", "Working with", "agent"), stage: "agent" };
const SHELL: Phrase = { ...words("Ran", "Running", "shell"), stage: "run" };
const THREADS: readonly Phrase[] = [AGENT, SHELL];
const AGENTS = (done: string, live: string): Phrase => ({
    ...words(done, live, AGENT.one),
    thread: AGENT,
});
const SHELLS = (done: string, live: string): Phrase => ({
    ...words(done, live, SHELL.one),
    thread: SHELL,
});
const THINGS = (...told: Parameters<typeof words>): Phrase => ({
    ...words(...told),
    distinct: true,
});
/** A read that loads a skill, which its row tells apart from the files read. */
export const SKILLS: Phrase = { ...THINGS("Loaded", "Loading", "skill"), sign: "skill" };
const MEMORY = (done: string, live: string): Phrase => ({
    ...words(done, live, "memory", "memories"),
    sign: "memory",
});
/** Calls that use Lune Memory, told apart from other commands and reads while it is loaded. */
export const MEMORIES = {
    searched: MEMORY("Searched", "Searching"),
    read: MEMORY("Read", "Reading"),
    saved: MEMORY("Saved", "Saving"),
    updated: MEMORY("Updated", "Updating"),
    retracted: MEMORY("Retracted", "Retracting"),
    located: MEMORY("Located", "Locating"),
} as const;
const QUESTIONS = (done: string, live: string) => words(done, live, "question");
const NOTES = (done: string, live: string) => words(done, live, "memory note");
/** A bash call that leaves its command running starts a shell rather than running a command. */
const BACKGROUND: Phrase = { ...SHELLS("Started", "Starting"), begins: true };
// Keyed by base name, so namespaced calls such as `fs.read` read the same as built-in tools.
const PHRASES = new Map<string, Phrase>([
    ["read", THINGS("Read", "Reading", "file")],
    // A narrative edit keeps its own card; these name the edits a script such as codemode ran.
    ["edit", THINGS("Updated", "Updating", "file")],
    ["write", THINGS("Wrote", "Writing", "file")],
    ["codemode", words("Ran", "Running", "script")],
    ["grep", PATTERNS],
    ["find", PATTERNS],
    ["ls", THINGS("Listed", "Listing", "directory", "directories")],
    ["web_search", QUERIES],
    ["brave_web_search", QUERIES],
    ["tool_search", words("Searched", "Searching", "tool query", "tool queries")],
    ["bash", COMMANDS],
    ["powershell", COMMANDS],
    ["background_shell", SHELLS("Checked", "Checking")],
    ["kill_background_shell", SHELLS("Stopped", "Stopping")],
    ["subagent_start", { ...AGENTS("Started", "Starting"), begins: true }],
    ["subagent_send", { ...AGENTS("Messaged", "Messaging"), begins: true }],
    ["subagent_status", AGENTS("Checked", "Checking")],
    ["subagent_stop", AGENTS("Stopped", "Stopping")],
    ["subagent_archive", AGENTS("Archived", "Archiving")],
    ["ask_user_questions", QUESTIONS("Asked", "Asking")],
    ["withdraw_user_questions", QUESTIONS("Withdrew", "Withdrawing")],
    ["note_write", NOTES("Saved", "Saving")],
    ["note_update", NOTES("Updated", "Updating")],
    ["note_retract", NOTES("Retracted", "Retracting")],
    ["memory_location", words("Located", "Locating", "memory folder")],
]);
export const baseName = (name: string) => name.slice(name.lastIndexOf(".") + 1);
/** The phrase that names a call; `background` marks a shell call that keeps its command running. */
export function phrase(name: string, background = false): Phrase {
    const base = baseName(name);
    if (background && COMMANDS === PHRASES.get(base)) return BACKGROUND;
    return PHRASES.get(base) ?? CALLS;
}

/** The phrase a notice's owner tells it by, on the thread of the calls about the same thing. */
export function toldPhrase({ verb, live = verb, one, many }: LuneActivityTold): Phrase {
    return {
        ...words(verb, live, one, many),
        thread: THREADS.find((thread) => thread.one === one),
    };
}

/**
 * A change still under way, such as `Updating…`, hung under the card it goes on from; one in a run
 * across several files names its own, such as `Updating src/a.ts…`.
 */
export function changeUnderWay(theme: Theme, name: string, path?: string): string {
    return theme.fg("dim", `${phrase(name).live}${path ? ` ${path}` : ""}${ELLIPSIS}`);
}

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;
/** A path inside a sentence, as a word ends there or the sentence goes on after it. */
const pathAt = (path: string) => `${path.replace(REGEX_SPECIAL, "\\$&")}(?=[.,;:]?(?:\\s|$))`;
/**
 * A change's error without the path its heading already names, so Pi's `Could not find edits[2]
 * in /abs/a.ts.` reads `Could not find edits[2].`; any other mention of it reads as the heading does.
 */
export function changeError(error: string, args: Record<string, unknown>, cwd?: string): string {
    const raw = singleLine(args.path ?? args.file_path);
    if (!raw) return error;
    const api = posix.isAbsolute(raw) ? posix : win32.isAbsolute(raw) ? win32 : undefined;
    const absolute = api ? raw : cwd ? posix.resolve(cwd, raw) : raw;
    const shown = toolSummary("edit", { path: raw }, cwd);
    let told = error;
    for (const path of [...new Set([absolute, raw])].sort((a, b) => b.length - a.length)) {
        told = told
            .replace(new RegExp(`\\s+(?:in|to|of|at)\\s+${pathAt(path)}`, "g"), "")
            .replace(new RegExp(`:\\s*${pathAt(path)}`, "g"), "")
            .replaceAll(path, shown);
    }
    return told;
}

export interface DigestCall {
    name: string;
    status: CallStatus;
}

/**
 * One clause per kind of call and tense, in the order the calls came: settled calls in the past
 * tense and running calls in the progressive, such as `Read 3 files, running 1 command`.
 */
export function digestClauses(theme: Theme, calls: readonly DigestCall[]): string {
    const clauses: { phrase: Phrase; live: boolean; count: number }[] = [];
    for (const call of calls) {
        const kind = phrase(call.name);
        const live = call.status === "running";
        const clause = clauses.find((entry) => entry.phrase === kind && entry.live === live);
        if (clause) clause.count++;
        else clauses.push({ phrase: kind, live, count: 1 });
    }
    return clauses
        .map(({ phrase: kind, live, count }, index) => {
            const verb = live ? kind.live : kind.done;
            const noun = count === 1 ? kind.one : kind.many;
            return `${theme.fg("muted", `${index ? verb.toLowerCase() : verb} `)}${theme.bold(
                inkText(theme, String(count)),
            )}${theme.fg("muted", ` ${noun}`)}`;
        })
        .join(theme.fg("muted", ", "));
}

/**
 * The digest of a tool round. A live round names the call it is waiting on; outcomes that need
 * attention trail it, while running calls already show in the verb's tense. Within `width` the
 * attention counts outlast the clauses, and the clauses outlast the call being waited on.
 */
export function digestLine(
    theme: Theme,
    calls: readonly DigestCall[],
    current?: string,
    width = Number.POSITIVE_INFINITY,
): string {
    const separator = theme.fg("dim", SEPARATOR);
    const attention = meta(
        theme,
        attentionCounts(
            theme,
            calls.map(({ status }) => status).filter((status) => status !== "running"),
        ),
    );
    const tail = attention ? `${separator}${attention}` : "";
    const room = Math.max(0, width - visibleWidth(tail));
    const clauses = digestClauses(theme, calls);
    // Parts cut down to their ellipsis say nothing, so they give way entirely.
    const story =
        visibleWidth(clauses) <= room
            ? clauses
            : room > visibleWidth(ELLIPSIS)
              ? truncateToWidth(clauses, room, ELLIPSIS)
              : "";
    if (!story) return attention;
    const spare = room - visibleWidth(story) - visibleWidth(separator);
    const waiting =
        current && spare > visibleWidth(ELLIPSIS)
            ? `${separator}${theme.fg("muted", truncateToWidth(current, spare, ELLIPSIS))}`
            : "";
    return `${story}${waiting}${tail}`;
}

/** A narrative thought's still mark: `✻ Thought` once it settles, `✻ Thinking` while it runs. */
export function thoughtMark(theme: Theme, running = false): string {
    return `${theme.fg("dim", THINKING_MARK)} ${stageText(theme, "thinking", running ? "Thinking" : "Thought")}`;
}

/**
 * A settled thought reads as past narration, such as `✻ Thought for 12.4s (Find the timing)`. A
 * heading with another mark passes it, such as a turn's first thought still streaming to read
 * `✻ Thinking (Find the timing)`. What it was about gives way first when the row has no room.
 */
export function thoughtHeading(
    theme: Theme,
    elapsedMs?: number,
    about?: string,
    width = Number.POSITIVE_INFINITY,
    mark = thoughtMark(theme),
): string {
    const heading = elapsedMs
        ? `${mark} ${theme.fg("muted", `for ${formatSeconds(elapsedMs)}`)}`
        : mark;
    const room = width - visibleWidth(heading) - visibleWidth(" ()");
    const subject = about ? fitSummary(about, room, 0) : "";
    return subject && subject !== ELLIPSIS
        ? `${heading} ${theme.fg("muted", `(${subject})`)}`
        : heading;
}

/**
 * A live thought reads `✶ Thinking · Find the timing · 3.2s`, where `heading` is its animated
 * mark and word; it names its subject and time once it has them.
 */
export function liveThought(
    theme: Theme,
    heading: string,
    title?: string,
    elapsedMs?: number,
): string {
    return [
        heading,
        title ? theme.fg("thinkingText", title) : "",
        elapsedMs ? theme.fg("dim", formatSeconds(elapsedMs)) : "",
    ]
        .filter(Boolean)
        .join(theme.fg("dim", SEPARATOR));
}

/** A thought's first line with text, without its Markdown marks; its heading cuts it to fit. */
export function firstLine(text: string): string {
    const plain = text.replace(/\*\*|__|`|^#+[ \t]*/gm, "");
    return singleLine(plain.split(/\r?\n/).find((line) => line.trim()) ?? "");
}

const SECOND_MS = 1000;
const TENTHS = 10;
const MINUTE_S = 60;
const HOUR_M = 60;
/** A time as `12.4s` under a minute, then `6m 44s`, then `1h 12m`. */
export function formatSeconds(milliseconds: number): string {
    const tenths = Math.round(milliseconds / (SECOND_MS / TENTHS));
    if (tenths < MINUTE_S * TENTHS) return `${(tenths / TENTHS).toFixed(1)}s`;
    const seconds = Math.floor(tenths / TENTHS);
    const minutes = Math.floor(seconds / MINUTE_S);
    if (minutes < HOUR_M) return `${minutes}m ${seconds % MINUTE_S}s`;
    return `${Math.floor(minutes / HOUR_M)}h ${minutes % HOUR_M}m`;
}
