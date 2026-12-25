import { basename } from "node:path";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import type { LocalSession } from "./session.ts";

// pi-tui's completion separators (whitespace or CJK punctuation) and token boundary; neither is
// exported.
const CJK_PUNCTUATION =
    "(?:(?=\\p{Punctuation})[\\p{Script_Extensions=Han}\\p{Script_Extensions=Hiragana}\\p{Script_Extensions=Katakana}\\p{Script_Extensions=Hangul}\\p{Script_Extensions=Bopomofo}]|[，．：；！？（）［］｛｝“”‘’…—])";
export const SEPARATOR = `(?:\\s|${CJK_PUNCTUATION})`;
export const TOKEN_BOUNDARY = `(?:^|${SEPARATOR})[([{<\`"']*`;

/** Core's folder for reference copies, under the system's temporary directory. */
export const REFERENCE_DIRECTORY = "pi-lune-session-refs";

/** More than a row can show, and enough of a request to recognize it. */
const REQUEST_CHARACTERS = 200;
/** The newest request is often `commit to dev`; one this many columns wide says what it is about. */
const TELLING_COLUMNS = 24;
/** Only this much of a long prompt can still reach a row. */
const PROMPT_CHARACTERS = 20_000;
const OPENING_TAG = /<([a-z][\w-]*)(?:\s[^<>]*)?>/giu;
const TAG = /<\/?[a-z][^<>]*>/giu;
const COMMAND_ARGUMENTS = /<command-args>([\s\S]*?)<\/command-args>/u;
const IMAGE_PLACEHOLDER = /\[(?:Image|Pasted text) #\d+[^\]]*\]/gu;
const INTERRUPTION = /\[Request interrupted by user[^\]]*\]/gu;
/**
 * An absolute path of two or more parts, so `/goal` is not one. macOS folders such as
 * `Application Support` hold a space, which counts only inside a part that a `/` ends.
 */
const ABSOLUTE_PATH = /(?<![\w.:/~-])@?~?(?:\/[^\s/"'`]+(?: [^\s/"'`]+){0,2}(?=\/))+\/[^\s/"'`]*/gu;
const IMAGE_NAME = /^.*\.(?:png|jpe?g|gif|webp|heic)/iu;

/** Session text is untrusted: drop terminal sequences and control characters. */
export function cleanBody(text: string): string {
    return stripTerminalSequences(text)
        .replace(/[\p{Cc}\p{Cf}]/gu, (character) =>
            character === "\n" || character === "\t" ? character : " ",
        )
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

export function cleanLine(text: string): string {
    return cleanBody(text).replace(/\s+/gu, " ");
}

/** Truncate by code point so CJK text and emoji are never split. */
export function clip(text: string, limit: number): string {
    const characters = Array.from(text);
    if (characters.length <= limit) return text;
    return `${characters.slice(0, limit).join("")} … [${characters.length - limit} more characters]`;
}

export function sessionTitle(session: LocalSession): string {
    return cleanLine(session.name || session.firstRequest) || session.id;
}

/**
 * The user's own words in a prompt, on one line. Attached files, expanded skills and commands,
 * and the notices that agents send as the user come first in many prompts and say nothing about
 * the session: image and reference paths and tagged blocks are dropped, and other absolute
 * paths keep their last part. Empty when nothing else is left.
 */
export function requestLine(prompt: string): string {
    // Claude Code wraps a slash command's arguments, which the user typed, in a tag as well.
    const typed = COMMAND_ARGUMENTS.exec(prompt)?.[1] ?? withoutTaggedBlocks(prompt);
    const line = cleanLine(
        typed
            .slice(0, PROMPT_CHARACTERS)
            .replace(IMAGE_PLACEHOLDER, " ")
            .replace(INTERRUPTION, " ")
            .replace(ABSOLUTE_PATH, (path) =>
                path.includes(`/${REFERENCE_DIRECTORY}/`)
                    ? " "
                    : path.replace(/\/$/u, "").split("/").at(-1)!.replace(IMAGE_NAME, " "),
            ),
    ).replace(/^(["'`])\s*\1\s*/u, "");
    if (!/[\p{L}\p{N}]/u.test(line)) return "";
    return firstCharacters(line);
}

/** By code point, so an emoji is never split. */
function firstCharacters(line: string): string {
    return Array.from(line).slice(0, REQUEST_CHARACTERS).join("");
}

function withoutTaggedBlocks(text: string): string {
    let kept = "";
    let position = 0;
    for (const opening of text.matchAll(OPENING_TAG)) {
        if (opening.index < position) continue;
        // Claude Code repeats the id of pasted text in the closing tag.
        const closing = new RegExp(`</${opening[1]}(?:\\s[^<>]*)?>`, "gu");
        closing.lastIndex = opening.index;
        if (!closing.test(text)) continue;
        kept += `${text.slice(position, opening.index)} `;
        position = closing.lastIndex;
    }
    return kept + text.slice(position);
}

/**
 * The first of the user's prompts that holds a request, and the newest one that is long enough
 * to tell sessions apart, or else the newest. Without any request, the first prompt as it is,
 * such as a lone command, still names the session.
 */
export function requestEnds(
    prompts: readonly string[],
): Pick<LocalSession, "firstRequest" | "lastRequest"> {
    let firstRequest = "";
    for (const prompt of prompts) {
        firstRequest = requestLine(prompt);
        if (firstRequest) break;
    }
    if (!firstRequest) {
        const prompt = (prompts[0] ?? "").slice(0, PROMPT_CHARACTERS).replace(TAG, " ");
        return { firstRequest: firstCharacters(cleanLine(prompt)), lastRequest: "" };
    }
    let newest = "";
    for (let index = prompts.length - 1; index >= 0; index -= 1) {
        const request = requestLine(prompts[index]!);
        if (visibleWidth(request) >= TELLING_COLUMNS) {
            return { firstRequest, lastRequest: request };
        }
        newest ||= request;
    }
    return { firstRequest, lastRequest: newest };
}

export function projectName(session: LocalSession): string {
    return basename(session.cwd) || session.cwd || "unknown project";
}

/** Compact age for a fixed-width column: `now`, `12m`, `5h`, `3d`, `6w`, `2y`. */
export function formatAge(milliseconds: number): string {
    const minutes = Math.floor(milliseconds / 60_000);
    if (minutes < 1) return "now";
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h`;
    const days = Math.floor(hours / 24);
    if (days < 14) return `${days}d`;
    if (days < 365) return `${Math.floor(days / 7)}w`;
    return `${Math.floor(days / 365)}y`;
}
