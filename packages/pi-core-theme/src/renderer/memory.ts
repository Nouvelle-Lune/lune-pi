import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { localPath } from "../utils/links.ts";
import { baseName, MEMORIES, type Phrase } from "./narrative.ts";
import { commandPipelines, isSetup, singleLine } from "./tool/summary.ts";

/** Marks Lune Memory wherever the transcript names it. */
export const MEMORY_MARK = "❖";
/** What Lune Memory's own tools do. It registers them all, so together they tell it is there. */
const MEMORY_TOOLS = new Map<string, Phrase>([
    ["note_write", MEMORIES.saved],
    ["note_update", MEMORIES.updated],
    ["note_retract", MEMORIES.retracted],
    ["memory_location", MEMORIES.located],
]);
/** What an agent reads in the memory home; `views` is a link into `.generations`. */
const MEMORY_FOLDERS = new Set(["views", ".generations", "transcripts"]);
const LOOKUP_TOOLS = new Set(["read", "grep", "find", "ls"]);
const SEARCH_COMMANDS = new Set(["search", "sessions"]);
const SEARCH_FLAGS = new Set(["--all", "--semantic", "--expand"]);
const SEARCHERS = new Set(["rg", "grep", "egrep", "fgrep", "ag", "find", "fd"]);
const READERS = new Set([
    ...SEARCHERS,
    ...["cat", "bat", "head", "tail", "less", "sed", "ls", "tree", "wc", "stat", "jq"],
    ...["sort", "uniq", "cut", "tr", "nl", "column"],
]);
/** Options that make a program that only reads write a file or run another program. */
const WRITE_OPTIONS = new Map<string, RegExp>([
    ["sed", /^(?:-[a-z]*i|--in-place)/i],
    ["sort", /^(?:-[a-z]*o|--output|--compress-program)/i],
    ["tree", /^(?:-o|--output)/],
    ["find", /^-(?:delete|exec|execdir|ok|okdir|fls|fprint0?|fprintf)$/],
    ["fd", /^(?:-[a-z]*x|--exec)/i],
    ["rg", /^--(?:pre|hostname-bin)(?:=|$)/],
]);
const PROBES = new Set(["which", "type", "true", "pwd"]);
const PATTERN_OPTION = /^(?:-e|--regexp|-i?name|-i?path)$/;
const VALUE_OPTION =
    /^(?:-[ABCgmtT]|--(?:i?glob|type|type-not|include|exclude|max-count|context|max-depth|sort)|-(?:max|min)depth|-type)$/;
const SUBSTITUTION = /\$\(|`|[<>]\(/;
const ROOTED = /^(?:[\\/]|~\/|[a-z]:[\\/])/i;
/** A generated page's name ends in the id of its item or note. */
const PAGE_END = /(?:-[in]-[0-9a-f]{10})?\.md$/;
/** The part of a path a shell variable fills in, such as a loop's file. */
const VARIABLE_END = /(?:^|[\\/])[^\\/]*\$.*$/;

/** A call that uses Lune Memory, as its row tells it. */
export interface MemoryCall {
    /** Missing from a command that does other work too, which must keep the row that tells it. */
    readonly phrase?: Phrase;
    readonly summary: string;
}

/** What one command looked for in memory, or the pages it read there. */
interface Lookup {
    readonly query?: string;
    readonly pattern?: string;
    readonly pages?: readonly string[];
}

const memoryHome = () =>
    resolve(process.env.LUNE_MEMORY_HOME?.trim() || join(homedir(), ".lune-memory"));
const lastSegment = (path: string) => path.split(/[\\/]/).findLast(Boolean) ?? path;
const pageName = (path: string) => lastSegment(path).replace(PAGE_END, "");

/** A command's words from the program that does its work, by its bare name. */
function programWords(words: readonly string[]): readonly string[] {
    const [path = "", ...rest] = words[0] === "timeout" ? words.slice(2) : words;
    return [lastSegment(path), ...rest];
}

/** Whether a command only sets up or labels the ones around it, and runs nothing itself. */
function harmless([program = "", option = ""]: readonly string[]): boolean {
    if (program === "command") return /^-[vV]$/.test(option);
    // A trap's words are a command of their own, for later.
    return program !== "trap" && (isSetup(program) || PROBES.has(program));
}

/** Whether a command that only reads by itself changes something the way it is called. */
function writes([program = "", ...words]: readonly string[]): boolean {
    const option = WRITE_OPTIONS.get(program);
    if (option && words.some((word) => option.test(word))) return true;
    // Its second file is the one it writes.
    if (program === "uniq" && words.filter((word) => !/^(?:-.|[&\d<>])/.test(word)).length > 1)
        return true;
    return words.some((word, index) => {
        const redirect = /^[&\d]*>{1,2}(.*)$/.exec(word);
        const target = redirect && (redirect[1] || words[index + 1]);
        return !!target && target !== "/dev/null" && !target.startsWith("&");
    });
}

/** The words `lune-memory search` looks for, without its options. */
function searchQuery(words: readonly string[]): string {
    const query: string[] = [];
    for (let index = 0; index < words.length; index++) {
        const word = words[index]!;
        if (/^[&\d]*[<>]/.test(word)) break;
        if (!word.startsWith("-")) query.push(word);
        else if (!SEARCH_FLAGS.has(word) && !word.includes("=")) index++;
    }
    return singleLine(query.join(" "));
}

/** The pattern a search program is given. */
function searchPattern(program: string, words: readonly string[]): string {
    for (let index = 0; index < words.length; index++) {
        const word = words[index]!;
        if (PATTERN_OPTION.test(word)) return singleLine(words[index + 1]);
        if (VALUE_OPTION.test(word)) index++;
        else if (!word.startsWith("-") && program !== "find") return singleLine(word);
    }
    return "";
}

/**
 * Tells which calls use Lune Memory. It has tools only for its notes: an agent searches with
 * the `lune-memory` command and reads the pages as files, so commands and paths are all there is to
 * go by. Without Lune Memory loaded in Pi, no call counts.
 */
export class MemoryCatalog {
    private readonly tools: () => readonly Pick<ToolInfo, "name">[];
    private readonly home: string;
    private present: boolean | undefined;

    constructor(tools: () => readonly Pick<ToolInfo, "name">[], home = memoryHome()) {
        this.tools = tools;
        this.home = home;
    }

    /** Looks for Lune Memory anew, as extensions can still come and go once a session has started. */
    refresh(): void {
        this.present = undefined;
    }

    private get installed(): boolean {
        if (this.present === undefined) {
            const names = new Set(this.tools().map(({ name }) => name));
            this.present = [...MEMORY_TOOLS.keys()].every((name) => names.has(name));
        }
        return this.present;
    }

    called(name: string, args: Record<string, unknown>, cwd: string): MemoryCall | undefined {
        const told = this.recognize(baseName(name), args, cwd);
        return told && this.installed ? told : undefined;
    }

    private recognize(
        name: string,
        args: Record<string, unknown>,
        cwd: string,
    ): MemoryCall | undefined {
        const own = MEMORY_TOOLS.get(name);
        if (own) {
            const summary = own === MEMORIES.located ? "its files" : (args.title ?? args.id);
            return { phrase: own, summary: singleLine(summary) };
        }
        if (typeof args.command === "string") return this.command(args.command, cwd);
        const path = singleLine(args.path ?? args.file_path);
        if (!LOOKUP_TOOLS.has(name) || !path || !this.holds(path, cwd)) return undefined;
        const pattern = singleLine(args.pattern);
        return pattern
            ? { phrase: MEMORIES.searched, summary: pattern }
            : { phrase: MEMORIES.read, summary: pageName(path) };
    }

    private holds(path: string, cwd: string): boolean {
        const [folder] = relative(this.home, localPath(path, cwd)).split(sep);
        return MEMORY_FOLDERS.has(folder!);
    }

    private command(command: string, cwd: string): MemoryCall | undefined {
        // Every redraw of a running call comes by here, and few commands are worth taking apart.
        if (
            !command.includes("lune-memory") &&
            !command.includes(this.home) &&
            !this.holds(cwd, cwd)
        )
            return undefined;
        const lookups: Lookup[] = [];
        let folder = cwd;
        let mixed = false;
        for (const pipeline of commandPipelines(command)) {
            if (!pipeline[0]?.length) continue;
            const words = pipeline.map(programWords);
            const [first, ...piped] = words as [readonly string[], ...(readonly string[])[]];
            if (words.flat().some((word) => SUBSTITUTION.test(word)) || words.some(writes))
                mixed = true;
            if (first[0] === "cd") {
                folder = localPath(first[1] ?? homedir(), folder);
                continue;
            }
            if (piped.some(([program]) => !program || !READERS.has(program))) mixed = true;
            if (harmless(first)) continue;
            const lookup = this.lookup(first, folder);
            if (lookup) lookups.push(lookup);
            else mixed = true;
        }
        if (!lookups.length) return undefined;
        const queries = lookups.flatMap(({ query }) => query || []);
        // Agents grep the pages for the words they search for, so the search tells both.
        const sought = queries.length ? queries : lookups.flatMap(({ pattern }) => pattern || []);
        const names = sought.length ? sought : lookups.flatMap(({ pages }) => pages ?? []);
        return {
            phrase: mixed ? undefined : sought.length ? MEMORIES.searched : MEMORIES.read,
            summary: [...new Set(names)].join(", "),
        };
    }

    private lookup(
        [program = "", ...words]: readonly string[],
        folder: string,
    ): Lookup | undefined {
        if (program === "lune-memory") {
            const query = SEARCH_COMMANDS.has(words[0]!) && searchQuery(words.slice(1));
            return query ? { query } : undefined;
        }
        if (!READERS.has(program)) return undefined;
        const targets = words.filter((word) => !word.startsWith("-"));
        const rooted = targets.filter((word) => ROOTED.test(word));
        const held = (rooted.length ? rooted : targets).filter((word) => this.holds(word, folder));
        // A command run inside the memory folder reads it without naming it.
        if (!held.length && (rooted.length || !this.holds(folder, folder))) return undefined;
        const pattern = SEARCHERS.has(program) && searchPattern(program, words);
        if (pattern) return { pattern };
        const pages = held.filter((word) => word.endsWith(".md") && !word.includes("$"));
        const folders = rooted.length || !this.holds(folder, folder) ? held : [folder];
        const read = pages.length ? pages : folders.map((word) => word.replace(VARIABLE_END, ""));
        return { pages: read.map((page) => pageName(page || folder)) };
    }
}
