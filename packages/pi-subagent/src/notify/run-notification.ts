import { createOutputTag, outputNote, userMessageHeading } from "../run/guide.ts";
import type {
    ReportStatus,
    RunReport,
    SettledState,
    StopSource,
    TurnRecord,
} from "../run/types.ts";

/** Custom message type of a batch of ended turns; the transcript box is registered for it. */
export const RUN_NOTIFICATION_TYPE = "lune-subagent-notification";

const SECTION_SEPARATOR = "\n\n---\n\n";

/** What a worktree run's turn left in its worktree, or why Git could not tell. */
export type WorktreeNote = { path: string; baseCommit: string } & (
    | { changes: string }
    | { error: string }
);

/** One ended turn as the main agent is told about it. */
export interface RunNotice {
    runId: string;
    name: string;
    /** The user-facing title; the model-facing text names the run by its ID only. */
    title?: string;
    record: TurnRecord;
    worktree?: WorktreeNote;
    /** The user copied it from the inspector; the run belongs to another branch. */
    copied?: boolean;
}

/**
 * Where a text sits in the content. The box reads report texts from there rather than from a second
 * copy in details, which are stored too.
 */
export interface ContentSlice {
    start: number;
    end: number;
}

/** A report that a later report of the same turn replaced. */
export interface EarlierReportNote {
    status: ReportStatus;
    reason?: string;
    question?: string;
    summary: ContentSlice;
}

export interface RunNotificationRun {
    runId: string;
    name: string;
    copied?: boolean;
    /** The end of the turn; with the run ID it names the turn. Older messages do not have it. */
    endedAt?: string;
    state: SettledState;
    reportStatus?: ReportStatus;
    cutShort?: boolean;
    reason?: string;
    question?: string;
    error?: string;
    userWrote: boolean;
    stoppedBy?: StopSource;
    /** The request limit, when the turn reached it. */
    requestLimit?: number;
    /** The worktree's changes in one line, for a worktree run. */
    worktreeChanges?: string;
    durationMs?: number;
    /** The turn's earlier reports, oldest first. */
    earlierReports?: EarlierReportNote[];
    /** The report summary, or the last message of an unreported turn. */
    body: ContentSlice;
}

export interface RunNotificationDetails {
    runs: RunNotificationRun[];
}

/**
 * The model-facing text and the box-facing details of one batch; they share the offsets.
 *
 * Pi gives the text to the model as a user message, so everything a subagent wrote sits inside a tag
 * it cannot know. The tag needs no escaping, which would move the offsets and show in the box.
 */
export function buildRunNotification(batch: readonly RunNotice[]): {
    content: string;
    details: RunNotificationDetails;
} {
    const tag = createOutputTag();
    let content = batch.some(({ record }) => hasOutput(record)) ? outputNote(tag) : "";
    const runs: RunNotificationRun[] = [];

    for (const { runId, name, title, record, copied, worktree } of batch) {
        if (content !== "") {
            content += SECTION_SEPARATOR;
        }

        const section = new SectionWriter(content.length);
        const report = record.report;
        const earlierReports: EarlierReportNote[] = [];

        if (copied) {
            section.line(
                `The user copied the last turn of subagent run ${runId} from another branch. ` +
                    `It ended: ${record.state}.`,
            );
            section.line(
                "The run belongs to that branch, so the subagent tools cannot reach it from here.",
            );
        } else {
            section.line(`Subagent run ${runId} ended its turn: ${record.state}.`);
        }

        if (title !== undefined) {
            section.line(`Title: ${title}`);
        }

        if (record.stoppedBy === "user") {
            section.line("The user stopped it from the inspector.");
        } else if (record.stoppedBy === "branch") {
            section.line("It was stopped when the user left its branch.");
        }

        if (record.requestLimit !== undefined) {
            section.line(
                record.stoppedBy === "limit"
                    ? `It was stopped: it kept working after its limit of ${record.requestLimit} ` +
                          "model requests per turn. subagent_send continues it in a new turn."
                    : `It reached its limit of ${record.requestLimit} model requests per turn and ` +
                          "was told to report, so its work may be unfinished.",
            );
        }

        if (record.userWrote) {
            section.line(
                "The user wrote to this run during the turn, so its report may answer the user " +
                    "rather than only your task.",
            );

            const userMessages = record.userMessages ?? [];

            userMessages.forEach((text, index) => {
                section.line(userMessageHeading(index, userMessages.length));
                section.text(text);
                section.line("");
            });
        }

        if (record.error) {
            section.line(`Error: ${record.error}`);
        }

        if (worktree) {
            section.line(`Worktree: ${worktree.path} (base ${worktree.baseCommit.slice(0, 12)})`);
            section.line(
                "changes" in worktree
                    ? `Worktree changes: ${worktree.changes}`
                    : `Worktree changes could not be read: ${worktree.error}`,
            );
        }

        for (const earlier of record.earlierReports ?? []) {
            section.line(
                `Earlier report in this turn: ${earlier.status}. The run kept working, so a later ` +
                    "report replaces it.",
            );
            section.line(`<${tag}>`);
            reportFields(section, earlier);
            section.line("Summary:");
            earlierReports.push({
                status: earlier.status,
                ...(earlier.reason ? { reason: earlier.reason } : {}),
                ...(earlier.question ? { question: earlier.question } : {}),
                summary: section.text(earlier.summary),
            });
            section.line(`</${tag}>`);
            section.line("");
        }

        let body: ContentSlice;

        if (report) {
            section.line(`Report: ${report.status}`);
            section.line(`<${tag}>`);
            reportFields(section, report);
            section.line("Summary:");
            body = section.text(report.summary);
            section.line(`</${tag}>`);
        } else {
            const message = record.unreportedMessage ?? "";

            section.line("No task status: the turn ended without a report.");

            if (message === "") {
                section.line("The run left no message.");
                body = section.text("");
            } else {
                section.line("The run's last message:");
                section.line(`<${tag}>`);
                body = section.text(message);
                section.line(`</${tag}>`);
            }
        }

        content += section.content;
        runs.push({
            runId,
            name: title ?? name,
            ...(copied ? { copied } : {}),
            endedAt: record.endedAt,
            state: record.state,
            reportStatus: report?.status,
            ...(record.cutShort ? { cutShort: true } : {}),
            reason: report?.reason,
            question: report?.question,
            error: record.error,
            userWrote: record.userWrote,
            stoppedBy: record.stoppedBy,
            ...(record.requestLimit === undefined ? {} : { requestLimit: record.requestLimit }),
            ...(worktree
                ? {
                      worktreeChanges:
                          "changes" in worktree
                              ? worktree.changes
                              : `could not be read: ${worktree.error}`,
                  }
                : {}),
            durationMs: Date.parse(record.endedAt) - Date.parse(record.startedAt),
            ...(earlierReports.length > 0 ? { earlierReports } : {}),
            body,
        });
    }

    return { content, details: { runs } };
}

/** Whether the main agent gets any text that the run wrote in this turn. */
function hasOutput(record: TurnRecord): boolean {
    return record.report !== undefined || (record.unreportedMessage ?? "") !== "";
}

function reportFields(section: SectionWriter, report: RunReport): void {
    if (report.reason) {
        section.line(`Reason: ${report.reason}`);
    }

    if (report.question) {
        section.line(`Question: ${report.question}`);
    }
}

/** Joins a section's lines with newlines and knows where each text lands in the whole content. */
class SectionWriter {
    content = "";
    private readonly offset: number;

    constructor(offset: number) {
        this.offset = offset;
    }

    line(line: string): void {
        this.text(line);
    }

    text(text: string): ContentSlice {
        if (this.content !== "") {
            this.content += "\n";
        }

        const start = this.offset + this.content.length;

        this.content += text;

        return { start, end: start + text.length };
    }
}
