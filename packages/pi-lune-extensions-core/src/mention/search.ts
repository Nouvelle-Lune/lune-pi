import { setImmediate as nextTurn } from "node:timers/promises";
import { SOURCE_NAMES, type LocalSession } from "./session.ts";
import { projectName, SEPARATOR, sessionTitle } from "./text.ts";

/** BM25's usual term-frequency saturation and length normalization. */
const K1 = 1.2;
const B = 0.75;
/** A word that only starts with a keyword counts this much of a word equal to it. */
const PREFIX_WEIGHT = 0.5;
/**
 * About one list row. An unnamed session shows its first message as the title, and only the
 * part a row can show counts as title; all of it is in the message text.
 */
const TITLE_CHARACTERS = 200;
/** prepareSearch() gives the event loop a turn after indexing for this long. */
const SLICE_MS = 8;

interface Field {
    /** How much one word here counts against one word of the message text. */
    weight: number;
    /** Title, project and source; a keyword found in one of them ranks the session higher. */
    metadata: boolean;
    text(session: LocalSession): string;
}

const FIELDS: readonly Field[] = [
    {
        weight: 4,
        metadata: true,
        text: (session) => sessionTitle(session).slice(0, TITLE_CHARACTERS),
    },
    { weight: 2, metadata: true, text: projectName },
    // The key too: `[agy]` is the tag shown, Antigravity the name.
    {
        weight: 2,
        metadata: true,
        text: (session) => `${session.source} ${SOURCE_NAMES[session.source]}`,
    },
    { weight: 1, metadata: false, text: (session) => session.allMessagesText },
];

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
        // The broad class also takes CJK letters next to Latin ones, as in `Pi的`.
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

/** A session's distinct words, sorted, with how often each occurs in each field. */
interface IndexedSession {
    words: readonly string[];
    /** One array per field, aligned with `words`. */
    counts: readonly Uint32Array[];
    /** Words per field, for BM25's length normalization. */
    lengths: readonly number[];
}

// The catalog keeps a session's object across reloads while its file is unchanged, so a
// reload indexes only the new and changed sessions.
const indexed = new WeakMap<LocalSession, IndexedSession>();

function indexOf(session: LocalSession): IndexedSession {
    let entry = indexed.get(session);
    if (!entry) {
        entry = indexSession(session);
        indexed.set(session, entry);
    }
    return entry;
}

function indexSession(session: LocalSession): IndexedSession {
    const fields = FIELDS.map((field) => words(field.text(session)));
    const sorted = [...new Set(fields.flat())].sort();
    const positions = new Map(sorted.map((word, position) => [word, position]));
    const counts = fields.map((found) => {
        const count = new Uint32Array(sorted.length);
        for (const word of found) count[positions.get(word)!]! += 1;
        return count;
    });
    return { words: sorted, counts, lengths: fields.map((found) => found.length) };
}

function searchable(session: LocalSession): boolean {
    return session.messageCount > 0;
}

/**
 * Indexes the sessions not indexed yet, a slice at a time, so that typing stays responsive
 * while a large list is read the first time. Stops early when `signal` aborts; the sessions
 * done so far stay indexed for the next call.
 */
export async function prepareSearch(
    sessions: readonly LocalSession[],
    signal: AbortSignal,
): Promise<void> {
    let sliceStart = performance.now();
    for (const session of sessions) {
        if (signal.aborted) return;
        if (!searchable(session) || indexed.has(session)) continue;
        indexOf(session);
        if (performance.now() - sliceStart < SLICE_MS) continue;
        await nextTurn();
        sliceStart = performance.now();
    }
}

/** One keyword word's matches: BM25F score and metadata flag by session position. */
type WordMatches = Map<number, { score: number; metadata: boolean }>;

/**
 * Keyword search over the title, project, source and message text of each session, ranked
 * by BM25F. Spaces separate keywords.
 *
 * Every keyword must match. A keyword matches the words it starts, so the list narrows as
 * each word is typed, and a whole word counts more than a longer one. A keyword that starts
 * a session id matches that session first. Sessions whose title, project or source hold more
 * of the keywords come before those that need the message text, so `codex` lists the Codex
 * sessions first. Equal results keep the list's newest-first order.
 *
 * Sessions are indexed on first use; prepareSearch() does that ahead in slices.
 */
export function searchSessions(
    sessions: readonly LocalSession[],
    query: string,
    excludePath: string | undefined,
): LocalSession[] {
    const listed = sessions.filter(
        (session) => searchable(session) && session.path !== excludePath,
    );
    const keywords = query.split(KEYWORD_SEPARATOR).flatMap((keyword) => {
        // Punctuation alone neither narrows nor ranks.
        const found = words(keyword, false);
        return found.length > 0 ? [{ id: keyword.toLowerCase(), words: found }] : [];
    });
    if (keywords.length === 0) return listed;

    const index = listed.map(indexOf);
    const norms = lengthNorms(index);
    const scores = new Map<number, number>(listed.map((_, position) => [position, 0]));
    const metadataKeywords = new Array<number>(listed.length).fill(0);
    const idMatches = new Set<number>();
    for (const keyword of keywords) {
        const matches = keyword.words.map((word) => wordMatches(index, norms, word));
        for (const [position, score] of scores) {
            const isId = listed[position]!.id.toLowerCase().startsWith(keyword.id);
            const found = matches.map((match) => match.get(position));
            if (!isId && found.some((match) => match === undefined)) {
                scores.delete(position);
                continue;
            }
            if (isId) idMatches.add(position);
            if (isId || found.every((match) => match?.metadata)) {
                metadataKeywords[position]! += 1;
            }
            scores.set(
                position,
                found.reduce((sum, match) => sum + (match?.score ?? 0), score),
            );
        }
    }
    return [...scores]
        .sort(
            ([left, leftScore], [right, rightScore]) =>
                Number(idMatches.has(right)) - Number(idMatches.has(left)) ||
                metadataKeywords[right]! - metadataKeywords[left]! ||
                rightScore - leftScore ||
                left - right,
        )
        .map(([position]) => listed[position]!);
}

/** Per session and field, BM25's divisor for a field longer or shorter than average. */
function lengthNorms(index: readonly IndexedSession[]): number[][] {
    const averages = FIELDS.map((_, field) => {
        const total = index.reduce((sum, entry) => sum + entry.lengths[field]!, 0);
        return Math.max(1, total / Math.max(1, index.length));
    });
    return index.map((entry) =>
        entry.lengths.map((length, field) => 1 - B + (B * length) / averages[field]!),
    );
}

/**
 * The sessions with a word that `word` starts, scored by BM25F. All such words count as one
 * term, so a short keyword is not counted once for each word it starts.
 */
function wordMatches(
    index: readonly IndexedSession[],
    norms: readonly number[][],
    word: string,
): WordMatches {
    const matches: WordMatches = new Map();
    index.forEach((entry, position) => {
        let frequency = 0;
        let metadata = false;
        for (let at = lowerBound(entry.words, word); at < entry.words.length; at += 1) {
            const candidate = entry.words[at]!;
            if (!candidate.startsWith(word)) break;
            const factor = candidate === word ? 1 : PREFIX_WEIGHT;
            FIELDS.forEach((field, number) => {
                const count = entry.counts[number]![at]!;
                if (count === 0) return;
                frequency += (factor * field.weight * count) / norms[position]![number]!;
                metadata ||= field.metadata;
            });
        }
        if (frequency > 0) matches.set(position, { score: frequency, metadata });
    });
    const total = index.length;
    const idf = Math.log(1 + (total - matches.size + 0.5) / (matches.size + 0.5));
    for (const match of matches.values()) {
        match.score = (idf * match.score * (K1 + 1)) / (K1 + match.score);
    }
    return matches;
}

/** The first position whose value is not below `value`. */
function lowerBound(sorted: readonly string[], value: string): number {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (sorted[middle]! < value) low = middle + 1;
        else high = middle;
    }
    return low;
}
