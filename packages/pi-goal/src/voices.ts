/** What the goal and its wakeups say in a narrative transcript. */
import type { LuneToolPresenter, LuneVoice } from "@lune_99/pi-lune-extensions-core/theme";

import { tellsVoices } from "./lune-theme.ts";
import { FAILED_MARK, MET_MARK, NEED_MARK, OPEN_MARK } from "./marks.ts";
import type { NoteEvent } from "./note.ts";
import type { ObjectiveDetails } from "./objective.ts";
import type { RestartReason } from "./prompts.ts";
import { describePause, isFailure } from "./status.ts";
import { formatClock } from "./time.ts";
import type { ToolDetails } from "./tools/tool-view.ts";
import type { Wakeup } from "./wakeup.ts";

const GOAL = { name: "GOAL", mark: OPEN_MARK } as const;
const WAKEUP = { name: "WAKEUP", mark: OPEN_MARK } as const;

const RESTARTS: Record<RestartReason, string> = {
    set: "starts",
    edited: "starts",
    resumed: "resumed",
    compacted: "continues after /compact",
    reloaded: "continues after /reload",
};

export function objectiveVoice(details: ObjectiveDetails, sentAt: number): LuneVoice {
    const { objective, previous, revision } = details;
    if (previous === undefined) return { ...GOAL, place: "opens", text: objective, sentAt };
    return {
        ...GOAL,
        place: "opens",
        status: "changed",
        right: `revision ${revision}`,
        sentAt,
        change: { from: previous, to: objective },
    };
}

export function noteVoice(event: NoteEvent, sentAt: number): LuneVoice {
    switch (event.kind) {
        case "continued":
            return {
                ...GOAL,
                quiet: true,
                place: "opens",
                text: "continues",
                right: `run ${event.run} of ${event.limit}`,
                heading: event.objective,
            };
        case "restarted":
            return {
                ...GOAL,
                quiet: true,
                place: "opens",
                text: RESTARTS[event.reason],
                heading: event.objective,
            };
        case "woke": {
            const due = formatClock(event.dueAt, sentAt);
            const late = due !== formatClock(sentAt, sentAt);
            return {
                ...WAKEUP,
                place: "opens",
                text: event.message,
                ...(late && { right: `set for ${due}` }),
                sentAt,
            };
        }
        case "wakeup-kept":
            return {
                ...WAKEUP,
                quiet: true,
                status: `already set for ${formatClock(event.dueAt, sentAt)}`,
                about: event.message,
            };
        case "paused": {
            const { pause } = event;
            const failed = isFailure(pause);
            const tone = failed ? "error" : "warning";
            return {
                ...GOAL,
                ...(failed && { mark: FAILED_MARK, markTone: tone }),
                quiet: true,
                place: "closes",
                status: `paused${describePause(pause)}`,
                tone,
                text: `/goal resume to ${failed ? "retry" : "go on"}`,
                ...(pause.detail && { items: [pause.detail], itemTone: tone }),
            };
        }
        case "stalled":
            return {
                ...GOAL,
                quiet: true,
                place: "closes",
                status: "stalled",
                tone: "warning",
                text: `${event.reason} · /goal resume to go on`,
            };
        case "ended":
            return { ...GOAL, quiet: true, text: "ended" };
    }
}

function waitingVoice({ goalId, setAt, dueAt, message }: Wakeup): LuneVoice {
    return {
        ...(goalId ? GOAL : WAKEUP),
        place: "closes",
        status: `waiting until ${formatClock(dueAt, setAt)}`,
        about: message,
    };
}

const texts = (value: unknown) =>
    Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** Why a step has no more to tell than that it was turned down. The agent reads the reason. */
const REFUSED = { detail: "refused", detailTone: "error" } as const;

function goalVoice(args: Readonly<Record<string, unknown>>, details: ToolDetails) {
    const { change } = details;
    switch (args["action"]) {
        case "complete":
            return {
                ...GOAL,
                mark: MET_MARK,
                markTone: "success",
                status: "met",
                tone: "success",
                items: texts(args["evidence"]),
            } satisfies LuneVoice;
        case "blocked":
            return {
                ...GOAL,
                mark: NEED_MARK,
                markTone: "warning",
                place: "closes",
                status: "needs you",
                tone: "warning",
                items: texts([args["need"]]),
            } satisfies LuneVoice;
        case "revise":
            return (
                change &&
                ({
                    ...GOAL,
                    status: "changed",
                    about: `“${text(args["quote"])}”`,
                    right: `revision ${change.revision}`,
                    change,
                } satisfies LuneVoice)
            );
        default:
            return undefined;
    }
}

export const goalPresenter: LuneToolPresenter = {
    version: 1,
    presentHeading({ args, isError, result }) {
        // Other displays keep their own heading, with the action and the reason of a refusal.
        if (!tellsVoices()) return undefined;
        const details = result?.details as ToolDetails | undefined;
        return {
            told: { verb: "Updated", live: "Updating", one: "goal" },
            summary: text(args["action"]),
            ...(isError && REFUSED),
            voice: details?.ok ? goalVoice(args, details) : undefined,
        };
    },
};

const WAKEUP_STEPS = {
    set: { verb: "Set", live: "Setting", one: "wakeup" },
    wait: { verb: "Waited for", live: "Waiting for", one: "wakeup" },
    cancel: { verb: "Cancelled", live: "Cancelling", one: "wakeup" },
} as const;

export const wakeupPresenter: LuneToolPresenter = {
    version: 1,
    presentHeading({ args, isError, result }) {
        if (!tellsVoices()) return undefined;
        const step = WAKEUP_STEPS[args["action"] as keyof typeof WAKEUP_STEPS];
        if (!step) return undefined;
        const { wakeup, waiting } = (result?.details ?? {}) as Partial<ToolDetails>;
        return {
            told: step,
            summary: wakeup?.message ?? text(args["message"]) ?? "",
            ...(wakeup && { detail: formatClock(wakeup.dueAt, wakeup.setAt) }),
            ...(isError && REFUSED),
            voice: wakeup && waiting ? waitingVoice(wakeup) : undefined,
        };
    },
};
