import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
    CombinedAutocompleteProvider,
    Editor,
    type AutocompleteProvider,
} from "@earendil-works/pi-tui";
import { createMentionAutocomplete } from "../../src/mention/autocomplete.ts";
import { SessionCatalog } from "../../src/mention/catalog.ts";
import { isolateExternalSessions, SessionFile } from "../harness/session-fixtures.ts";

const FAKE_FD = fileURLToPath(new URL("./fake-fd.mjs", import.meta.url));
const SESSION_ID = "session-archive-0001";
const SESSION_TOKEN = `@session:${SESSION_ID.slice(0, 13)}`;
const FILES = [
    "alpha.ts",
    "@start.md",
    "notes@2.md",
    "with space.md",
    "shared draft.md",
    "src/index.ts",
    "src/at@file.ts",
    "src/at@dir/inside.txt",
    "src/nested dir/deep file.txt",
    "@channel/inner.ts",
];

const identity = (text: string) => text;
const EDITOR_THEME = {
    borderColor: identity,
    selectList: {
        selectedPrefix: "> ",
        selectedText: identity,
        description: identity,
        scrollInfo: identity,
        noMatch: identity,
    },
};

type EditorStep = { setText: string } | { type: string } | { key: "tab" } | { key: "down" };

interface EditorState {
    text: string;
    cursor: { line: number; col: number };
}

function within<T>(promise: Promise<T>, description: string): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(description)), 5_000);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function fixture(t: TestContext) {
    const root = await mkdtemp(path.join(os.tmpdir(), "mention-editor-"));
    isolateExternalSessions(t, root);
    t.after(() => rm(root, { recursive: true, force: true }));
    const cwd = path.join(root, "project");
    const sessionDir = path.join(root, "sessions");
    const fdPath = path.join(root, "fd");
    await mkdir(cwd, { recursive: true });
    await mkdir(sessionDir, { recursive: true });
    await copyFile(FAKE_FD, fdPath);
    await chmod(fdPath, 0o755);
    for (const name of FILES) {
        const target = path.join(cwd, name);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, "content\n");
    }
    const session = new SessionFile(SESSION_ID, "/work/archive");
    session.user("Shared history feat/xyz");
    await writeFile(
        path.join(sessionDir, `2026-01-01T00-00-00-000Z_${SESSION_ID}.jsonl`),
        session.jsonl(),
    );
    const catalog = new SessionCatalog(sessionDir, (error) => assert.fail(String(error)));
    t.after(() => catalog.dispose());
    await catalog.reload();
    const native = () => new CombinedAutocompleteProvider([], cwd, fdPath);
    const wrapped = () =>
        createMentionAutocomplete(native(), { catalog, currentSessionFile: undefined });
    return { native, wrapped };
}

async function runEditor(provider: AutocompleteProvider, steps: readonly EditorStep[]) {
    let applied: (() => void) | undefined;
    const tui = {
        terminal: { rows: 40, columns: 80 },
        requestRender() {
            applied?.();
            applied = undefined;
        },
    };
    const editor = new Editor(tui as never, EDITOR_THEME as never, {
        autocompleteMaxVisible: 20,
    });
    editor.setAutocompleteProvider(provider);

    const pressTab = async () => {
        if (editor.isShowingAutocomplete()) {
            editor.handleInput("\t");
            return;
        }
        const rendered = new Promise<void>((resolve) => {
            applied = resolve;
        });
        editor.handleInput("\t");
        try {
            await within(rendered, "editor did not finish its autocomplete request");
        } finally {
            applied = undefined;
        }
    };
    for (const step of steps) {
        if ("setText" in step) {
            editor.setText(step.setText);
        } else if ("type" in step) {
            for (const character of step.type) editor.handleInput(character);
        } else if (step.key === "tab") {
            await pressTab();
        } else {
            editor.handleInput("\x1b[B");
        }
    }
    const state: EditorState = { text: editor.getText(), cursor: editor.getCursor() };
    return state;
}

function pathCandidates(text: string): string[] {
    const raw = text.trim();
    const unquoted =
        raw.startsWith('@"') && raw.endsWith('"')
            ? raw.slice(2, -1)
            : raw.startsWith('"') && raw.endsWith('"')
              ? raw.slice(1, -1)
              : raw;
    const candidates = [raw, unquoted];
    for (const value of [raw, unquoted]) {
        if (value.startsWith("@")) candidates.push(value.slice(1));
    }
    return candidates;
}

function assertNativeCompleted(state: EditorState, target: string, label: string) {
    assert.ok(
        pathCandidates(state.text).includes(target),
        `${label}: Pi's native editor must complete ${target}, got ${JSON.stringify(pathCandidates(state.text))}`,
    );
}

const fileScenarios: { name: string; target: string; steps: EditorStep[] }[] = [
    {
        name: "a plain @ file",
        target: "alpha.ts",
        steps: [{ setText: "@alp" }, { key: "tab" }],
    },
    {
        name: "a @ file whose name has spaces",
        target: "with space.md",
        steps: [{ setText: "@with" }, { key: "tab" }],
    },
    {
        name: "a @ file whose name contains @",
        target: "notes@2.md",
        steps: [{ setText: "@notes" }, { key: "tab" }],
    },
    {
        name: "a @ file whose name starts with @",
        target: "@start.md",
        steps: [{ setText: "@start" }, { key: "tab" }],
    },
    {
        name: "an accepted @ directory followed by a nested file",
        target: "src/index.ts",
        steps: [{ setText: "@sr" }, { key: "tab" }, { type: "ind" }, { key: "tab" }],
    },
    {
        name: "an accepted @ directory followed by directories and a file with spaces",
        target: "src/nested dir/deep file.txt",
        steps: [
            { setText: "@sr" },
            { key: "tab" },
            { type: "nest" },
            { key: "tab" },
            { type: "deep" },
            { key: "tab" },
        ],
    },
    {
        name: "an accepted @ directory followed by a nested directory containing @",
        target: "src/at@dir/inside.txt",
        steps: [
            { setText: "@sr" },
            { key: "tab" },
            { type: "at@d" },
            { key: "tab" },
            { type: "inside" },
            { key: "tab" },
        ],
    },
    {
        name: "an accepted @ directory whose own name starts with @ followed by a file",
        target: "@channel/inner.ts",
        steps: [{ setText: "@chan" }, { key: "tab" }, { type: "inner" }, { key: "tab" }],
    },
];

for (const scenario of fileScenarios) {
    test(`${scenario.name} completes the same way as Pi's native editor`, async (t) => {
        const env = await fixture(t);

        const expected = await runEditor(env.native(), scenario.steps);
        assertNativeCompleted(expected, scenario.target, scenario.name);
        const actual = await runEditor(env.wrapped(), scenario.steps);

        assert.deepEqual(actual, expected);
    });
}

test("plain @ offers a matching file and session together, with the file first and the session selectable", async (t) => {
    const env = await fixture(t);

    const expectedFile = await runEditor(env.native(), [{ setText: "@shared" }, { key: "tab" }]);
    assertNativeCompleted(expectedFile, "shared draft.md", "shared file");
    const actualFile = await runEditor(env.wrapped(), [
        { setText: "@shared" },
        { key: "tab" },
        { key: "tab" },
    ]);
    const actualSession = await runEditor(env.wrapped(), [
        { setText: "@shared" },
        { key: "tab" },
        { key: "down" },
        { key: "tab" },
    ]);

    assert.deepEqual(actualFile, expectedFile);
    assert.deepEqual(actualSession, {
        text: `${SESSION_TOKEN} `,
        cursor: { line: 0, col: SESSION_TOKEN.length + 1 },
    });
});

for (const scenario of [
    { label: "from plain @", query: "@session-arch" },
    { label: "from @@ while a file also matches", query: "@@shared" },
]) {
    test(`a session token chosen ${scenario.label} survives a later @ file completion`, async (t) => {
        const env = await fixture(t);

        const completedSession = await runEditor(env.wrapped(), [
            { setText: scenario.query },
            { key: "tab" },
        ]);
        const actual = await runEditor(env.wrapped(), [
            { setText: scenario.query },
            { key: "tab" },
            { type: "and @notes" },
            { key: "tab" },
        ]);
        const prefix = `${SESSION_TOKEN} and `;
        const expected = await runEditor(env.native(), [
            { setText: `${prefix}@notes` },
            { key: "tab" },
        ]);

        assert.deepEqual(completedSession, {
            text: `${SESSION_TOKEN} `,
            cursor: { line: 0, col: SESSION_TOKEN.length + 1 },
        });
        assert.ok(actual.text.startsWith(prefix), actual.text);
        assert.ok(expected.text.startsWith(prefix), expected.text);
        assertNativeCompleted(
            { ...expected, text: expected.text.slice(prefix.length) },
            "notes@2.md",
            `${scenario.label} file`,
        );
        assert.deepEqual(actual, expected);
    });
}

test("a @ directory starting with @ can be followed by a new @@ slash keyword for a session", async (t) => {
    const env = await fixture(t);

    const directory = await runEditor(env.native(), [{ setText: "@chan" }, { key: "tab" }]);
    assertNativeCompleted(directory, "@channel/", "leading @ directory");
    const actual = await runEditor(env.wrapped(), [
        { setText: "@chan" },
        { key: "tab" },
        { type: " @@feat/x" },
        { key: "tab" },
    ]);
    const expectedText = `${directory.text} ${SESSION_TOKEN} `;

    assert.deepEqual(actual, {
        text: expectedText,
        cursor: { line: 0, col: expectedText.length },
    });
});
