import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getCapabilities, hyperlink } from "@earendil-works/pi-tui";

const urlPattern = /https?:\/\/[^\s<>"'`|，。；：！？、」』】（）【】《》『』「」]+/g;
// File URLs cannot carry an editor location, so `:line[:column]` and `#anchor` suffixes are dropped.
const location = /(?::\d+(?:-\d+)?){1,2}$|#.*$/;

function trimUrl(value: string) {
    let url = value.replace(/[.,;:!?}"']+$/, "");
    for (const [open, close] of [
        ["(", ")"],
        ["[", "]"],
    ] as const) {
        while (url.endsWith(close) && url.split(close).length > url.split(open).length)
            url = url.slice(0, -1);
    }
    return url;
}

/** Without OSC 8 support Pi prints a link's target beside its text, so paths stay unlinked. */
export function hyperlinksEnabled(): boolean {
    return getCapabilities().hyperlinks;
}

/** The absolute path a tool means, with `~/` read as the home directory. */
export function localPath(path: string, cwd: string): string {
    return path.startsWith("~/") ? join(homedir(), path.slice(1)) : resolve(cwd, path);
}

/** A file URL for an explicit local reference to an existing file or directory. */
export function fileHref(path: string, cwd: string): string | undefined {
    const target = path.replace(location, "");
    // URI schemes, scp targets and network shares must not become local existence checks.
    if (
        !/\w/.test(target) ||
        /^[\\/]{2}/.test(path) ||
        /^[^/\\]*@[^/\\]*:/.test(path) ||
        (/^[^/\\]*:/.test(target) && !isAbsolute(target)) ||
        /[\u0000-\u001f\u007f]/.test(path)
    )
        return undefined;
    const absolute = localPath(target, cwd);
    return existsSync(absolute) ? pathToFileURL(absolute).href : undefined;
}

const wholeUrl = new RegExp(`^${urlPattern.source}$`);

/** The target for text that is exactly one complete HTTP(S) URL, with no trailing punctuation. */
export function webHref(value: string): string | undefined {
    return wholeUrl.test(value) && trimUrl(value) === value ? value : undefined;
}

/** Tool output is plain text, so Pi's Markdown autolinks do not apply. */
export function linkText(value: string): string {
    if (!hyperlinksEnabled()) return value;
    return value.replace(urlPattern, (match) => {
        const text = trimUrl(match);
        return text ? hyperlink(text, text) + match.slice(text.length) : match;
    });
}
