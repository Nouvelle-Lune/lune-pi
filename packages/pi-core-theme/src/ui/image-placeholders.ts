import { statSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The image types Pi's read tool shows the model. */
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"]);
const placeholder = (number: number) => `[Image #${number}]`;
const PLACEHOLDER = /\[Image #(\d+)\]/g;
/**
 * A placeholder on its way through Markdown, which would read `[Image #1]: text` as a link
 * definition and drop it. The no-break space keeps it on one line.
 */
const sentToken = (number: number) => `⟦Image\u00a0#${number}⟧`;
const SENT_TOKEN = /⟦Image\u00a0#(\d+)⟧/g;
const TOKENS_ALONE = `(?:${SENT_TOKEN.source}[ \\t]*)+`;
/** A line of images only, right above another one. */
const IMAGES_ABOVE_IMAGES = new RegExp(`^(${TOKENS_ALONE})\\n(?=${TOKENS_ALONE}$)`, "gm");
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CODE_SPAN_OR_PROSE = /(`+).*?\1|[^`]+/g;
const EXTENSIONS = [...IMAGE_EXTENSIONS].map((extension) => extension.slice(1)).join("|");
const ROOT = String.raw`(?:file://|~/|/|[A-Za-z]:[\\/])`;
/**
 * An absolute image path in prose: quoted, or one word with its spaces escaped. Text in a script
 * without spaces may touch it, but not ASCII, which would make it part of a link, code or a longer
 * path.
 */
const IMAGE_IN_PROSE = new RegExp(
    String.raw`(?<![!-~])(?:(["'])(${ROOT}(?:(?!\1).)*?\.(?:${EXTENSIONS}))\1` +
        String.raw`|(${ROOT}(?:\\.|[^\s\\"'${"`"}])*?\.(?:${EXTENSIONS})))(?![\w/\\-]|\.\w)`,
    "gi",
);
/** Two paths pasted without a space between them name no file. */
const RUN_TOGETHER = new RegExp(`\\.(?:${EXTENSIONS})[\\\\/]`, "i");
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

/** The absolute path that an absolute, `~/` or `file://` path names. */
function absolutePath(written: string): string | undefined {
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
    return isAbsolute(path) ? path : undefined;
}

const isImagePath = (path: string) => IMAGE_EXTENSIONS.has(extname(path).toLowerCase());

/** `statSync` throws for text that is too long to be a path, such as a pasted slash command. */
function readStats(path: string): Stats | undefined {
    try {
        return statSync(path, { throwIfNoEntry: false });
    } catch {
        return undefined;
    }
}

/** Resolves a path to an existing file or directory. */
function resolvePath(written: string, start: number, end: number): PathItem | undefined {
    const path = absolutePath(written);
    if (!path) return undefined;
    const stats = readStats(path);
    if (!stats) return undefined;
    const image = stats.isFile() && isImagePath(path);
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
 * Numbers the images of one session. Numbers are never reused, so a placeholder kept in prompt
 * history still resolves to its own image.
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
            collapsed += `${text.slice(last, start)}${placeholder(this.numberFor(path))}`;
            last = end;
        }
        return collapsed + text.slice(last);
    }

    /** Replaces the paths of images numbered before; new paths stay as written. */
    collapseKnown(text: string, show = placeholder): string {
        if (this.numbers.size === 0) return text;
        // Longest first, so a path is never cut short by another that it begins with.
        const known = [...this.numbers.keys()].sort((a, b) => b.length - a.length);
        const pattern = new RegExp(
            `(?<![\\w/])(?:${known.map(escapeRegExp).join("|")})(?![\\w/]|\\.\\w)`,
            "g",
        );
        return text.replace(pattern, (path) => show(this.numbers.get(path)!));
    }

    /** Replaces placeholders with their paths; a number that names no image stays as typed. */
    expand(text: string): string {
        return text.replace(
            PLACEHOLDER,
            (written, number: string) => this.paths.get(Number(number)) ?? written,
        );
    }

    /**
     * Replaces the image paths of a sent message, wherever they stand in its prose, with tokens
     * for `paintSent`. Images on lines right below each other share one line. A pasted image is a
     * temporary file, often gone when its session reopens, so a path counts by its name alone.
     * Code keeps its paths.
     */
    collapseSent(text: string): string {
        let fence: string | undefined;
        const lines = text.split("\n").map((line) => {
            const [, mark, info = ""] = CODE_FENCE.exec(line) ?? [];
            if (fence) {
                if (mark?.startsWith(fence) && !info.trim()) fence = undefined;
                return line;
            }
            fence = mark;
            return mark ? line : this.collapseProse(line);
        });
        return lines.join("\n").replace(IMAGES_ABOVE_IMAGES, "$1 ");
    }

    private collapseProse(line: string): string {
        const token = (path: string) => sentToken(this.numberFor(path));
        // Only an existing file tells a path with spaces from a sentence that starts with a path.
        const written = line.trim();
        const whole = isImagePath(written) ? resolvePath(written, 0, written.length) : undefined;
        if (whole?.image) return token(whole.path);
        const collapse = (prose: string) =>
            this.collapseKnown(prose, sentToken).replace(
                IMAGE_IN_PROSE,
                (match, _quote: string | undefined, quoted: string | undefined, word: string) => {
                    const path = absolutePath(
                        quoted ?? (BACKSLASH_ESCAPES ? word.replace(/\\(.)/g, "$1") : word),
                    );
                    return path && !RUN_TOGETHER.test(path) ? token(path) : match;
                },
            );
        return line.replace(CODE_SPAN_OR_PROSE, (part) =>
            part.startsWith("`") ? part : collapse(part),
        );
    }

    /** Draws the tokens `collapseSent` left in a rendered line. */
    paintSent(line: string, paint: (label: string, path: string) => string): string {
        return line.replace(SENT_TOKEN, (token, number: string) => {
            const path = this.paths.get(Number(number));
            return path === undefined ? token : paint(placeholder(Number(number)), path);
        });
    }

    /** What an image already numbered goes by. */
    label(path: string): string | undefined {
        const number = this.numbers.get(path);
        return number === undefined ? undefined : placeholder(number);
    }

    clear(): void {
        this.paths.clear();
        this.numbers.clear();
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

// Pi owns one interactive transcript per process, so its input box, sent messages and tool rows
// call an image by the same number.
export const sessionImages = new ImagePlaceholders();
