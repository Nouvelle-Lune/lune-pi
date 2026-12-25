/**
 * Which answers this extension hands to the delivery: once each, for the active branch, and only
 * while its session lives.
 *
 * The timing itself, including interruptions, is Core's `MessageDelivery` and is tested there.
 */
import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";

import type { AskQuestion } from "../../src/core/question-types.ts";
import { ASK_QUESTION_ANSWER_MESSAGE } from "../../src/core/question-delivery.ts";
import {
    createFakeContext,
    createFakeUi,
    endTurn,
    loadAskQuestion,
    requireTool,
    type FakeBranchEntry,
    type TurnBoundary,
} from "../harness.ts";

/** Longer than any wait of the delivery. */
const LONG_AFTER = 10_000;

function question(text: string): AskQuestion {
    return { header: text, question: `${text}?`, options: [{ label: "Yes" }, { label: "No" }] };
}

function requestIdOf(message: { details?: unknown }): string {
    return (message.details as { requestId: string }).requestId;
}

function deliveredBy(boundary: TurnBoundary | undefined): string[] {
    return (boundary?.entries ?? []).map(requestIdOf);
}

/** A started session whose agent is busy until the test says otherwise, under mocked timers. */
async function openSession(t: TestContext) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const host = loadAskQuestion({ branch: [] });
    const ui = createFakeUi();
    const agent = { idle: false };
    const context = () => createFakeContext({ ui, branch: host.branch, isIdle: () => agent.idle });
    // The delivery keeps the context of `session_start`, so the branch has to be read through it.
    const sessionContext = {
        ...context(),
        sessionManager: { getBranch: () => host.branch },
    } as unknown as ReturnType<typeof context>;
    await host.fire("session_start", sessionContext);
    t.after(async () => {
        await host.fire("session_shutdown", context());
    });

    /** Ask one question and leave it pending; the panel of the oldest pending one is open. */
    async function ask(text: string): Promise<string> {
        const result = await requireTool(host, "ask_user_questions").execute(
            `call-${text}`,
            { questions: [question(text)] },
            undefined,
            undefined,
            context(),
        );
        return (result.details as { requestId: string }).requestId;
    }

    /** Press `key` in the open panel, then let the next panel open. */
    async function press(key: "\r" | "S"): Promise<void> {
        assert.ok(ui.panel, "expected an open question panel");
        ui.panel.handleInput?.(key);
        for (let hop = 0; hop < 10; hop++) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    }

    const answer = () => press("\r");
    const skip = () => press("S");

    async function moveTo(branch: FakeBranchEntry[]): Promise<void> {
        await host.fire("session_before_tree", context());
        host.activateBranch(branch);
        await host.fire("session_tree", context());
    }

    /** Let the agent become idle and every wait pass; returns the requests sent by then. */
    function goIdle(): string[] {
        agent.idle = true;
        t.mock.timers.tick(LONG_AFTER);
        agent.idle = false;
        return host.sendMessageCalls.map((call) => requestIdOf(call.message));
    }

    const turnEnds = () => endTurn(host, context());

    return { host, context, ask, answer, skip, moveTo, goIdle, turnEnds };
}

describe("pi-ask-question answer delivery", () => {
    it("stores an answer and a skip at the end of the turn, one message each, once", async (t) => {
        const session = await openSession(t);
        const answered = await session.ask("Storage");
        const skipped = await session.ask("Auth");
        await session.answer();
        await session.skip();

        const boundary = await session.turnEnds();

        assert.equal(boundary?.continue, true);
        const actual = boundary!.entries.map((entry) => [
            entry.type,
            entry.customType,
            entry.display,
            requestIdOf(entry),
            (entry.details as { status: string }).status,
        ]);
        assert.deepEqual(actual, [
            ["custom_message", ASK_QUESTION_ANSWER_MESSAGE, true, answered, "answered"],
            ["custom_message", ASK_QUESTION_ANSWER_MESSAGE, true, skipped, "skipped"],
        ]);
        assert.equal(await session.turnEnds(), undefined);
        assert.deepEqual(session.goIdle(), []);
    });

    it("does not send the first answer again when a second one is given before it is on the branch", async (t) => {
        const session = await openSession(t);
        const first = await session.ask("Storage");
        const second = await session.ask("Auth");
        const third = await session.ask("Port");

        await session.answer();
        assert.deepEqual(deliveredBy(await session.turnEnds()), [first]);
        await session.answer();
        assert.deepEqual(deliveredBy(await session.turnEnds()), [second]);
        await session.answer();

        assert.deepEqual(session.goIdle(), [third]);
    });

    it("releases an answer the branch holds at the next delivery", async (t) => {
        const session = await openSession(t);
        const first = await session.ask("Storage");
        const second = await session.ask("Auth");
        await session.answer();
        const stored = (await session.turnEnds())!.entries;
        session.host.branch.push(...stored);
        assert.ok(session.host.manager.get(first), "guard: nothing has released it yet");

        await session.answer();
        const actual = deliveredBy(await session.turnEnds());

        assert.deepEqual(actual, [second]);
        assert.deepEqual(
            session.host.manager.getUndeliveredRequests().map((request) => request.id),
            [second],
        );
    });

    it("delivers only the answers of the active branch, and the others on return to theirs", async (t) => {
        const session = await openSession(t);
        const firstBranch = session.host.branch;
        const onFirst = await session.ask("Storage");
        await session.answer();

        await session.moveTo([]);
        assert.deepEqual(session.goIdle(), [], "nothing of the branch that was left");
        const onSecond = await session.ask("Auth");
        await session.answer();
        assert.deepEqual(session.goIdle(), [onSecond]);

        await session.moveTo(firstBranch);

        assert.deepEqual(session.goIdle(), [onSecond, onFirst]);
    });

    it("drops what still waits at session_shutdown", async (t) => {
        const session = await openSession(t);
        await session.ask("Storage");
        await session.answer();

        await session.host.fire("session_shutdown", session.context());

        assert.equal(await session.turnEnds(), undefined);
        assert.deepEqual(session.goIdle(), []);
        assert.deepEqual(session.host.handlers.get("turn_end"), []);
        assert.deepEqual(session.host.handlers.get("before_agent_start"), []);
    });

    it("keeps one delivery when session_start fires again", async (t) => {
        const session = await openSession(t);
        await session.host.fire("session_start", session.context());
        const id = await session.ask("Storage");

        await session.answer();

        assert.equal(session.host.handlers.get("turn_end")?.length, 1);
        assert.deepEqual(session.goIdle(), [id]);
    });
});
