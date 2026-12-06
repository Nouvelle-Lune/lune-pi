import { statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The image types Pi's read tool shows the model. */
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const PLACEHOLDER = /\[Image #(\d+)\]/g;
/** A backslash escapes the next character in a terminal-quoted path, except in Windows paths. */
const BACKSLASH_ESCAPES = process.platform !== "win32";

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One file path in a text: where it is written and the file it names. */
interface PathItem {
    start: number;
    end: number;
    path: string;
    image: boolean;
}

/** Resolves an absolute, `~/` or `file://` path to an existing file or directory. */
function resolvePath(written: string, start: number, end: number): PathItem | undefined {
    let path = written;
    if (path.startsWith("file://")) {
        try {
            path = fileURLToPath(path);
        } catch {
            return undefined;
        }
    } else if (path === "~" || path.startsWith("~/")) {
        path = join(homedir(), path.slice(1));
    }
    if (!isAbsolute(path)) return undefined;
    const stats = statSync(path, { throwIfNoEntry: false });
    if (!stats) return undefined;
    const image = stats.isFile() && IMAGE_EXTENSIONS.has(extname(path).toLowerCase());
    return { start, end, path, image };
}

/** One path per line, as written: Pi's Ctrl+V pastes files copied in Finder this way. */
function pathsByLine(text: string): PathItem[] | undefined {
    const items: PathItem[] = [];
    for (const line of text.matchAll(/[^\r\n]+/g)) {
        const written = line[0].trim();
        if (!written) continue;
        const start = line.index + line[0].indexOf(written);
        const item = resolvePath(written, start, start + written.length);
        if (!item) return undefined;
        items.push(item);
    }
    return items.length > 0 ? items : undefined;
}

/**
 * Paths quoted as a shell word, separated by whitespace: terminals paste dropped files this way,
 * with `\ ` or quotes around spaces.
 */
function pathsByWord(text: string): PathItem[] | undefined {
    const items: PathItem[] = [];
    let index = 0;
    while (index < text.length) {
        if (/\s/.test(text[index]!)) {
            index++;
            continue;
        }
        const start = index;
        let written = "";
        let quote: string | undefined;
        while (index < text.length) {
            const char = text[index]!;
            if (quote) {
                if (char === quote) quote = undefined;
                else if (
                    char === "\\" &&
                    quote === '"' &&
                    BACKSLASH_ESCAPES &&
                    index + 1 < text.length
                )
                    written += text[++index];
                else written += char;
            } else if (/\s/.test(char)) break;
            else if (char === "'" || char === '"') quote = char;
            else if (char === "\\" && BACKSLASH_ESCAPES && index + 1 < text.length)
                written += text[++index];
            else written += char;
            index++;
        }
        if (quote) return undefined;
        const item = resolvePath(written, start, index);
        if (!item) return undefined;
        items.push(item);
    }
    return items.length > 0 ? items : undefined;
}

/**
 * Numbers the images pasted into one editor. Numbers are never reused, so a placeholder kept in
 * prompt history still resolves to its own image.
 */
export class ImagePlaceholders {
    private readonly paths = new Map<number, string>();
    private readonly numbers = new Map<string, number>();

    /**
     * Replaces image paths with `[Image #n]` when the text holds only paths to existing files, such
     * as a pasted image or dropped files; other files keep their paths. Any other text only has
     * the images it already knows replaced.
     */
    collapse(text: string): string {
        const items = pathsByLine(text) ?? pathsByWord(text);
        if (!items) return this.collapseKnown(text);
        let collapsed = "";
        let last = 0;
        for (const { start, end, path, image } of items) {
            if (!image) continue;
            collapsed += `${text.slice(last, start)}[Image #${this.numberFor(path)}]`;
            last = end;
        }
        return collapsed + text.slice(last);
    }

    /** Replaces the paths of images numbered before; new paths stay as written. */
    collapseKnown(text: string): string {
        if (this.numbers.size === 0) return text;
        // Longest first, so a path is never cut short by another that it begins with.
        const known = [...this.numbers.keys()].sort((a, b) => b.length - a.length);
        const pattern = new RegExp(
            `(?<![\\w/])(?:${known.map(escapeRegExp).join("|")})(?![\\w/]|\\.\\w)`,
            "g",
        );
        return text.replace(pattern, (path) => `[Image #${this.numbers.get(path)}]`);
    }

    /** Replaces placeholders with their paths; a number that names no image stays as typed. */
    expand(text: string): string {
        return text.replace(
            PLACEHOLDER,
            (placeholder, number: string) => this.paths.get(Number(number)) ?? placeholder,
        );
    }

    private numberFor(path: string): number {
        const known = this.numbers.get(path);
        if (known !== undefined) return known;
        const number = this.paths.size + 1;
        this.paths.set(number, path);
        this.numbers.set(path, number);
        return number;
    }
}
