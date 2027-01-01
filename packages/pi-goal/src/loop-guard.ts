import { createHash } from "node:crypto";

import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";

import { LOOP_ENTRY, readEntries } from "./session-entries.ts";

const countsSchema = Type.Object({
    automaticRuns: Type.Integer({ minimum: 0 }),
    stalledRounds: Type.Integer({ minimum: 0 }),
});

export type LoopCounts = Static<typeof countsSchema>;

export interface RecordedToolCall {
    toolName: string;
    toolCallId?: string;
    input: unknown;
    content: unknown;
    isError?: boolean;
    details?: unknown;
    structuredContent?: unknown;
}

const NO_COUNTS: LoopCounts = { automaticRuns: 0, stalledRounds: 0 };

/**
 * Pi's codemode wrapper always places execution status and wall time in a dedicated leading block
 * separate from script output blocks.
 */
const CODEMODE_HEADER =
    /^(Script (?:completed|failed))\nWall time \d+(?:\.\d+)? seconds\nOutput:\n$/;

/** Minimum length for an echoed toolCallId to avoid colliding with ordinary short tokens in text. */
const MIN_ECHOED_CALL_ID_LENGTH = 4;

/**
 * Bounds what the host starts without the user: rounds that achieve nothing, and automatic runs.
 *
 * The counts are saved because `/reload` must not lift a limit. The results already seen are not:
 * after a reload the first repeated call counts as progress once.
 */
export class LoopGuard {
    private readonly save: (counts: LoopCounts) => void;
    private current: LoopCounts = NO_COUNTS;
    private readonly seen = new Set<string>();
    private progressed = false;

    constructor(save: (counts: LoopCounts) => void) {
        this.save = save;
    }

    get counts(): LoopCounts {
        return this.current;
    }

    restore(entries: readonly SessionEntry[]): void {
        this.current = readEntries(entries, LOOP_ENTRY, countsSchema).at(-1) ?? NO_COUNTS;
        this.seen.clear();
        this.progressed = false;
    }

    /** The user acted, so automatic work may start counting from zero. */
    reset(): void {
        this.update(NO_COUNTS);
    }

    /** A call that returns what an earlier identical call returned is not progress. */
    recordCall(call: RecordedToolCall): void {
        const digest = createHash("sha256")
            .update(
                JSON.stringify(
                    canonicalize([
                        call.toolName,
                        Boolean(call.isError),
                        call.input,
                        normalizeContent(call),
                    ]),
                ),
            )
            .digest("base64");
        if (this.seen.has(digest)) return;
        this.seen.add(digest);
        this.progressed = true;
    }

    startRound(): void {
        this.progressed = false;
    }

    endRound(explained: boolean): void {
        if (this.progressed) this.update({ ...this.current, stalledRounds: 0 });
        else if (!explained)
            this.update({ ...this.current, stalledRounds: this.current.stalledRounds + 1 });
        this.startRound();
    }

    recordAutomaticRun(): void {
        this.update({ ...this.current, automaticRuns: this.current.automaticRuns + 1 });
    }

    private update(counts: LoopCounts): void {
        if (
            counts.automaticRuns === this.current.automaticRuns &&
            counts.stalledRounds === this.current.stalledRounds
        )
            return;
        this.current = counts;
        this.save(counts);
    }
}

function normalizeContent(call: RecordedToolCall): unknown {
    // Only the producer knows which parts of its presentation vary between identical observations.
    const key = isRecord(call.details) ? call.details.luneProgressKey : undefined;
    if (typeof key === "string" && key.length > 0) return { luneProgressKey: key };
    if (!Array.isArray(call.content)) return call.content;
    const replacements = collectStructuralEphemerals(call);
    const isCodemode = call.toolName === "codemode";
    if (replacements.length === 0 && !isCodemode) return call.content;
    return call.content.map((block, index) => {
        if (!isRecord(block) || block.type !== "text" || typeof block.text !== "string") {
            return block;
        }
        let text = block.text;
        if (isCodemode && index === 0) {
            text = text.replace(CODEMODE_HEADER, "$1\nWall time <wallTime> seconds\nOutput:\n");
        }
        for (const [needle, token] of replacements) {
            text = text.replaceAll(needle, token);
        }
        return text === block.text ? block : { ...block, text };
    });
}

/**
 * Extracts per-invocation ephemeral strings that Pi or a tool explicitly declares in structured
 * metadata (spilled full-output paths and echoed tool call IDs), never guessing from raw log text.
 */
function collectStructuralEphemerals(call: RecordedToolCall): [string, string][] {
    const replacements: [string, string][] = [];
    const seenNeedles = new Set<string>();
    const add = (needle: unknown, token: string): void => {
        if (typeof needle !== "string" || needle.length === 0 || seenNeedles.has(needle)) return;
        seenNeedles.add(needle);
        replacements.push([needle, token]);
    };

    if (isRecord(call.details)) add(call.details.fullOutputPath, "\u0000fullOutputPath\u0000");
    if (isRecord(call.structuredContent))
        add(call.structuredContent.full_output_path, "\u0000fullOutputPath\u0000");

    if (
        typeof call.toolCallId === "string" &&
        call.toolCallId.length >= MIN_ECHOED_CALL_ID_LENGTH &&
        (hasExactStringProperty(call.details, call.toolCallId) ||
            hasExactStringProperty(call.structuredContent, call.toolCallId))
    ) {
        add(call.toolCallId, "\u0000toolCallId\u0000");
    }

    return replacements;
}

function hasExactStringProperty(value: unknown, target: string, depth = 0): boolean {
    if (depth > 3 || value === null || typeof value !== "object") return false;
    if (Array.isArray(value))
        return value.some(
            (item) => item === target || hasExactStringProperty(item, target, depth + 1),
        );
    for (const entry of Object.values(value)) {
        if (entry === target || hasExactStringProperty(entry, target, depth + 1)) return true;
    }
    return false;
}

function canonicalize(value: unknown): unknown {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(canonicalize);
    const out: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value).sort()) {
        const entry = (value as Record<string, unknown>)[key];
        if (entry !== undefined) out[key] = canonicalize(entry);
    }
    return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
