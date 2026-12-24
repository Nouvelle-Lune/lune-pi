import {
    sliceByColumn,
    visibleWidth,
    type AutocompleteItem,
    type AutocompleteProvider,
} from "@earendil-works/pi-tui";
import type { SessionCatalog } from "./catalog.ts";
import { mentionToken } from "./mention.ts";
import { SOURCE_NAMES, type LocalSession } from "./session.ts";
import { formatAge, projectName, SEPARATOR, sessionTitle, TOKEN_BOUNDARY } from "./text.ts";

/** `@@keywords` lists sessions only and searches their messages too. */
export const SESSION_TRIGGER = "@@";
/** Source tags are padded to the widest one so the age and project columns line up. */
const SOURCE_TAG_WIDTH = Math.max(...Object.keys(SOURCE_NAMES).map((source) => source.length + 2));
/** Session rows in the list for a plain `@query`. */
const SESSION_ROWS = 3;
/** Rows for `@@query`; the search itself covers every local session. */
const SESSION_LIST_ROWS = 50;
/** A longer title is cut to this when text follows it, so that a narrow terminal shows both. */
const TITLE_COLUMNS = 36;
/** An `@` at a word start, up to the cursor. A quote after it is pi's quoted path syntax. */
const AT_WORD = new RegExp(`${TOKEN_BOUNDARY}(@(?:(?!${SEPARATOR})[^"])*)$`, "u");

/**
 * `@@` at a word start and its keywords up to the cursor. Spaces separate the keywords. A later
 * word with a folder, a quote or a completion trigger is not a keyword: `@@plan ./src/` and
 * `@@plan @file` end the `@@` token, so their last word completes as it would without it.
 */
function sessionQuery(triggers: readonly string[]): RegExp {
    const excluded = ['"', "/", "@", ...triggers].map((character) =>
        character.replace(/[\\\]^-]/g, "\\$&"),
    );
    const first = `(?:(?!${SEPARATOR})[^"@])*`;
    // A keyword is never empty, so a run of separators splits only one way.
    const keyword = `(?:(?!${SEPARATOR})[^${excluded.join("")}])+`;
    return new RegExp(
        `${TOKEN_BOUNDARY}(${SESSION_TRIGGER}${first}(?:${SEPARATOR}+${keyword})*${SEPARATOR}*)$`,
        "u",
    );
}

export interface MentionAutocompleteOptions {
    catalog: SessionCatalog;
    /** The running session's file, left out of the list. */
    currentSessionFile: string | undefined;
}

/**
 * `@query` lists matching sessions with pi's own file matches, and `@@keywords` lists sessions
 * only, found by keyword search (see rankSessions). Everything that is not an `@` token goes
 * to the provider underneath.
 *
 * A plain `@` never waits for the session list: its rows come from what the catalog has read,
 * so file matches are not delayed. `@@` lists nothing but sessions, and the editor asks again
 * only on a keystroke, so before the first load it waits for that load instead of answering
 * empty. The editor aborts a pending request on the next keystroke, which ends the wait.
 *
 * The editor asks again on every key while its list is open, so a space continues the `@@`
 * keywords. Once the list closes, a space no longer opens it; Tab does. A later word that
 * names a path or starts another completion is left to the provider underneath.
 */
export function createMentionAutocomplete(
    current: AutocompleteProvider,
    options: MentionAutocompleteOptions,
): AutocompleteProvider {
    // The editor passes back the item objects it received, so membership marks session rows.
    const sessionRows = new WeakSet<AutocompleteItem>();
    const sessionKeywords = sessionQuery(current.triggerCharacters ?? []);
    // Pi restores the file trigger for follow-up completions, so an accepted @scope/
    // looks like @@scope/. A manually typed @@feat/x must still search sessions.
    let directory: { line: number; before: string; path: string } | undefined;
    const sessionItems = (
        sessions: readonly LocalSession[],
        matches: readonly LocalSession[],
        limit: number,
        keywords = "",
    ) => {
        const now = Date.now();
        return matches.slice(0, limit).map((session) => {
            const item = sessionItem(session, sessions, now, keywords, options.catalog);
            sessionRows.add(item);
            return item;
        });
    };
    const namedItems = (query: string) => {
        const sessions = options.catalog.snapshot();
        const matches = matchSessions(sessions, query, options.currentSessionFile);
        return sessionItems(sessions, matches, SESSION_ROWS);
    };

    return {
        triggerCharacters: current.triggerCharacters,
        shouldTriggerFileCompletion: current.shouldTriggerFileCompletion
            ? (lines, cursorLine, cursorCol) =>
                  current.shouldTriggerFileCompletion!(lines, cursorLine, cursorCol)
            : undefined,

        async getSuggestions(lines, cursorLine, cursorCol, request) {
            const before = (lines[cursorLine] ?? "").slice(0, cursorCol);
            const prefix = AT_WORD.exec(before)?.[1];
            if (
                directory &&
                cursorLine === directory.line &&
                prefix?.startsWith(directory.path) &&
                before === directory.before + prefix
            )
                return current.getSuggestions(lines, cursorLine, cursorCol, request);
            directory = undefined;
            const keywords = sessionKeywords.exec(before)?.[1];
            if (keywords) {
                await options.catalog.whenLoaded(request.signal);
                if (request.signal.aborted) return null;
                const sessions = options.catalog.snapshot();
                const query = keywords.slice(SESSION_TRIGGER.length);
                const matches = options.catalog.search(query, options.currentSessionFile);
                const items = sessionItems(sessions, matches, SESSION_LIST_ROWS, query);
                return items.length > 0 ? { items, prefix: keywords } : null;
            }
            if (!prefix) return current.getSuggestions(lines, cursorLine, cursorCol, request);
            const query = prefix.slice(1);
            // A folder in the query names a path.
            const sessions = query.includes("/") ? [] : namedItems(query);
            const files = await current.getSuggestions(lines, cursorLine, cursorCol, request);
            if (request.signal.aborted) return null;
            // No rows to add, or the provider underneath read a different token.
            if (sessions.length === 0 || (files && files.prefix !== prefix)) return files;
            const items = withSessions(files?.items ?? [], sessions, query);
            return items.length > 0 ? { items, prefix } : null;
        },

        applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
            const line = lines[cursorLine] ?? "";
            const start = cursorCol - prefix.length;
            directory = undefined;
            if (!sessionRows.has(item)) {
                const result = current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
                if (item.value.startsWith(SESSION_TRIGGER) && item.label.endsWith("/"))
                    directory = {
                        line: cursorLine,
                        before: line.slice(0, start),
                        path: item.value,
                    };
                return result;
            }
            const inserted = `${item.value} `;
            const next = [...lines];
            next[cursorLine] = line.slice(0, start) + inserted + line.slice(cursorCol);
            return { lines: next, cursorLine, cursorCol: start + inserted.length };
        },
    };
}

/**
 * Sessions come first, except after files whose name contains the query. The editor selects the
 * first row, so Tab after a typed file name still picks that file and not a session.
 */
function withSessions(
    files: readonly AutocompleteItem[],
    sessions: readonly AutocompleteItem[],
    query: string,
): AutocompleteItem[] {
    const needle = query.toLowerCase();
    const named = needle
        ? files.filter((item) => item.label.replace(/\/$/, "").toLowerCase().includes(needle))
        : [];
    const others = files.filter((item) => !named.includes(item));
    return [...named, ...sessions, ...others];
}

interface SessionNames {
    id: string;
    title: string;
    project: string;
    source: string;
}

// The catalog keeps one list until its next reload, so the lower-case copies are made once per
// session and list, not once per keystroke.
const searches = new WeakMap<LocalSession, SessionNames>();

function searchOf(session: LocalSession): SessionNames {
    let search = searches.get(session);
    if (!search) {
        search = {
            id: session.id.toLowerCase(),
            title: sessionTitle(session).toLowerCase(),
            project: projectName(session).toLowerCase(),
            // The key too: `[agy]` is the tag shown, Antigravity the name.
            source: `${session.source} ${SOURCE_NAMES[session.source]}`.toLowerCase(),
        };
        searches.set(session, search);
    }
    return search;
}

/**
 * The rows for a plain `@query`: id and title matches rank above project and source matches,
 * and message text is not searched. Equal ranks keep the catalog's newest-first order because
 * the sort is stable.
 */
function matchSessions(
    sessions: readonly LocalSession[],
    query: string,
    excludePath: string | undefined,
): LocalSession[] {
    const needle = query.toLowerCase();
    return sessions
        .filter((session) => session.path !== excludePath && session.messageCount > 0)
        .map((session) => ({ session, rank: needle ? matchRank(session, needle) : 1 }))
        .filter(({ rank }) => rank > 0)
        .sort((a, b) => b.rank - a.rank)
        .map(({ session }) => session);
}

function matchRank(session: LocalSession, needle: string): number {
    const search = searchOf(session);
    if (search.id.startsWith(needle) || search.title.includes(needle)) return 2;
    return search.project.includes(needle) || search.source.includes(needle) ? 1 : 0;
}

/**
 * Source, age and project fill pi's label column, which leaves the wide one for the title and
 * what tells the session apart: the text the keywords matched, or else the newest request.
 */
function sessionItem(
    session: LocalSession,
    sessions: readonly LocalSession[],
    now: number,
    keywords: string,
    catalog: SessionCatalog,
): AutocompleteItem {
    const source = `[${session.source}]`.padEnd(SOURCE_TAG_WIDTH);
    const age = formatAge(now - session.modified.getTime()).padStart(3);
    let description: string | undefined;
    return {
        value: mentionToken(session, sessions),
        label: `${source} ${age}  ${projectName(session)}`,
        // The list reads this for its visible rows only, and finding the matched text reads the
        // whole session, so that is left until a row shows.
        get description() {
            return (description ??= rowText(session, keywords, catalog));
        },
    };
}

function rowText(session: LocalSession, keywords: string, catalog: SessionCatalog): string {
    const title = sessionTitle(session);
    const wide = visibleWidth(title) > TITLE_COLUMNS;
    const excerpt = catalog.excerpt(session, keywords);
    // The keywords can be in the part of the title that a cut would hide.
    if (excerpt === undefined && keywords.trim() && wide) return title;
    const detail = excerpt ?? session.lastRequest;
    if (!detail || detail === title) return title;
    const short = wide ? `${sliceByColumn(title, 0, TITLE_COLUMNS - 1, true).trimEnd()}…` : title;
    return `${short} › ${detail}`;
}
