import assert from "node:assert/strict";
import { test } from "node:test";

import type { Theme } from "@earendil-works/pi-coding-agent";

import { createGoal } from "../../src/goal.ts";
import type { GoalHost } from "../../src/host.ts";
import { continuationText, objectiveText, wakeupToolText } from "../../src/prompts.ts";
import { goalTool } from "../../src/tools/goal-tool.ts";
import { renderReply } from "../../src/tools/tool-view.ts";
import { wakeupTool } from "../../src/tools/wakeup-tool.ts";

const theme = {
    fg: (_tone: string, text: string) => text,
    bg: (_tone: string, text: string) => text,
    bold: (text: string) => text,
} as unknown as Theme;

const stubHost = {} as GoalHost;

test("goal renderCall handles strict-provider null optionals without throwing", () => {
    const tool = goalTool(stubHost);
    assert.ok(tool.renderCall);

    const cases = [
        { action: "complete", evidence: null, need: null, objective: null, quote: null },
        { action: "complete", evidence: ["req: met", null], need: null },
        { action: "blocked", need: null, evidence: null, objective: null, quote: null },
        { action: "revise", objective: null, quote: null, evidence: null, need: null },
    ];

    for (const args of cases) {
        const rendered = tool
            .renderCall(args as never, theme, {} as never)
            .render(80)
            .join("\n");
        assert.match(rendered, new RegExp(`goal ${args.action}`));
        assert.doesNotMatch(rendered, /\bnull\b/);
    }
});

test("wakeup renderCall handles nullable delay_minutes, message, and wait without printing 'in null min'", () => {
    const tool = wakeupTool(stubHost);
    assert.ok(tool.renderCall);

    const withNullDelay = tool
        .renderCall(
            {
                action: "set",
                delay_minutes: null,
                message: null,
                wait: null,
                replace: null,
            } as never,
            theme,
            {} as never,
        )
        .render(80)
        .join("\n");
    assert.match(withNullDelay, /wakeup set/);
    assert.doesNotMatch(withNullDelay, /in null min/);
    assert.doesNotMatch(withNullDelay, /keeps working/);

    const withWaitNull = tool
        .renderCall(
            {
                action: "set",
                delay_minutes: 5,
                message: "check status",
                wait: null,
                replace: null,
            } as never,
            theme,
            {} as never,
        )
        .render(80)
        .join("\n");
    assert.match(withWaitNull, /wakeup set, in 5 min/);
    assert.doesNotMatch(withWaitNull, /keeps working/);
    assert.match(withWaitNull, /check status/);
});

test("renderReply and tool renderResult safely render schema validation errors with empty or missing details", () => {
    const goal = goalTool(stubHost);
    const wakeup = wakeupTool(stubHost);
    const validationMessage = "Validation failed for tool: must NOT have additional properties";

    for (const details of [{}, undefined]) {
        const result = {
            content: [{ type: "text", text: validationMessage }],
            details,
        };
        const direct = renderReply(result, theme).render(100).join("\n");
        const fromGoal = goal.renderResult!(
            result as never,
            { expanded: false, isPartial: false },
            theme,
            {} as never,
        )
            .render(100)
            .join("\n");
        const fromWakeup = wakeup.renderResult!(
            result as never,
            { expanded: false, isPartial: false },
            theme,
            {} as never,
        )
            .render(100)
            .join("\n");

        assert.ok(direct.includes(validationMessage));
        assert.ok(fromGoal.includes(validationMessage));
        assert.ok(fromWakeup.includes(validationMessage));
    }
});

test("goal objective, continuation, and wakeup tool guidance document background wait, pending-wait, and one-shot rules", () => {
    const goal = createGoal("OBJ-ALPHA", 1_000);
    const obj = objectiveText(goal);
    assert.match(obj, /background shells or subagents/i);
    assert.match(obj, /declare a wait with `wakeup`/i);
    assert.match(obj, /`set`.*pending.*`wait`/i);

    const contNoWakeup = continuationText(undefined, 2_000);
    assert.match(contNoWakeup, /background shells, or subagents/i);
    assert.match(contNoWakeup, /`action: "set"`/);
    assert.match(contNoWakeup, /`action: "wait"` requires an existing wakeup/);

    const contWithWakeup = continuationText(
        { id: "w1", sessionId: "s1", setAt: 1_000, dueAt: 61_000, message: "check" },
        2_000,
    );
    assert.match(contWithWakeup, /`action: "wait"`/);
    assert.match(contWithWakeup, /background shells or subagents/i);

    assert.match(wakeupToolText.description, /background shells or subagents/i);
    assert.match(wakeupToolText.description, /`wait` requires an existing wakeup/i);
    assert.match(wakeupToolText.description, /without a goal.*one-shot.*process exit/i);
    assert.match(wakeupToolText.action, /`wait` waits for an existing wakeup/i);
});
