import type {
    ExtensionAPI,
    ExtensionCommandContext,
    ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import type { Goal } from "./goal.ts";
import type { GoalHost } from "./host.ts";
import { describeGoal, describeWakeup } from "./status.ts";

export const NO_GOAL = "There is no unfinished goal. Set one with /goal <objective>.";

const SUBCOMMANDS = [
    { value: "edit", description: "Change the objective" },
    { value: "pause", description: "Pause the goal and stop the current run" },
    { value: "resume", description: "Continue the goal" },
    { value: "clear", description: "End the goal" },
];

export function registerCommands(pi: ExtensionAPI, host: GoalHost): void {
    pi.registerCommand("goal", {
        description: "Set a goal the agent works on until it is met, or show the current one",
        getArgumentCompletions: (prefix) => {
            const matches = SUBCOMMANDS.filter(({ value }) => value.startsWith(prefix));
            return matches.length > 0
                ? matches.map((item) => ({ ...item, label: item.value }))
                : null;
        },
        handler: async (args, ctx) => {
            await runGoalCommand(host, args.trim(), ctx);
            if (ctx.mode === "print" || ctx.mode === "json") await holdOneShotSession(host);
        },
    });

    pi.registerCommand("wakeup", {
        description: "Show the pending wakeup, or cancel it with /wakeup cancel",
        getArgumentCompletions: (prefix) =>
            "cancel".startsWith(prefix)
                ? [{ value: "cancel", label: "cancel", description: "Cancel the pending wakeup" }]
                : null,
        handler: async (args) => runWakeupCommand(host, args.trim()),
    });
}

async function runGoalCommand(
    host: GoalHost,
    args: string,
    ctx: ExtensionCommandContext,
): Promise<void> {
    const goal = unfinished(host.goal);

    if (args === "") return showGoal(host, ctx);
    if (args === "pause") {
        if (goal?.state === "active") host.pauseByUser();
        else host.tell(goal ? "The goal is already paused." : NO_GOAL, "info");
        return;
    }
    if (args === "resume") {
        if (!goal) host.tell(NO_GOAL, "info");
        else if (goal.state === "active" && !goal.stop)
            host.tell("The goal is already being worked on.", "info");
        else host.resumeGoal(goal);
        return;
    }
    if (args === "clear") {
        if (goal) host.clearGoal(goal);
        else host.tell(NO_GOAL, "info");
        return;
    }
    if (args === "edit" || /^edit\s/u.test(args)) {
        if (goal) await editGoal(host, goal, args.slice("edit".length).trim(), ctx);
        else host.tell(NO_GOAL, "info");
        return;
    }
    if (goal) {
        host.tell(
            "A goal is not finished yet. Change it with /goal edit, or end it with /goal clear.",
            "warning",
        );
        return;
    }
    host.setGoal(args);
}

function showGoal(host: GoalHost, ctx: ExtensionCommandContext): void {
    const { goal } = host;
    if (!goal) return host.tell(NO_GOAL, "info");
    host.tell(
        describeGoal({
            goal,
            wakeup: host.wakeup,
            counts: host.counts,
            automaticRunLimit: host.automaticRunLimit,
            branch: ctx.sessionManager.getBranch(),
            now: Date.now(),
        }),
        "info",
    );
}

export async function editGoal(
    host: GoalHost,
    goal: Goal,
    text: string,
    ctx: ExtensionContext,
): Promise<void> {
    if (!text && !ctx.hasUI) {
        host.tell("Give the new objective: /goal edit <objective>.", "warning");
        return;
    }
    const objective = text || (await ctx.ui.editor("Edit the goal", goal.objective))?.trim();
    if (!objective) return;

    // The agent may have changed or finished the goal while the editor was open.
    const current = unfinished(host.goal);
    if (current?.id !== goal.id || current.revision !== goal.revision) {
        host.tell("The goal changed while you were editing it. Nothing was saved.", "warning");
        return;
    }
    if (objective === current.objective && current.state === "active") {
        host.tell("The goal is unchanged.", "info");
        return;
    }
    host.editGoal(current, objective);
}

function runWakeupCommand(host: GoalHost, args: string): void {
    const { wakeup } = host;
    if (args !== "" && args !== "cancel") {
        host.tell("Use /wakeup to show the pending wakeup, or /wakeup cancel.", "warning");
        return;
    }
    if (!wakeup) return host.tell("No wakeup is set.", "info");
    if (args === "") return host.tell(describeWakeup(wakeup, Date.now()), "info");

    host.cancelWakeup();
    host.tell(
        host.goal?.stop?.kind === "waiting"
            ? "Wakeup cancelled. The goal still waits for other events, and /goal resume continues it now."
            : "Wakeup cancelled.",
        "info",
    );
}

/**
 * Pi exits when the command returns, so the command lasts as long as the goal does.
 *
 * Only the user could go on from here, and nobody is there. A script learns that from the exit
 * code, which Pi leaves alone when the run itself succeeded.
 */
async function holdOneShotSession(host: GoalHost): Promise<void> {
    if (host.goal?.state !== "active") return;
    await host.untilStopped();
    const { goal } = host;
    if (goal?.state !== "finished") process.exitCode = 1;
}

function unfinished(goal: Goal | undefined): Goal | undefined {
    return goal?.state === "finished" ? undefined : goal;
}
