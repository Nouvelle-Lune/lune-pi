import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { config } from "../config/config.ts";
import { inkText, meta, SEPARATOR, stageText, THINKING_MARK } from "../ui/style.ts";
import type { CallStatus } from "./tool/activity.ts";
import { attentionCounts } from "./tool/presentation.ts";

const ELLIPSIS = "…";

/** Narrative mode tells each tool round as one digest line between the assistant's prose. */
export const narrative = () => config.mode === "narrative";

/** Edits keep their own card in a narrative transcript, so a change is never folded away. */
const FILE_EDITS = new Set(["edit", "write"]);
export const isFileEdit = (name: string) => FILE_EDITS.has(name);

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

/** A kind of call as a digest names it: its verb in both tenses and its noun in both numbers. */
interface Phrase {
    readonly done: string;
    readonly live: string;
    readonly one: string;
    readonly many: string;
}
const CALLS: Phrase = { done: "Called", live: "Calling", one: "tool", many: "tools" };
const COMMANDS: Phrase = { done: "Ran", live: "Running", one: "command", many: "commands" };
const PATTERNS: Phrase = { done: "Searched", live: "Searching", one: "pattern", many: "patterns" };
const QUERIES: Phrase = {
    done: "Searched",
    live: "Searching",
    one: "web query",
    many: "web queries",
};
// Keyed by base name, so namespaced calls such as `fs.read` read the same as built-in tools.
const PHRASES = new Map<string, Phrase>([
    ["read", { done: "Read", live: "Reading", one: "file", many: "files" }],
    ["grep", PATTERNS],
    ["find", PATTERNS],
    ["ls", { done: "Listed", live: "Listing", one: "directory", many: "directories" }],
    ["web_search", QUERIES],
    ["brave_web_search", QUERIES],
    ["bash", COMMANDS],
    ["powershell", COMMANDS],
    ["background_shell", COMMANDS],
]);
const phrase = (name: string) => PHRASES.get(name.slice(name.lastIndexOf(".") + 1)) ?? CALLS;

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

/** A settled thought reads as past narration, such as `✻ Thought for 12.4s`. */
export function thoughtHeading(theme: Theme, elapsedMs?: number): string {
    const heading = `${theme.fg("dim", THINKING_MARK)} ${stageText(theme, "thinking", "Thought")}`;
    return elapsedMs
        ? `${heading} ${theme.fg("muted", `for ${formatSeconds(elapsedMs)}`)}`
        : heading;
}

export function formatSeconds(milliseconds: number): string {
    return `${(milliseconds / 1000).toFixed(1)}s`;
}
