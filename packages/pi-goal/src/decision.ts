export interface SettleFacts {
    runFailed: boolean;
    /** Another extension already asked Pi to continue this run. */
    alreadyContinuing: boolean;
    wakeupDue: boolean;
    goalActive: boolean;
    /** The agent's last action declared a wait or reported that it needs the user. */
    explained: boolean;
    /** The agent has not seen the current objective yet, so it cannot have explained anything. */
    objectiveUnseen: boolean;
    limitReached: boolean;
}

export type SettleDecision =
    | "fail"
    | "leave"
    | "deliver-wakeup"
    | "none"
    | "stay-quiet"
    | "introduce"
    | "stall"
    | "continue";

/** What to do when a run is about to end. The order of the rows is part of the design. */
export function decideAtSettle(facts: SettleFacts): SettleDecision {
    if (facts.runFailed) return "fail";
    if (facts.alreadyContinuing) return "leave";
    if (facts.wakeupDue) return "deliver-wakeup";
    if (!facts.goalActive) return "none";
    if (facts.explained) return "stay-quiet";
    if (facts.objectiveUnseen) return "introduce";
    if (facts.limitReached) return "stall";
    return "continue";
}
