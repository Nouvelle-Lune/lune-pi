import { SOURCE_NAMES, type LocalSession } from "./session.ts";
import { cleanLine, projectName, SEPARATOR, sessionTitle } from "./text.ts";

/**
 * About one list row. An unnamed session shows its first request as the title, and only the
 * part a row can show counts as title; all of it is in the message text.
 */
const TITLE_CHARACTERS = 200;

/** Title, project and source; a keyword found in one of them ranks the session higher. */
export function metadataFields(session: LocalSession): [string, string, string] {
    return [
        sessionTitle(session).slice(0, TITLE_CHARACTERS),
        projectName(session),
        // The key too: `[agy]` is the tag shown, Antigravity the name.
        `${session.source} ${SOURCE_NAMES[session.source]}`,
    ];
}

/** How much one word in each metadata field, and then in the message text, counts. */
export const FIELD_WEIGHTS = [4, 2, 2, 1] as const;

const KEYWORD_SEPARATOR = new RegExp(`${SEPARATOR}+`, "u");
const CJK_LETTER = String.raw`(?=[\p{L}\p{N}])[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}]`;
/**
 * Runs of letters and digits. Chinese and Japanese text has no spaces between words, so its
 * runs are split apart from the rest and indexed as overlapping pairs of characters.
 */
const WORDS = new RegExp(`((?:${CJK_LETTER})+)|[\\p{L}\\p{M}\\p{N}]+`, "gu");
const CJK_RUN = new RegExp(`(?:${CJK_LETTER})+`, "gu");
const HAS_CJK = new RegExp(CJK_LETTER, "u");
const CAMEL_CASE = /\p{Ll}\p{Lu}|\p{Lu}\p{Lu}\p{Ll}/u;
const CAMEL_PARTS = /(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/u;

/**
 * The lower-case words of `text`. A camel-case word also gives its parts, so `SessionCatalog`
 * is found by `catalog` and by `sessioncatalog`; keywords are read without them.
 */
export function words(text: string, camelParts = true): string[] {
    const found: string[] = [];
    for (const match of text.normalize("NFKC").matchAll(WORDS)) {
        const word = match[0];
        if (match[1] !== undefined) {
            pushPairs(found, word);
            continue;
        }
        // A broad run can mix CJK letters with Latin ones; split around the CJK part.
        if (!HAS_CJK.test(word)) {
            pushWord(found, word, camelParts);
            continue;
        }
        let start = 0;
        for (const run of word.matchAll(CJK_RUN)) {
            pushWord(found, word.slice(start, run.index), camelParts);
            pushPairs(found, run[0]);
            start = run.index + run[0].length;
        }
        pushWord(found, word.slice(start), camelParts);
    }
    return found;
}

function pushWord(found: string[], word: string, camelParts: boolean): void {
    if (!word) return;
    found.push(word.toLowerCase());
    if (!camelParts || !CAMEL_CASE.test(word)) return;
    for (const part of word.split(CAMEL_PARTS)) found.push(part.toLowerCase());
}

/**
 * Overlapping pairs, and the last character alone, so that one typed character finds every
 * position: it starts a pair or ends the run.
 */
function pushPairs(found: string[], run: string): void {
    const characters = Array.from(run);
    for (let index = 0; index + 1 < characters.length; index += 1) {
        found.push(characters[index]! + characters[index + 1]!);
    }
    found.push(characters.at(-1)!);
}

/** One session's match for a keyword word. */
export interface WordMatch {
    score: number;
    /** Whether the title, project or source holds it. */
    metadata: boolean;
}

/**
 * Keyword search over the title, project, source and message text of each session. Spaces
 * separate keywords. `matcher` looks a word up in the word index, where it matches the words
 * it starts, and scores each session by BM25.
 *
 * Sessions with every keyword are listed. When no session has them all, those with the most
 * are, as long as that is at least half: one misremembered word must not empty the list.
 * A keyword that starts a session id matches that session first. Sessions whose title, project
 * or source hold more of the keywords come before those that need the message text, so `codex`
 * lists the Codex sessions first. Equal results keep the order of `sessions`.
 */
export function rankSessions(
    sessions: readonly LocalSession[],
    query: string,
    matcher: (word: string) => (session: LocalSession) => WordMatch | undefined,
): LocalSession[] {
    const keywords = keywordsOf(query);
    if (keywords.length === 0) return [...sessions];

    const ranks = sessions.map((session) => ({
        session,
        keywords: 0,
        metadataKeywords: 0,
        isId: false,
        score: 0,
    }));
    for (const keyword of keywords) {
        const matchers = keyword.words.map(matcher);
        for (const rank of ranks) {
            const isId = startsId(rank.session, keyword);
            const found = matchers.map((match) => match(rank.session));
            if (!isId && found.some((match) => match === undefined)) continue;
            rank.keywords += 1;
            rank.isId ||= isId;
            if (isId || found.every((match) => match?.metadata)) rank.metadataKeywords += 1;
            rank.score += found.reduce((sum, match) => sum + (match?.score ?? 0), 0);
        }
    }
    const most = ranks.reduce((left, rank) => Math.max(left, rank.keywords), 0);
    if (most * 2 < keywords.length) return [];
    return ranks
        .filter((rank) => rank.keywords === most)
        .sort(
            (left, right) =>
                Number(right.isId) - Number(left.isId) ||
                right.metadataKeywords - left.metadataKeywords ||
                right.score - left.score,
        )
        .map((rank) => rank.session);
}

interface Keyword {
    /** As typed, for session ids, whose punctuation separates words. */
    id: string;
    words: readonly string[];
}

function keywordsOf(query: string): Keyword[] {
    return query.split(KEYWORD_SEPARATOR).flatMap((keyword) => {
        // Punctuation alone neither narrows nor ranks.
        const found = words(keyword, false);
        return found.length > 0 ? [{ id: keyword.toLowerCase(), words: found }] : [];
    });
}

function startsId(session: LocalSession, keyword: Keyword): boolean {
    return session.id.toLowerCase().startsWith(keyword.id);
}

/** Text before the first keyword of an excerpt; narrow lists cut the end of a row. */
const EXCERPT_LEAD = 12;
/** Keywords this close together show in one excerpt, and about what a wide row can hold. */
const EXCERPT_CHARACTERS = 160;
/** Occurrences of one keyword to compare; a common word fills a long session. */
const EXCERPT_OCCURRENCES = 500;

/**
 * The message text around the keywords that the title, project and source do not hold, where
 * the most of them stand together. It shows why a session is listed when its row would not.
 * Undefined when the row already holds every keyword that matched.
 */
export function excerptAround(
    session: LocalSession,
    query: string,
    readText: () => string,
): string | undefined {
    const shown = metadataFields(session).flatMap((field) => words(field));
    const hidden = keywordsOf(query)
        .filter((keyword) => !startsId(session, keyword))
        .flatMap((keyword) => keyword.words)
        .filter((word) => !shown.some((other) => other.startsWith(word)));
    if (hidden.length === 0) return undefined;
    const text = readText();
    const found = [...new Set(hidden)]
        .flatMap((word) => occurrences(text, word).map((at) => ({ at, word })))
        .sort((left, right) => left.at - right.at);
    if (found.length === 0) return undefined;

    let best = 0;
    let bestCount = 0;
    const inWindow = new Map<string, number>();
    let end = 0;
    for (let start = 0; start < found.length; start += 1) {
        const limit = found[start]!.at + EXCERPT_CHARACTERS - EXCERPT_LEAD;
        for (; end < found.length && found[end]!.at < limit; end += 1) {
            const { word } = found[end]!;
            inWindow.set(word, (inWindow.get(word) ?? 0) + 1);
        }
        if (inWindow.size > bestCount) {
            best = found[start]!.at;
            bestCount = inWindow.size;
        }
        const { word } = found[start]!;
        const left = inWindow.get(word)! - 1;
        if (left === 0) inWindow.delete(word);
        else inWindow.set(word, left);
    }
    const from = Math.max(0, best - EXCERPT_LEAD);
    // Start at a whole word when one starts within the lead.
    const lead = text.slice(from, best);
    const rest = text.slice(best, from + EXCERPT_CHARACTERS);
    if (from === 0) return cleanLine(lead + rest);
    return `…${cleanLine(lead.replace(/^\S*\s+/u, "") + rest)}`;
}

/**
 * Where words that `word` starts stand in `text`, or else where it stands inside one, as a
 * part of a camel-case word does. Empty for text that matched only once normalized.
 */
function occurrences(text: string, word: string): number[] {
    const starts = HAS_CJK.test(word) ? word : `(?<![\\p{L}\\p{M}\\p{N}])${word}`;
    for (const pattern of [starts, word]) {
        const found: number[] = [];
        for (const match of text.matchAll(new RegExp(pattern, "giu"))) {
            found.push(match.index);
            if (found.length === EXCERPT_OCCURRENCES) break;
        }
        if (found.length > 0) return found;
    }
    return [];
}
