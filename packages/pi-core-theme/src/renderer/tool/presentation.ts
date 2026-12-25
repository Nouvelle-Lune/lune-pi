import type { Theme } from "@earendil-works/pi-coding-agent";
import { hyperlink, visibleWidth } from "@earendil-works/pi-tui";
import { config } from "../../config/config.ts";
import type {
    LuneActivityTold,
    LuneTone,
    LuneToolHeadingPresentation,
    LuneToolPresenter,
    LuneToolPresenterContext,
    LuneToolSubject,
    LuneVoice,
} from "@lune_99/pi-lune-extensions-core/theme";
import {
    meta,
    normalizeTone,
    SEPARATOR,
    stageText,
    statusMark,
    toolStage,
    type Stage,
} from "../../ui/style.ts";
import { sanitizeToolResultText } from "../../utils/tool-result-sanitize.ts";
import type { CallStatus } from "./activity.ts";
import { fitSummary, singleLine } from "./summary.ts";

export function safePresenterCall<T>(present: () => T): T | undefined {
    try {
        return present();
    } catch {
        return undefined;
    }
}

export function presentToolHeading(
    theme: Theme,
    presenter: LuneToolPresenter | undefined,
    context: LuneToolPresenterContext,
): LuneToolHeadingPresentation | undefined {
    return safePresenterCall(() => {
        const heading = presenter?.presentHeading?.(context);
        if (!heading) return undefined;
        const { stage, status, summary, detail, detailTone } = heading;
        const subjects = presenterSubjects(heading.subjects);
        const told = presenterTold(heading.told);
        const voice = cleanVoice(heading.voice);
        if (
            stage === undefined &&
            status === undefined &&
            summary === undefined &&
            detail === undefined &&
            subjects === undefined &&
            told === undefined &&
            voice === undefined
        )
            return undefined;
        return {
            stage,
            status,
            summary: summary === undefined ? undefined : singleLine(summary),
            detail: detail === undefined ? undefined : presenterDetail(theme, detail, detailTone),
            subjects,
            told,
            voice,
        };
    });
}

/** Subjects with an id, their text on one line; none at all reads as a call without subjects. */
function presenterSubjects(
    subjects: readonly LuneToolSubject[] | undefined,
): readonly LuneToolSubject[] | undefined {
    const known = subjects
        ?.filter(({ id }) => !!id)
        .map(({ id, label, status, detail }) => ({
            id,
            status,
            label: singleLine(label) || undefined,
            detail: singleLine(detail) || undefined,
        }));
    return known?.length ? known : undefined;
}

/** The owner's words for a step, once it names a verb and a noun to count. */
function presenterTold(told: LuneActivityTold | undefined): LuneActivityTold | undefined {
    const verb = singleLine(told?.verb);
    const one = singleLine(told?.one);
    if (!verb || !one) return undefined;
    return {
        verb,
        live: singleLine(told?.live) || undefined,
        one,
        many: singleLine(told?.many) || undefined,
    };
}

const TAB = "   ";
const textBlock = (value: unknown) =>
    typeof value === "string" ? sanitizeToolResultText(value).replace(/\t/g, TAB).trim() : "";
const voiceTone = (value: LuneTone | undefined) =>
    value === undefined ? undefined : normalizeTone(value);

/** A voice with every text safe to draw; none at all without a name, a mark or anything to tell. */
export function cleanVoice(voice: LuneVoice | undefined): LuneVoice | undefined {
    if (!voice) return undefined;
    const { change } = voice;
    const from = textBlock(change?.from);
    const to = textBlock(change?.to);
    const items = Array.isArray(voice.items) ? voice.items.map(textBlock).filter(Boolean) : [];
    const clean: LuneVoice = {
        name: singleLine(voice.name),
        mark: singleLine(voice.mark),
        markTone: voiceTone(voice.markTone),
        quiet: voice.quiet === true,
        place: voice.place === "opens" || voice.place === "closes" ? voice.place : undefined,
        status: singleLine(voice.status) || undefined,
        tone: voiceTone(voice.tone),
        text: textBlock(voice.text) || undefined,
        about: singleLine(voice.about) || undefined,
        right: singleLine(voice.right) || undefined,
        sentAt: Number.isFinite(voice.sentAt) ? voice.sentAt : undefined,
        items: items.length ? items : undefined,
        itemTone: voiceTone(voice.itemTone),
        change: from && to ? { from, to } : undefined,
        heading: textBlock(voice.heading) || undefined,
    };
    const told = clean.status || clean.text || clean.about || clean.items || clean.change;
    return clean.name && clean.mark && told ? clean : undefined;
}

function presenterDetail(theme: Theme, detail: string, tone?: LuneTone): string {
    if (!detail) return "";
    if (!detail.includes("\x1b[")) {
        const text = singleLine(detail);
        return text && tone !== undefined ? theme.fg(normalizeTone(tone, "dim"), text) : text;
    }
    // Preserve the presenter's SGR styles while removing terminal controls that move the cursor.
    return detail
        .replace(/[\r\n\t]+/g, " ")
        .replace(/\x1b\[[0-9;:]*m|[\x00-\x1f\x7f-\x9f]/g, (part) => (part.length > 1 ? part : ""))
        .trim();
}

export function formatDuration(milliseconds: number | undefined): string {
    if (milliseconds === undefined) return "";
    const seconds = milliseconds / 1000;
    return seconds < 1
        ? `${Math.round(milliseconds)}ms`
        : seconds < 60
          ? `${seconds.toFixed(1)}s`
          : `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

/** A summary's width cap when the Label clip setting is left at 0. */
const DEFAULT_LABEL_CLIP = 80;
export const labelClip = () => config.toolLabelClip || DEFAULT_LABEL_CLIP;

// Cards and call trees share one row: mark, name, summary, then outcome metadata beside the command.
export function renderToolLine(
    theme: Theme,
    width: number,
    call: {
        name: string;
        summary: string;
        status: CallStatus;
        stage?: Stage;
        bold?: boolean;
        durationMs?: number;
        detail?: string;
        /** Links the summary after clipping, which would otherwise cut the OSC 8 sequence. */
        href?: string;
    },
    prefix = "",
    align: "inline" | "right" = "inline",
): string {
    const stage = call.stage ?? toolStage(call.name);
    const baseName = stage ? stageText(theme, stage, call.name) : theme.fg("toolTitle", call.name);
    const name = call.bold ? theme.bold(baseName) : baseName;
    const title = `${prefix}${statusMark(call.status, theme)} ${name}`;
    const tail = meta(theme, [call.detail, formatDuration(call.durationMs)]);
    const gapWidth = align === "right" ? 2 : visibleWidth(SEPARATOR);
    const tailWidth = tail ? gapWidth + visibleWidth(tail) : 0;
    const room = Math.max(0, width - visibleWidth(title) - tailWidth - 2);
    const summary = fitSummary(call.summary, room, labelClip());
    const text = theme.fg("muted", summary);
    const head = summary ? `${title}  ${call.href ? hyperlink(text, call.href) : text}` : title;
    if (!tail) return head;
    if (align === "right") {
        const gap = width - visibleWidth(head) - visibleWidth(tail);
        if (gap >= 2) return `${head}${" ".repeat(gap)}${tail}`;
    }
    return `${head}${theme.fg("dim", SEPARATOR)}${tail}`;
}

/** Only non-zero outcomes that need attention; empty parts are dropped by `meta`. */
export function attentionCounts(theme: Theme, statuses: readonly CallStatus[]): string[] {
    const count = (status: CallStatus) => statuses.filter((value) => value === status).length;
    const running = count("running");
    const waiting = count("waiting");
    const failed = count("failed");
    const cancelled = count("cancelled");
    return [
        running ? theme.fg("muted", `${running} running`) : "",
        waiting ? theme.fg("warning", `${waiting} waiting`) : "",
        failed ? theme.fg("error", `${failed} failed`) : "",
        cancelled ? `${cancelled} cancelled` : "",
    ];
}

/** Totals lead; only non-zero outcomes that need attention follow. */
export function callCounts(theme: Theme, statuses: readonly CallStatus[]): string {
    return meta(theme, [
        `${statuses.length} ${statuses.length === 1 ? "call" : "calls"}`,
        ...attentionCounts(theme, statuses),
    ]);
}
