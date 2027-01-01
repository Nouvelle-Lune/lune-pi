import {
    DEFAULT_MAX_BYTES,
    DEFAULT_MAX_LINES,
    truncateHead,
    truncateTail,
} from "@earendil-works/pi-coding-agent";

// Keep a complete budget on either side. The join is always inside the omitted
// region, even for a single enormous line. Amortize slicing over at least one more budget.
function bounded(text: string): string {
    return text.length > 3 * DEFAULT_MAX_BYTES
        ? text.slice(0, DEFAULT_MAX_BYTES) + text.slice(-DEFAULT_MAX_BYTES)
        : text;
}

/** A log, not a screen: a redraw replaces the open line, never diagnostics already committed. */
export class LogPreview {
    private completed = "";
    private lines = 0;
    private line = "";
    private redraw: "cr" | "cursor" | undefined;
    private state: "text" | "escape" | "csi" | "string" | "end-string" = "text";
    private parameters = "";

    // Control sequences and CRLF can straddle writes. Discard control strings as they arrive,
    // without buffering their payloads or feeding a second, lossy terminal scrollback.
    append(chunk: string): void {
        let start = 0;
        for (let i = 0; i < chunk.length; i++) {
            const c = chunk[i]!;
            if (this.state === "text") {
                if (c === "\t" || (c >= " " && (c < "\x7f" || c > "\x9f"))) continue;
                this.print(chunk.slice(start, i));
                if (c === "\n") {
                    const end = this.redraw === "cr" ? "\r\n" : "\n";
                    this.completed = bounded(this.completed + this.line + end);
                    this.lines++;
                    this.line = "";
                    this.redraw = undefined;
                } else if (c === "\r") this.redraw = "cr";
                else if (c === "\b") this.line = this.line.replace(/.$/u, "");
                else if (c === "\x1b") this.state = "escape";
                else if (c === "\x9b") this.state = "csi";
                else if ("\x90\x98\x9d\x9e\x9f".includes(c)) this.state = "string";
            } else if (this.state === "escape") {
                if (c === "[") this.state = "csi";
                else if ("]PX^_".includes(c)) this.state = "string";
                else if (c >= "0") this.state = "text";
            } else if (this.state === "csi") {
                if (c >= "@" && c <= "~") {
                    if (c === "K" && (this.redraw || this.parameters === "2")) this.line = "";
                    if (c === "G" && ["", "1"].includes(this.parameters)) this.redraw = "cursor";
                    this.parameters = "";
                    this.state = "text";
                } else if (this.parameters.length < 2) this.parameters += c;
            } else if (
                c === "\x07" ||
                c === "\x9c" ||
                (this.state === "end-string" && c === "\\")
            ) {
                this.state = "text";
            } else this.state = c === "\x1b" ? "end-string" : "string";
            start = i + 1;
        }
        this.print(chunk.slice(start));
    }

    private print(text: string): void {
        if (!text) return;
        this.line = bounded(this.redraw ? text : this.line + text);
        this.redraw = undefined;
    }

    snapshot(): LogText {
        return { text: this.completed + this.line, lines: this.lines + Number(this.line !== "") };
    }
}

export interface LogText {
    text: string;
    lines: number;
}

export function logReference(
    path: string | undefined,
    error: string | undefined,
    omitted: boolean,
): string {
    if (error) return `\n\n[Could not save the full output: ${error}]`;
    if (!path) return "";
    const label = omitted ? "Output truncated. Full output" : "Full output";
    return `\n\n[${label}: ${path}]`;
}

/** Treat a fraction of a batch as a hard payload budget; status and file references are separate. */
export function excerpt(
    { text, lines }: LogText,
    maxBytes = DEFAULT_MAX_BYTES,
    maxLines = DEFAULT_MAX_LINES,
) {
    if (lines <= maxLines && Buffer.byteLength(text) <= maxBytes) return { text, omitted: false };
    const marker = `\n[... output omitted; ${lines} log lines total ...]\n`;
    const available = maxBytes - marker.length;
    if (available < 12 || maxLines < 3) return { text: "", omitted: true };
    const headBytes = Math.floor(available / 3);
    const headLines = Math.max(1, Math.floor((maxLines - 1) / 3));
    const head = truncateHead(text, { maxBytes: headBytes, maxLines: headLines });
    // Pi drops the final line ending on truncation. Reserve space to put it back.
    const end = text.endsWith("\r\n") ? "\r\n" : text.endsWith("\n") ? "\n" : "";
    const tail = truncateTail(text.slice(0, text.length - end.length), {
        maxBytes: available - headBytes - end.length,
        maxLines: maxLines - headLines - 1,
    });
    const first = head.firstLineExceedsLimit
        ? new TextDecoder().decode(Buffer.from(text).subarray(0, headBytes), { stream: true })
        : head.content;
    return { text: first + marker + tail.content + end, omitted: true };
}
