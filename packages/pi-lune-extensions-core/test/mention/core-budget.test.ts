import assert from "node:assert/strict";
import { mkdir, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { coreSettings } from "../../src/core/settings.ts";
import luneCore from "../../src/extension.ts";
import { createSettingsSandbox } from "../../src/testing/index.ts";
import { isolateExternalSessions, SessionFile } from "../harness/session-fixtures.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

/** Three sessions of this much text each: 1 MB holds only the newest, 2 MB holds all. */
const SESSIONS = 3;
const SESSION_CHARACTERS = 600_000;
const sessionId = (n: number) => `s${String(n).padStart(3, "0")}-0000000000000`;
/** In the answer, so that no title or project holds it. */
const needle = (n: number) => `needle${n}`;

async function startCore(t: TestContext) {
    const sandbox = await createSettingsSandbox({ prefix: "lune-core-budget-" });
    t.after(() => sandbox.dispose());
    const root = path.dirname(sandbox.agentDir);
    isolateExternalSessions(t, root);
    // Transcript copies of mentioned sessions go to the temp directory.
    const previousTmp = process.env.TMPDIR;
    process.env.TMPDIR = path.join(root, "tmp");
    t.after(() => {
        if (previousTmp === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = previousTmp;
    });
    await mkdir(process.env.TMPDIR, { recursive: true });
    const projectDir = path.join(sandbox.agentDir, "sessions", "--work--");
    await mkdir(projectDir, { recursive: true });
    for (let n = 1; n <= SESSIONS; n++) {
        const file = new SessionFile(sessionId(n), "/work");
        // The newest activity belongs to the highest number.
        file.message({ role: "user", content: "question", timestamp: Date.UTC(2026, 0, n) });
        file.assistant(`${"x ".repeat(SESSION_CHARACTERS / 2)}${needle(n)}`);
        const target = path.join(projectDir, `2026-01-01T00-00-00-000Z_${sessionId(n)}.jsonl`);
        await writeFile(target, file.jsonl());
        // The budget goes to the files modified last.
        await utimes(target, new Date(Date.UTC(2026, 0, n)), new Date(Date.UTC(2026, 0, n)));
    }

    const handlers = new Map<string, Handler[]>();
    const notices: string[] = [];
    const providers: Array<(current: AutocompleteProvider) => AutocompleteProvider> = [];
    const ctx = {
        mode: "tui",
        hasUI: true,
        cwd: sandbox.cwd,
        isProjectTrusted: () => true,
        ui: {
            notify: (message: string) => notices.push(message),
            setEditorText: () => undefined,
            addAutocompleteProvider: (
                factory: (current: AutocompleteProvider) => AutocompleteProvider,
            ) => providers.push(factory),
        },
        sessionManager: SessionManager.inMemory(sandbox.cwd),
    };
    await luneCore({
        on(name: string, handler: Handler) {
            handlers.set(name, [...(handlers.get(name) ?? []), handler]);
            return () =>
                handlers.set(
                    name,
                    handlers.get(name)!.filter((each) => each !== handler),
                );
        },
        registerCommand: () => undefined,
        registerShortcut: () => undefined,
    } as unknown as ExtensionAPI);
    const emit = async (type: string, event: object = {}) => {
        // Handlers run in registration order, so Core's settings are bound before mentions read them.
        for (const handler of handlers.get(type) ?? []) await handler({ type, ...event }, ctx);
    };
    t.after(() => emit("session_shutdown"));
    const start = () => emit("session_start");
    /** Whether the mention of one session is accepted rather than refused as unknown. */
    const mentions = async (n: number) => {
        const [handler] = handlers.get("input")!;
        const result = (await handler!(
            { type: "input", text: `@session:${sessionId(n)}`, images: [] },
            ctx,
        )) as { action: string };
        return result.action === "transform";
    };
    const search = async (query: string) => {
        const current: AutocompleteProvider = {
            getSuggestions: async () => null,
            applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
        };
        const provider = providers.at(-1)!(current);
        const input = `@@${query}`;
        return provider.getSuggestions([input], 0, input.length, {
            signal: new AbortController().signal,
            force: false,
        });
    };
    return { sandbox, start, mentions, notices, search };
}

test("Core's cache size setting limits which sessions are searchable by message text, and a change applies at the next session start", async (t) => {
    const env = await startCore(t);
    const { settings } = await env.sandbox.acquire(coreSettings);
    await settings.set("mention", { cacheSizeMB: 1 });
    const observe = async () => ({
        oldestFound: (await env.search(needle(1))) !== null,
        newestFound: (await env.search(needle(SESSIONS))) !== null,
        oldestMentioned: await env.mentions(1),
    });

    await env.start();
    const small = await observe();
    await settings.set("mention", { cacheSizeMB: 2 });
    const unchanged = await observe();
    await env.start();
    const large = await observe();

    const expectedSmall = { oldestFound: false, newestFound: true, oldestMentioned: true };
    assert.deepEqual(small, expectedSmall);
    assert.deepEqual(unchanged, expectedSmall);
    assert.deepEqual(large, { oldestFound: true, newestFound: true, oldestMentioned: true });
    assert.deepEqual(env.notices, []);
});
