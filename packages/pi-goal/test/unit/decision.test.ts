import assert from "node:assert/strict";
import { test } from "node:test";

import { decideAtSettle, type SettleFacts } from "../../src/decision.ts";

const unexplained: SettleFacts = {
    runFailed: false,
    alreadyContinuing: false,
    wakeupDue: false,
    goalActive: true,
    explained: false,
    objectiveUnseen: false,
    limitReached: false,
};

test("earlier rows of the stop decision win over later ones", () => {
    const everything: SettleFacts = {
        ...unexplained,
        runFailed: true,
        alreadyContinuing: true,
        wakeupDue: true,
        explained: true,
        limitReached: true,
    };
    const actual = [
        everything,
        { ...everything, runFailed: false },
        { ...everything, runFailed: false, alreadyContinuing: false },
        { ...everything, runFailed: false, alreadyContinuing: false, wakeupDue: false },
        { ...unexplained, limitReached: true },
        { ...unexplained, goalActive: false },
    ].map(decideAtSettle);

    assert.deepEqual(actual, ["fail", "leave", "deliver-wakeup", "stay-quiet", "stall", "none"]);
});
