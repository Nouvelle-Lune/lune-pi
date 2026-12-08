/**
 * Lune presentation of the question tools, plus the live lookups of what Core Theme publishes.
 *
 * Core Theme may load before or after this package, be switched off, or be reloaded, so the whole
 * coordination is a `globalThis` symbol and every lookup happens per render. The package never
 * imports Core Theme; these structural declarations are the contract. Without the theme the tools
 * and the panel keep their own standalone rendering.
 */
import type { Theme, ThemeBg } from "@earendil-works/pi-coding-agent";
import {
    stripTerminalSequences,
    truncateToWidth,
    type Color,
    type Component,
} from "@earendil-works/pi-tui";

import { formatAnswer, singleLine } from "../core/question-format.ts";
import type { AskQuestionAnswer } from "../core/question-types.ts";
import type { AskUserQuestionsDetails } from "../tools/ask-user-questions.ts";
import type { WithdrawUserQuestionsDetails } from "../tools/withdraw-user-questions.ts";

/** Published by Core Theme only while it draws the transcript; absent means the theme is off. */
export const LUNE_THEME_RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");

/** Core Theme hosts tool presenters here; whichever side loads first creates the registry. */
export const LUNE_TOOL_PRESENTERS = Symbol.for("@lune_99/pi-core-theme/tool-presenter/v1");

export type LuneStage = "thinking" | "search" | "read" | "edit" | "run" | "agent";
export type LuneActivityStatus = "running" | "done" | "failed" | "cancelled" | "waiting";
export type LuneTone = "text" | "muted" | "dim" | "accent" | "success" | "warning" | "error";
export type LuneSurface = "surfaceRaised" | "surfaceActive";

export interface LuneToolMetaItem {
    readonly label: string;
    readonly value: string;
    readonly tone?: LuneTone;
}

export interface LuneToolFieldItem {
    readonly label: string;
    readonly value: string;
    readonly tone?: LuneTone;
}

export interface LuneToolQaItem {
    readonly header?: string;
    readonly question: string;
    readonly answer?: string;
    readonly answerTone?: LuneTone;
}

export type LuneToolBlock =
    | { readonly kind: "meta"; readonly items: readonly LuneToolMetaItem[] }
    | { readonly kind: "section"; readonly title: string }
    | { readonly kind: "fields"; readonly items: readonly LuneToolFieldItem[] }
    | { readonly kind: "qa"; readonly items: readonly LuneToolQaItem[] }
    | { readonly kind: "markdown"; readonly text: string; readonly maxLines?: number }
    | {
          readonly kind: "text";
          readonly text: string;
          readonly tone?: LuneTone;
          readonly maxLines?: number;
      };

export interface LuneToolPresenterContext {
    readonly toolName: string;
    readonly args: Readonly<Record<string, unknown>>;
    readonly cwd?: string;
    readonly isPartial: boolean;
    readonly isError: boolean;
    readonly result?: {
        readonly content: readonly { readonly type: string; readonly text?: string }[];
        readonly details?: unknown;
    };
}

export interface LuneToolHeadingPresentation {
    /** Optional 6-stage color override for the tool name. */
    readonly stage?: LuneStage;
    /** Optional semantic status override; `waiting` drives the amber `?` mark. */
    readonly status?: LuneActivityStatus;
    /** A single-line summary that replaces the generic one. */
    readonly summary?: string;
    /** Right-aligned metadata replacing `N lines`; `""` suppresses that fact. */
    readonly detail?: string;
    readonly detailTone?: LuneTone;
}

export interface LuneToolExpandedPresentation {
    readonly blocks: readonly LuneToolBlock[];
    readonly fullOutput?: { readonly title?: string; readonly text: string };
}

export interface LuneToolPresenter {
    readonly version: 1;
    presentHeading?(context: LuneToolPresenterContext): LuneToolHeadingPresentation | undefined;
    presentExpanded?(context: LuneToolPresenterContext): LuneToolExpandedPresentation | undefined;
}

export interface LuneToolPresenterRegistry {
    readonly version: 1;
    readonly presenters: Map<string, LuneToolPresenter>;
}

/** A transcript record: a heading plus the structured blocks Core Theme renders under it. */
export interface LuneRecord {
    readonly title: string;
    readonly stage?: LuneStage;
    readonly status: LuneActivityStatus;
    readonly summary?: string;
    readonly detail?: string;
    readonly detailTone?: LuneTone;
    readonly blocks: readonly LuneToolBlock[];
    readonly collapsedBlocks?: readonly LuneToolBlock[];
    readonly fullOutput?: { readonly title?: string; readonly text: string };
}

/** Core Theme's palette-bound tokens, for surfaces that draw before a card exists. */
export interface LuneThemeTokens {
    stageColor(stage: LuneStage): Color;
    stageText(stage: LuneStage, text: string): string;
    inkColor(): Color;
    inkText(text: string): string;
    controlBorderColor(): Color;
    surface(layer: LuneSurface): Color | ThemeBg;
    paintRow(line: string, layer: LuneSurface): string;
}

/** The part of Core Theme's renderer contract this package uses; Core Theme is never a dependency. */
export interface LuneThemeRenderer {
    readonly version: 1;
    renderRecord?(
        record: LuneRecord,
        options: {
            expanded: boolean;
            /** Lets the theme remember what a click opened; pi rebuilds message components often. */
            key?: object;
        },
        theme: Theme,
    ): Component;
    tokens?(theme: Theme): LuneThemeTokens;
}

const hosts = globalThis as Record<symbol, unknown>;

/** A question as a heading or a Q&A row shows it; corrupt entries are dropped. */
export interface PresentedQuestion {
    readonly header?: string;
    readonly question: string;
    /** Option labels, so an answered row can name the chosen option. */
    readonly options?: { label: string }[];
}

/**
 * The persisted results and the session replays are plain JSON.
 *
 * A partial answer list's holes come back as `null`, a restored question can be any shape at all,
 * and a release can write a field this one does not know. The readers below take `unknown` and
 * return only values the presenters and the message renderer can use, so replayed data never
 * throws in a renderer.
 */
export function readQuestions(value: unknown): PresentedQuestion[] {
    return Array.isArray(value)
        ? value
              .map((question: unknown) => readQuestion(question))
              .filter((question): question is PresentedQuestion => question !== undefined)
        : [];
}

/** A replayed answer, or undefined for a hole: `null`, `{}` and an empty choice all mean none. */
export function readAnswer(value: unknown): AskQuestionAnswer | undefined {
    if (!value || typeof value !== "object") {
        return undefined;
    }

    const record = value as { readonly selectedIndexes?: unknown; readonly customText?: unknown };
    const selectedIndexes = Array.isArray(record.selectedIndexes)
        ? record.selectedIndexes.filter(
              (index): index is number =>
                  typeof index === "number" && Number.isInteger(index) && index >= 0,
          )
        : [];
    const customText = typeof record.customText === "string" ? record.customText : "";
    const written = customText.trim().length > 0;

    if (!written && selectedIndexes.length === 0) {
        return undefined;
    }

    return written ? { selectedIndexes, customText } : { selectedIndexes };
}

/** The answers of a persisted request, aligned with its questions after a JSON replay. */
export function readAnswers(value: unknown): (AskQuestionAnswer | undefined)[] {
    return Array.isArray(value) ? value.map((answer: unknown) => readAnswer(answer)) : [];
}

/**
 * Answers that carry a choice or written text; a hole or an empty answer settles nothing.
 *
 * A settled request without an answer list was answered in full: only its text is missing.
 */
export function answeredCount(questions: readonly PresentedQuestion[], answers: unknown): number {
    if (!Array.isArray(answers)) {
        return questions.length;
    }

    return questions.reduce(
        (count, _question, index) => (hasAnswer(answers[index]) ? count + 1 : count),
        0,
    );
}

/** The breadcrumb of a settled answer message: up to three question labels. */
export function answerSummary(questions: unknown): string {
    return joinQuestionLabels(
        readQuestions(questions)
            .map((question) => questionLabel(question))
            .filter((label) => label.length > 0),
    );
}

function hasAnswer(value: unknown): boolean {
    return readAnswer(value) !== undefined;
}

function readQuestion(value: unknown): PresentedQuestion | undefined {
    if (!value || typeof value !== "object") {
        return undefined;
    }

    const record = value as {
        readonly header?: unknown;
        readonly question?: unknown;
        readonly options?: unknown;
    };
    const question = typeof record.question === "string" ? record.question.trim() : "";

    if (question.length === 0) {
        return undefined;
    }

    const header = readText(record.header);
    const options = readOptionLabels(record.options);

    return {
        ...(header === undefined ? {} : { header }),
        question,
        ...(options === undefined ? {} : { options }),
    };
}

/** Labels keep their option indexes: a partly corrupt list is dropped rather than renumbered. */
function readOptionLabels(value: unknown): { label: string }[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }

    const options: { label: string }[] = [];

    for (const option of value) {
        const label =
            option && typeof option === "object"
                ? readText((option as { readonly label?: unknown }).label)
                : undefined;

        if (label === undefined) {
            return undefined;
        }

        options.push({ label });
    }

    return options.length === 0 ? undefined : options;
}

/** A one-line string, or undefined for anything else, so a heading or meta value is never blank. */
function readText(value: unknown): string | undefined {
    const text = typeof value === "string" ? singleLine(value) : "";

    return text.length === 0 ? undefined : text;
}

/**
 * Register on the global registry, or on the one an earlier load left. Core Theme may load before
 * or after this package, so the registry is created by whichever side arrives first.
 */
export function registerToolPresenter(name: string, presenter: LuneToolPresenter): () => void {
    let registry = hosts[LUNE_TOOL_PRESENTERS] as LuneToolPresenterRegistry | undefined;

    if (!registry || registry.version !== 1 || !(registry.presenters instanceof Map)) {
        registry = { version: 1, presenters: new Map() };
        Object.defineProperty(hosts, LUNE_TOOL_PRESENTERS, {
            value: registry,
            configurable: true,
        });
    }

    registry.presenters.set(name, presenter);

    return () => {
        if (registry.presenters.get(name) === presenter) {
            registry.presenters.delete(name);
        }
    };
}

export function lookupToolPresenter(name: string): LuneToolPresenter | undefined {
    const registry = hosts[LUNE_TOOL_PRESENTERS] as LuneToolPresenterRegistry | undefined;

    return registry?.version === 1 && registry.presenters instanceof Map
        ? registry.presenters.get(name)
        : undefined;
}

/** Looked up on every render: the theme can be switched while a surface stays on screen. */
export function luneThemeRenderer(): LuneThemeRenderer | undefined {
    const renderer = hosts[LUNE_THEME_RENDERER] as LuneThemeRenderer | undefined;

    return renderer?.version === 1 ? renderer : undefined;
}

/** Core Theme's tokens, or none while the theme is off; a malformed one never breaks a surface. */
export function luneThemeTokens(theme: Theme): LuneThemeTokens | undefined {
    const renderer = luneThemeRenderer();

    if (!renderer?.tokens) {
        return undefined;
    }

    try {
        return renderer.tokens(theme) ?? undefined;
    } catch {
        return undefined;
    }
}

/**
 * The presenters, registered as one set. Several sessions in one process share this module but
 * own separate loads, and the registry holds one presenter per tool name: a load that released
 * its copy on shutdown would take the tools away from the sessions that are still running.
 */
let presenterLease: { release: () => void; sessions: number } | undefined;

/** Hold the presenters for one session; the returned release is idempotent. */
export function acquireQuestionToolPresenters(): () => void {
    if (!presenterLease) {
        presenterLease = { release: registerQuestionToolPresenters(), sessions: 0 };
    }

    const lease = presenterLease;
    lease.sessions += 1;

    let released = false;

    return () => {
        if (released) {
            return;
        }

        released = true;
        lease.sessions -= 1;

        if (lease.sessions > 0) {
            return;
        }

        if (presenterLease === lease) {
            presenterLease = undefined;
        }

        lease.release();
    };
}

/** Register both question tools; the returned release removes only what this call registered. */
export function registerQuestionToolPresenters(): () => void {
    const releases = [
        registerToolPresenter("ask_user_questions", askPresenter),
        registerToolPresenter("withdraw_user_questions", withdrawPresenter),
    ];

    return () => {
        for (const release of releases.reverse()) {
            release();
        }
    };
}

/** How many question headers a heading names before it counts the rest. */
const SUMMARY_HEADERS = 3;
/** Longest question text that stands in for a missing header. */
const FALLBACK_HEADER_CHARS = 24;
/** Longest request id repeated in the heading of a withdrawal. */
const REQUEST_ID_CHARS = 40;

const askPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context): LuneToolHeadingPresentation {
        const details = askDetails(context);
        const summary = askSummary(context.args);
        const count = rawQuestionCount(context.args);

        switch (details?.status) {
            case "waiting":
            case "pending":
                return {
                    stage: "agent",
                    summary,
                    status: "waiting",
                    detail: count > 0 ? `${count} waiting · /question` : "waiting · /question",
                    detailTone: "warning",
                };
            case "interrupted":
                return {
                    stage: "agent",
                    summary,
                    status: "waiting",
                    detail: "interrupted · /question",
                    detailTone: "warning",
                };
            case "answered": {
                const total = details.questions.length;
                const answered = answeredCount(details.questions, details.answers);

                return {
                    stage: "agent",
                    summary,
                    status: "done",
                    detail: `${answered}/${total} answered`,
                    detailTone: "success",
                };
            }
            case "skipped":
                return {
                    stage: "agent",
                    summary,
                    status: "done",
                    detail: "skipped",
                    detailTone: "warning",
                };
            case "unavailable":
                return {
                    stage: "agent",
                    summary,
                    status: "failed",
                    detail: "unavailable",
                    detailTone: "error",
                };
        }

        // The call is drawn while the model still streams its arguments.
        return context.isPartial
            ? {
                  stage: "agent",
                  summary,
                  status: "running",
                  detail: context.args.mode === "block" ? "block" : undefined,
              }
            : { stage: "agent", summary };
    },

    presentExpanded(context): LuneToolExpandedPresentation {
        const details = askDetails(context);

        if (details?.status === "answered" || details?.status === "skipped") {
            const meta: LuneToolMetaItem[] = [
                {
                    label: "status",
                    value: details.status,
                    tone: details.status === "answered" ? "success" : "warning",
                },
                { label: "questions", value: String(details.questions.length) },
            ];

            // A replayed or older result may have no id; an empty meta value would draw a blank.
            if (details.requestId !== undefined) {
                meta.push({ label: "request", value: details.requestId, tone: "dim" });
            }

            return {
                blocks: [
                    { kind: "meta", items: meta },
                    {
                        kind: "qa",
                        items: details.questions.map((question, index) => {
                            const answer = formatAnswer(
                                question,
                                readAnswer(details.answers?.[index]),
                            );

                            return {
                                header: question.header,
                                question: question.question,
                                answer: answer ?? "(skipped)",
                                answerTone:
                                    details.status === "skipped" || answer === undefined
                                        ? "dim"
                                        : "text",
                            };
                        }),
                    },
                ],
            };
        }

        if (details?.status === "unavailable") {
            return {
                blocks: [
                    {
                        kind: "text",
                        text: context.result?.content[0]?.text ?? "unavailable",
                        tone: "error",
                    },
                ],
            };
        }

        const pending =
            details?.status === "waiting" ||
            details?.status === "pending" ||
            details?.status === "interrupted";
        const meta: LuneToolMetaItem[] = [
            {
                label: "status",
                value: details?.status ?? "asking",
                tone: pending ? "warning" : "muted",
            },
            { label: "mode", value: context.args.mode === "block" ? "block" : "continue" },
        ];

        if (pending) {
            meta.push({ label: "action", value: "/question", tone: "accent" });
        }

        const blocks: LuneToolBlock[] = [{ kind: "meta", items: meta }];
        const questions = readQuestions(context.args.questions);

        if (questions.length > 0) {
            blocks.push({
                kind: "qa",
                items: questions.map((question) => ({
                    header: question.header,
                    question: question.question,
                })),
            });
        }

        return { blocks };
    },
};

const withdrawPresenter: LuneToolPresenter = {
    version: 1,

    presentHeading(context): LuneToolHeadingPresentation {
        const details = withdrawDetails(context);
        const summary =
            details?.status === "withdrawn" && details.headers !== undefined
                ? details.headers
                : clipText(argText(context.args, "requestId") ?? "", REQUEST_ID_CHARS);

        switch (details?.status) {
            case "withdrawn":
                return { stage: "agent", summary, detail: "withdrawn", detailTone: "muted" };
            case "too-late":
                return {
                    stage: "agent",
                    summary,
                    detail: "already settled",
                    detailTone: "warning",
                };
            case "refused":
                return { stage: "agent", summary, detail: "refused", detailTone: "error" };
        }

        return context.isPartial
            ? { stage: "agent", summary, status: "running" }
            : { stage: "agent", summary };
    },

    presentExpanded(context): LuneToolExpandedPresentation {
        const details = withdrawDetails(context);
        const status = details?.status ?? (context.isPartial ? "withdrawing" : "pending");
        const meta: LuneToolMetaItem[] = [];
        const requestId = details?.requestId ?? argText(context.args, "requestId");

        // A replayed result can miss its id; an empty meta value would draw a blank.
        if (requestId !== undefined) {
            meta.push({ label: "request", value: requestId, tone: "dim" });
        }

        meta.push({ label: "status", value: status, tone: withdrawTone(details?.status) });

        const reason =
            details?.status === "withdrawn"
                ? (details.reason ?? "")
                : (argText(context.args, "reason") ?? "");
        const blocks: LuneToolBlock[] = [{ kind: "meta", items: meta }];

        if (reason.trim().length > 0) {
            blocks.push({ kind: "fields", items: [{ label: "reason", value: reason }] });
        }

        return { blocks };
    },
};

function withdrawTone(status: WithdrawUserQuestionsDetails["status"] | undefined): LuneTone {
    switch (status) {
        case "withdrawn":
            return "success";
        case "too-late":
            return "warning";
        case "refused":
            return "error";
        default:
            return "muted";
    }
}

/** The parts of a persisted `ask_user_questions` result that the presenters can trust. */
interface AskedDetails {
    readonly status: AskUserQuestionsDetails["status"];
    readonly requestId?: string;
    readonly questions: readonly PresentedQuestion[];
    /** The replayed answer list; absent when the result carried none. */
    readonly answers?: readonly unknown[];
}

/** The parts of a persisted `withdraw_user_questions` result that the presenters can trust. */
interface WithdrawnDetails {
    readonly status: WithdrawUserQuestionsDetails["status"];
    readonly requestId?: string;
    readonly headers?: string;
    readonly reason?: string;
}

const ASK_STATUSES: readonly string[] = [
    "pending",
    "waiting",
    "interrupted",
    "answered",
    "skipped",
    "unavailable",
];

const WITHDRAW_STATUSES: readonly string[] = ["withdrawn", "too-late", "refused"];

function askDetails(context: LuneToolPresenterContext): AskedDetails | undefined {
    const details = context.result?.details;

    if (!details || typeof details !== "object") {
        return undefined;
    }

    const record = details as {
        readonly status?: unknown;
        readonly requestId?: unknown;
        readonly questions?: unknown;
        readonly answers?: unknown;
    };
    const status = readStatus(record.status, ASK_STATUSES);

    // A result this version does not know keeps its generic card instead of a wrong heading.
    if (status === undefined) {
        return undefined;
    }

    return {
        status: status as AskUserQuestionsDetails["status"],
        requestId: readText(record.requestId),
        questions: readQuestions(record.questions),
        answers: Array.isArray(record.answers) ? record.answers : undefined,
    };
}

function withdrawDetails(context: LuneToolPresenterContext): WithdrawnDetails | undefined {
    const details = context.result?.details;

    if (!details || typeof details !== "object") {
        return undefined;
    }

    const record = details as {
        readonly status?: unknown;
        readonly requestId?: unknown;
        readonly headers?: unknown;
        readonly reason?: unknown;
    };
    const status = readStatus(record.status, WITHDRAW_STATUSES);

    if (status === undefined) {
        return undefined;
    }

    return {
        status: status as WithdrawUserQuestionsDetails["status"],
        requestId: readText(record.requestId),
        headers: readText(record.headers),
        reason: readText(record.reason),
    };
}

function readStatus(value: unknown, statuses: readonly string[]): string | undefined {
    return typeof value === "string" && statuses.includes(value) ? value : undefined;
}

/** A question as a heading or a Q&A row shows it: its header, or a clipped question text. */
function questionLabel(question: PresentedQuestion): string {
    const header = question.header ?? "";

    return header.length > 0 ? header : clipText(question.question, FALLBACK_HEADER_CHARS);
}

/**
 * Plain clipping for text Core Theme styles itself.
 *
 * `truncateToWidth` emits its own resets, and the theme removes control characters but keeps what
 * follows them, so those resets would reach the transcript as literal text.
 */
function clipText(text: string, maxWidth: number): string {
    return stripTerminalSequences(truncateToWidth(singleLine(text), maxWidth, "…"));
}

/** Up to three question labels; the rest become a count, so the row stays one line. */
function joinQuestionLabels(labels: readonly string[]): string {
    const shown = labels.slice(0, SUMMARY_HEADERS).join(" · ");
    const rest = labels.length - SUMMARY_HEADERS;

    return rest > 0 ? `${shown} · +${rest}` : shown;
}

function rawQuestionCount(args: Readonly<Record<string, unknown>>): number {
    return Array.isArray(args.questions) ? args.questions.length : 0;
}

/** Heading summary; while the arguments stream only the count is known. */
function askSummary(args: Readonly<Record<string, unknown>>): string {
    if (!Array.isArray(args.questions)) {
        return "";
    }

    const labels = readQuestions(args.questions)
        .map((question) => questionLabel(question))
        .filter((label) => label.length > 0);

    if (labels.length > 0) {
        return joinQuestionLabels(labels);
    }

    const count = args.questions.length;

    return count === 0 ? "" : `${count} question${count === 1 ? "" : "s"}`;
}

function argText(args: Readonly<Record<string, unknown>>, key: string): string | undefined {
    const value = args[key];

    return typeof value === "string" && value.trim() !== "" ? value : undefined;
}
