import { createHash } from "node:crypto";

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";

import { formatRunList, formatRunStatus } from "./format.ts";
import type { Run, SendOutcome } from "../run/run.ts";
import type { ArchiveActor, Isolation, ReportStatus, RunState } from "../run/types.ts";

/**
 * The structured result details of the five tools. They are additive: the model-facing `content`
 * text stays the single source for the main agent, and Core Theme reads these shapes through its
 * own structural tool-presenter contract.
 */
export interface SubagentStartDetails {
    readonly kind: "subagent_start";
    readonly runId: string;
    readonly title: string;
    /** The definition name; absent for an inline run. */
    readonly agent?: string;
    readonly isolation?: Isolation;
    readonly model?: string;
    readonly thinking?: ThinkingLevel;
    readonly task?: string;
}

export interface SubagentSendDetails {
    readonly kind: "subagent_send";
    readonly runId: string;
    readonly title: string;
    readonly outcome: SendOutcome;
    readonly message: string;
}

/** One run of the branch in `subagent_status`'s list mode. */
export interface SubagentStatusRunDetails {
    readonly runId: string;
    readonly title: string;
    readonly agent?: string;
    readonly state: RunState;
    readonly reportStatus?: ReportStatus;
    readonly isolation?: Isolation;
    readonly model?: string;
}

export interface SubagentStatusListDetails {
    readonly kind: "subagent_status_list";
    readonly luneProgressKey?: string;
    readonly runs: readonly SubagentStatusRunDetails[];
    readonly otherBranches: number;
    readonly archivedCount: number;
}

export interface SubagentStatusOneDetails {
    readonly kind: "subagent_status_one";
    readonly luneProgressKey?: string;
    readonly runId: string;
    readonly title: string;
    readonly agent?: string;
    readonly state: RunState;
    readonly reportStatus?: ReportStatus;
    readonly isolation?: Isolation;
    readonly model?: string;
    readonly archived: boolean;
    readonly reportSummary?: string;
    /** The run's status text without the tags that mark its output for the main agent. */
    readonly reportText: string;
}

export interface SubagentStopDetails {
    readonly kind: "subagent_stop";
    readonly runId: string;
    readonly title: string;
    readonly stopped: boolean;
    readonly state: RunState;
}

export interface SubagentArchivedRunDetails {
    readonly runId: string;
    readonly title: string;
}

export interface SubagentArchiveDetails {
    readonly kind: "subagent_archive";
    readonly archived: readonly SubagentArchivedRunDetails[];
    /** The distinct IDs the call asked for, in the order it named them. */
    readonly requested: readonly string[];
    readonly refused: number;
}

export type SubagentToolDetails =
    | SubagentStartDetails
    | SubagentSendDetails
    | SubagentStatusListDetails
    | SubagentStatusOneDetails
    | SubagentStopDetails
    | SubagentArchiveDetails;

export function startDetails(run: Run, task: string): SubagentStartDetails {
    return {
        kind: "subagent_start",
        runId: run.id,
        title: run.title,
        agent: run.customAgent?.name,
        isolation: run.snapshot?.isolation,
        model: run.model,
        thinking: run.thinkingLevel,
        task,
    };
}

export function sendDetails(run: Run, outcome: SendOutcome, message: string): SubagentSendDetails {
    return {
        kind: "subagent_send",
        runId: run.id,
        title: run.title,
        outcome,
        message,
    };
}

export function statusRunDetails(run: Run): SubagentStatusRunDetails {
    return {
        runId: run.id,
        title: run.title,
        agent: run.customAgent?.name,
        state: run.state,
        reportStatus: run.lastTurn?.report?.status,
        isolation: run.snapshot?.isolation,
        model: run.model,
    };
}

// Keep the random output boundary and elapsed time in the reply without counting them as work.
function progressKey(status: string): string {
    return createHash("sha256").update(status).digest("base64");
}

export function statusListDetails(
    runs: readonly Run[],
    otherBranches: number,
    archive: ReadonlyMap<string, ArchiveActor>,
): SubagentStatusListDetails {
    return {
        kind: "subagent_status_list",
        luneProgressKey: progressKey(formatRunList(runs, otherBranches, archive, "started")),
        runs: runs.map(statusRunDetails),
        otherBranches,
        archivedCount: runs.filter((run) => archive.has(run.id)).length,
    };
}

export function statusOneDetails(
    run: Run,
    archivedBy: ArchiveActor | undefined,
): SubagentStatusOneDetails {
    const reportText = formatRunStatus(run, archivedBy);
    return {
        kind: "subagent_status_one",
        luneProgressKey: progressKey(
            run.state === "running"
                ? formatRunStatus(run, archivedBy, undefined, "started")
                : reportText,
        ),
        runId: run.id,
        title: run.title,
        agent: run.customAgent?.name,
        state: run.state,
        reportStatus: run.lastTurn?.report?.status,
        isolation: run.snapshot?.isolation,
        model: run.model,
        archived: archivedBy !== undefined,
        reportSummary: run.lastTurn?.report?.summary,
        reportText,
    };
}

export function stopDetails(run: Run, stopped: boolean): SubagentStopDetails {
    return {
        kind: "subagent_stop",
        runId: run.id,
        title: run.title,
        stopped,
        state: run.state,
    };
}

export function archiveDetails(
    archived: readonly Run[],
    requested: readonly string[],
    refused: number,
): SubagentArchiveDetails {
    return {
        kind: "subagent_archive",
        archived: archived.map((run) => ({ runId: run.id, title: run.title })),
        requested,
        refused,
    };
}
