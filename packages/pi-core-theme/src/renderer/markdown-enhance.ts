import {
    SettingsManager,
    type ExtensionAPI,
    type MarkdownTransformContext,
} from "@earendil-works/pi-coding-agent";
import { render as renderMermaid, sourceBox } from "grok-mermaid";
import { fileHref, hyperlinksEnabled, webHref } from "../utils/links.ts";

const diagrams = new Map<string, ReturnType<typeof renderMermaid> | undefined>();
const MAX_DIAGRAMS = 48;
const MAX_DIAGRAM_CHARACTERS = 32_000;
const dialects: Record<string, string> = {
    statediagram: "stateDiagram",
    "statediagram-v2": "stateDiagram-v2",
    classdiagram: "classDiagram",
    "classdiagram-v2": "classDiagram",
    erdiagram: "erDiagram",
    sequencediagram: "sequenceDiagram",
};
const admonitions: Record<string, string> = {
    NOTE: "[i]",
    TIP: "[+]",
    IMPORTANT: "[!]",
    WARNING: "[!]",
    CAUTION: "[X]",
};
const protectedInline = /(`+).*?\1|!?\[[^\]]*\](?:\([^\n]*?\)|\[[^\]]*\])|https?:\/\/[^\s<>`]+/gi;
// Pi introduced session-relative file links with its link URL setting.
const nativeFileLinks = "getShowLinkUrls" in SettingsManager.prototype;

interface FileLinks {
    cwd: string;
    native: boolean;
}

/** Pi renders code spans as plain code, even when the entire span names a file or URL. */
function linkProtected(segment: string, links: FileLinks | undefined): string {
    if (!links) return segment;
    const { cwd } = links;
    const code = /^(`+)(.*?)\1$/.exec(segment)?.[2]?.trim();
    if (code !== undefined) {
        // The whole span must be one URL or name an existing path; command arguments are never scanned.
        const href =
            webHref(code) ??
            (/\/|\.[A-Za-z\d]+(?::[\d:-]+|#.*)?$/.test(code) && fileHref(code, cwd));
        return href ? `[${segment}](<${href}>)` : segment;
    }
    // Older Pi sends relative hrefs directly to the terminal. Native resolution needs the original href.
    if (links.native || !segment.startsWith("[")) return segment;
    const link = /^(\[[^\]]*\]\()<?([^\s<>()]+)>?((?:\s[^)]*)?\))$/.exec(segment);
    // `name:<digits>` is a path location such as `README.md:12`, not a URL scheme.
    if (!link || /^[a-z][a-z\d+.-]*:(?!\d)/i.test(link[2]!)) return segment;
    const href = fileHref(link[2]!, cwd);
    return href ? `${link[1]}<${href}>${link[3]}` : segment;
}
function prose(value: string, links: FileLinks | undefined): string {
    if (!/[`①-⑳]/.test(value) && (!links || links.native || !value.includes("]("))) return value;
    const convert = (text: string) =>
        text.replace(/[①-⑳]/g, (character) => `(${character.codePointAt(0)! - 0x2460 + 1})`);
    let start = 0;
    const parts: string[] = [];
    for (const match of value.matchAll(protectedInline)) {
        parts.push(convert(value.slice(start, match.index)), linkProtected(match[0], links));
        start = match.index + match[0].length;
    }
    parts.push(convert(value.slice(start)));
    return parts.join("");
}
function codeSpan(line: string): string {
    const content = line || "\u00a0";
    const length = Math.max(0, ...Array.from(content.matchAll(/`+/g), (match) => match[0].length));
    const fence = "`".repeat(length + 1);
    const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
    return `${fence}${padding}${content}${padding}${fence}`;
}
function diagram(source: string, width: number): string[] {
    let art = diagrams.get(source);
    if (source.length > MAX_DIAGRAM_CHARACTERS)
        return ["```", ...sourceBox(source, Math.max(8, width - 2)).plain, "```"];
    if (!diagrams.has(source)) {
        try {
            art = renderMermaid(source);
        } catch {
            art = undefined;
        }
        diagrams.set(source, art);
        if (diagrams.size > MAX_DIAGRAMS) diagrams.delete(diagrams.keys().next().value!);
    }
    if (!art) return ["```", ...sourceBox(source, Math.max(8, width - 2)).plain, "```"];
    if (art.width > width)
        return ["```", ...sourceBox(source, Math.max(8, width - 2)).plain, "```"];
    return [art.plain.map(codeSpan).join("  \n")];
}
export function clearMarkdownCache() {
    diagrams.clear();
}

/** Code, existing links and streaming-incomplete structures must never be rewritten as prose. */
export function transformMarkdown(
    markdown: string,
    context: MarkdownTransformContext,
    files: FileLinks = { cwd: process.cwd(), native: nativeFileLinks },
): string {
    if (context.isStreaming || context.messageType === "assistant-thinking") return markdown;
    const links = hyperlinksEnabled() ? files : undefined;
    const lines = markdown.split("\n");
    const output: string[] = [];
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        const fence = /^( {0,3}(?:>[ \t]?)*)(`{3,}|~{3,})\s*([^\s]*)[^\n]*$/.exec(line);
        if (fence) {
            const prefix = fence[1]!;
            const marker = fence[2]!;
            const label = fence[3]!;
            const closing = new RegExp(
                `^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${marker[0]}{${marker.length},}\\s*$`,
            );
            let end = index + 1;
            while (end < lines.length && !closing.test(lines[end]!)) end++;
            const closed = end < lines.length;
            if (closed && dialects[label.toLowerCase()]) {
                const source = lines
                    .slice(index + 1, end)
                    .map((entry) => (entry.startsWith(prefix) ? entry.slice(prefix.length) : entry))
                    .join("\n");
                const typed = `${dialects[label.toLowerCase()]}\n${source}`;
                output.push(
                    ...diagram(typed, context.availableWidth ?? 80).map((entry) => prefix + entry),
                );
            } else output.push(...lines.slice(index, closed ? end + 1 : lines.length));
            index = closed ? end : lines.length;
            continue;
        }
        const alert = /^>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(line);
        if (alert) {
            const name = alert[1]!.toUpperCase();
            output.push(
                `> **${admonitions[name]} ${name}**${alert[2] ? ` ${prose(alert[2], links)}` : ""}`,
            );
        } else output.push(prose(line, links));
    }
    return output.join("\n");
}

export default function markdownEnhance(pi: ExtensionAPI, sessionCwd: () => string | undefined) {
    pi.registerMarkdownTransformer((markdown, context) => {
        const cwd = sessionCwd();
        return cwd === undefined
            ? markdown
            : transformMarkdown(markdown, context, { cwd, native: nativeFileLinks });
    });
}
