/**
 * Which question tools the model is told about, in a real Pi `AgentSession` with a scripted
 * provider.
 *
 * The fake host of the other suites cannot show this: what a request declares, and which tools stay
 * active when a session is opened again in another mode, is decided by Pi.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import {
    fauxAssistantMessage,
    fauxProvider,
    fauxToolCall,
    getCurrentSystemMessage,
    getCurrentTools,
    type AssistantMessage,
} from "@earendil-works/pi-ai";
import {
    createAgentSessionFromServices,
    createAgentSessionServices,
    initTheme,
    ModelRuntime,
    SessionManager,
    type AgentSession,
    type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { QUESTION_STATE_ENTRY } from "../../src/core/questionManager.ts";
import luneAskQuestion from "../../src/index.ts";

const ASK = "ask_user_questions";
const WITHDRAW = "withdraw_user_questions";
const QUESTION_TOOLS = [ASK, WITHDRAW];

/** What one model request said about the question tools. */
interface Request {
    declared: string[];
    /** The question tools that the system prompt names. */
    mentioned: string[];
    systemPrompt: string;
}

async function createFixture(t: TestContext) {
    const root = mkdtempSync(join(tmpdir(), "pi-ask-offer-"));
    const agentDir = join(root, "agent");
    const cwd = join(root, "work");
    const sessionDir = join(root, "sessions");
    const previousAgentDir = process.env["PI_CODING_AGENT_DIR"];
    const open = new Set<AgentSession>();

    mkdirSync(agentDir);
    mkdirSync(cwd);
    process.env["PI_CODING_AGENT_DIR"] = agentDir;
    initTheme("dark");

    const close = async (session: AgentSession): Promise<void> => {
        open.delete(session);
        await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        session.dispose();
    };

    t.after(async () => {
        for (const session of open) {
            await close(session);
        }

        if (previousAgentDir === undefined) {
            delete process.env["PI_CODING_AGENT_DIR"];
        } else {
            process.env["PI_CODING_AGENT_DIR"] = previousAgentDir;
        }

        rmSync(root, { recursive: true, force: true });
    });

    const modelRuntime = await ModelRuntime.create({
        authPath: join(root, "auth.json"),
        modelsPath: null,
        refreshOnCreate: false,
        allowModelNetwork: false,
    });
    const faux = fauxProvider({ provider: "faux", models: [{ id: "faux-1" }] });

    modelRuntime.registerNativeProvider(faux.provider);

    return {
        newSession: () => SessionManager.create(cwd, sessionDir),
        reopen: (manager: SessionManager) =>
            SessionManager.open(manager.getSessionFile()!, sessionDir),
        close,

        async start(
            mode: ExtensionContext["mode"],
            sessionManager: SessionManager,
        ): Promise<AgentSession> {
            const services = await createAgentSessionServices({
                cwd,
                agentDir,
                modelRuntime,
                resourceLoaderOptions: {
                    noExtensions: true,
                    extensionFactories: [{ name: "ask-question", factory: luneAskQuestion }],
                },
            });
            const { session } = await createAgentSessionFromServices({
                services,
                sessionManager,
                model: modelRuntime.getModel("faux", "faux-1")!,
                sessionStartEvent: { type: "session_start", reason: "startup" },
            });

            open.add(session);
            await session.bindExtensions({
                mode,
                onError: (error) => assert.fail(`extension error: ${error.error}`),
            });

            return session;
        },

        /** Send a prompt; the model answers with `responses`, then ends its turn. */
        async prompt(session: AgentSession, ...responses: AssistantMessage[]): Promise<Request> {
            const requests: Request[] = [];

            faux.setResponses(
                [...responses, fauxAssistantMessage("ok")].map((response) => (context) => {
                    const tools = getCurrentTools(context.messages).map((tool) => tool.name);
                    const systemPrompt = JSON.stringify(
                        getCurrentSystemMessage(context.messages)?.sections,
                    );

                    requests.push({
                        declared: QUESTION_TOOLS.filter((name) => tools.includes(name)),
                        mentioned: QUESTION_TOOLS.filter((name) => systemPrompt.includes(name)),
                        systemPrompt,
                    });

                    return response;
                }),
            );
            await session.prompt("go on");

            return requests[0]!;
        },
    };
}

function activeQuestionTools(session: AgentSession): string[] {
    return QUESTION_TOOLS.filter((name) => session.getActiveToolNames().includes(name));
}

/** Record a pending question on the branch, as a TUI session leaves one behind. */
function leavePendingQuestion(sessionManager: SessionManager, id: string): string {
    return sessionManager.appendCustomEntry(QUESTION_STATE_ENTRY, {
        requests: [
            {
                id,
                createdAt: 1,
                status: "pending",
                questions: [{ header: "Storage", question: "Which database?" }],
            },
        ],
        outbox: [],
    });
}

test("a TUI session declares both question tools, and a tree move keeps its prompt", async (t) => {
    const fx = await createFixture(t);
    const sessionManager = fx.newSession();
    const session = await fx.start("tui", sessionManager);

    const before = await fx.prompt(session);
    const target = sessionManager.getLeafId()!;
    await fx.prompt(session);
    await session.navigateTree(target);
    const after = await fx.prompt(session);

    assert.deepEqual(before.declared, QUESTION_TOOLS);
    assert.deepEqual(before.mentioned, QUESTION_TOOLS);
    assert.deepEqual(after, before);
});

for (const mode of ["print", "json", "rpc"] as const) {
    test(`a ${mode} session neither declares nor mentions the question tools`, async (t) => {
        const fx = await createFixture(t);
        const session = await fx.start(mode, fx.newSession());

        const actual = await fx.prompt(session);

        assert.deepEqual(actual.declared, []);
        assert.deepEqual(actual.mentioned, []);
    });
}

test("a session continued in print mode offers both tools again in the next TUI session", async (t) => {
    const fx = await createFixture(t);
    const sessionManager = fx.newSession();
    const first = await fx.start("tui", sessionManager);
    await fx.prompt(first);
    await fx.close(first);

    const print = await fx.start("print", fx.reopen(sessionManager));
    const inPrint = await fx.prompt(print);
    await fx.close(print);

    const resumed = await fx.start("tui", fx.reopen(sessionManager));
    const actual = await fx.prompt(resumed);

    assert.deepEqual(inPrint.declared, []);
    assert.deepEqual(actual.declared, QUESTION_TOOLS);
    assert.deepEqual(actual.mentioned, QUESTION_TOOLS);
});

test("a question tool that the user turned off stays off through print and TUI sessions", async (t) => {
    const fx = await createFixture(t);
    const sessionManager = fx.newSession();
    const first = await fx.start("tui", sessionManager);
    await fx.prompt(first);
    first.setActiveToolsByName(first.getActiveToolNames().filter((name) => name !== ASK));
    await fx.prompt(first);
    await fx.close(first);

    const print = await fx.start("print", fx.reopen(sessionManager));
    await fx.prompt(print);
    const activeInPrint = activeQuestionTools(print);
    await fx.close(print);

    const resumed = await fx.start("tui", fx.reopen(sessionManager));
    const actual = await fx.prompt(resumed);

    assert.deepEqual(activeInPrint, [WITHDRAW]);
    assert.deepEqual(activeQuestionTools(resumed), [WITHDRAW]);
    assert.deepEqual(actual.declared, [WITHDRAW]);
});

test("a print session that restores a pending question can withdraw it but not ask another", async (t) => {
    const fx = await createFixture(t);
    const sessionManager = fx.newSession();
    const tui = await fx.start("tui", sessionManager);
    await fx.prompt(tui);
    await fx.close(tui);
    leavePendingQuestion(sessionManager, "abcd1234");

    const reopened = fx.reopen(sessionManager);
    const print = await fx.start("print", reopened);
    const actual = await fx.prompt(
        print,
        fauxAssistantMessage(
            fauxToolCall(WITHDRAW, { requestId: "abcd1234", reason: "SQLite, as the user said." }),
            { stopReason: "toolUse" },
        ),
    );
    const state = reopened
        .getBranch()
        .filter((entry) => entry.type === "custom" && entry.customType === QUESTION_STATE_ENTRY)
        .at(-1) as { data: { requests: unknown[] } };

    assert.deepEqual(actual.declared, [WITHDRAW]);
    assert.deepEqual(state.data.requests, []);
});

test("outside the TUI a tree move offers withdraw only on the branch with a pending question", async (t) => {
    const fx = await createFixture(t);
    const sessionManager = fx.newSession();
    const session = await fx.start("rpc", sessionManager);
    await fx.prompt(session);
    const plain = sessionManager.getLeafId()!;
    const pending = leavePendingQuestion(sessionManager, "abcd1234");

    await session.navigateTree(plain);
    const without = await fx.prompt(session);
    await session.navigateTree(pending);
    const withPending = await fx.prompt(session);
    await session.navigateTree(plain);
    const withoutAgain = await fx.prompt(session);

    assert.deepEqual(without.declared, []);
    assert.deepEqual(withPending.declared, [WITHDRAW]);
    assert.deepEqual(withoutAgain.declared, []);
});
