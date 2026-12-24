import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Stats } from "node:fs";
import { test, type TestContext } from "node:test";
import { words } from "../../src/mention/search.ts";
import type { LocalSession, ReadSession, SessionSource } from "../../src/mention/session.ts";
import { SessionStore } from "../../src/mention/session-store.ts";
import { sessionInfo } from "../harness/session-fixtures.ts";

interface Spec {
    title?: string;
    /** A title the user gave, in place of the first request. */
    name?: string;
    /** Text of the later messages; the title is part of the message text as well. */
    text?: string;
    project?: string;
    source?: SessionSource;
    id?: string;
}

let counter = 0;
function session(spec: Spec = {}): ReadSession {
    counter += 1;
    const title = spec.title ?? "topic";
    return {
        session: sessionInfo({
            source: spec.source ?? "pi",
            path: `/sessions/${counter}.jsonl`,
            id: spec.id ?? `sess-${counter}-0000`,
            cwd: `/work/${spec.project ?? "project"}`,
            name: spec.name,
            firstRequest: title,
        }),
        text: `${title} ${spec.text ?? ""}`,
    };
}

/** Stores the sessions as a catalog load does, in a database of its own. */
async function indexed(t: TestContext, reads: readonly ReadSession[]) {
    const root = await mkdtemp(path.join(os.tmpdir(), "mention-search-"));
    const store = new SessionStore(path.join(root, "index.db"), (error) =>
        assert.fail(String(error)),
    );
    t.after(async () => {
        store.close();
        await rm(root, { recursive: true, force: true });
    });
    const files = reads.map((read) => ({
        path: read.session.path,
        stats: { ino: 1, size: 1, mtimeMs: 1 } as Stats,
        label: "Test",
        read: async () => read,
    }));
    const { sessions, errors } = await store.scan(files, new AbortController().signal);
    assert.deepEqual(errors, []);
    const byPath = new Map<string, LocalSession>(sessions.map((stored) => [stored.path, stored]));
    const given = new Map(reads.map((read) => [read.session.path, read]));
    return {
        /** Searches in the given order and answers with the objects the test made. */
        find: (query: string) =>
            store
                .search(
                    reads.map((read) => byPath.get(read.session.path)!),
                    query,
                )
                .map((found) => given.get(found.path)!),
        excerpt: (read: ReadSession, query: string) =>
            store.excerpt(byPath.get(read.session.path)!, query),
    };
}

const find = async (t: TestContext, reads: ReadSession[], query: string) =>
    (await indexed(t, reads)).find(query);

// words()

test("words lower-cases, normalizes width forms and drops punctuation", () => {
    const actual = words("Hello, ＷＯＲＬＤ-42!");
    assert.deepEqual(actual, ["hello", "world", "42"]);
});

test("words turns a Chinese run into overlapping pairs plus the last character", () => {
    const actual = words("缓存策略");
    assert.deepEqual(actual, ["缓存", "存策", "策略", "略"]);
});

test("words splits a mixed Latin and CJK run into the Latin part and the CJK pairs", () => {
    const actual = words("Pi的缓存");
    assert.deepEqual(actual, ["pi", "的缓", "缓存", "存"]);
});

test("words adds the parts of a camel-case word only when asked", () => {
    const withParts = words("SessionCatalog");
    const withoutParts = words("SessionCatalog", false);
    assert.deepEqual(withParts, ["sessioncatalog", "session", "catalog"]);
    assert.deepEqual(withoutParts, ["sessioncatalog"]);
});

// SessionStore.search()

test("sessions with every keyword are listed, and only those when any exist", async (t) => {
    const both = session({ text: "quokka walrus" });
    const first = session({ text: "quokka" });
    const second = session({ text: "walrus" });

    const actual = await find(t, [first, both, second], "quokka walrus");

    assert.deepEqual(actual, [both]);
});

test("when no session has every keyword, those with the most are listed", async (t) => {
    const two = session({ text: "quokka walrus" });
    const one = session({ text: "quokka" });
    const alsoTwo = session({ text: "walrus marmot" });

    const actual = await find(t, [one, two, alsoTwo], "quokka walrus marmot");

    assert.deepEqual(new Set(actual), new Set([two, alsoTwo]));
    assert.equal(actual.length, 2);
});

test("near misses need at least half of the keywords", async (t) => {
    const one = session({ text: "quokka" });

    assert.deepEqual(await find(t, [one], "quokka walrus"), [one]);
    assert.deepEqual(await find(t, [one], "quokka walrus marmot"), []);
});

test("a keyword matches the words it starts but not the middle of a word", async (t) => {
    const walrus = session({ text: "walrus" });
    const recap = session({ text: "recap" });

    assert.deepEqual(await find(t, [walrus, recap], "walr"), [walrus]);
    assert.deepEqual(await find(t, [walrus, recap], "alru"), []);
    assert.deepEqual(await find(t, [walrus, recap], "cap"), []);
    assert.deepEqual(await find(t, [walrus, recap], "rec"), [recap]);
});

test("a whole-word match ranks above a longer word it only starts", async (t) => {
    const longer = session({ text: "capture" });
    const whole = session({ text: "cap" });

    const actual = await find(t, [longer, whole], "cap");

    assert.deepEqual(actual, [whole, longer]);
});

test("Chinese keywords find text containing them, one character or two", async (t) => {
    const match = session({ text: "我们讨论缓存策略" });
    const other = session({ text: "完全不同的内容" });

    assert.deepEqual(await find(t, [other, match], "缓存"), [match]);
    assert.deepEqual(await find(t, [other, match], "缓"), [match]);
    assert.deepEqual(await find(t, [other, match], "策略"), [match]);
});

test("a camel-case word is found by its parts, while a camel-case keyword is not split", async (t) => {
    const joined = session({ text: "SessionCatalog" });
    const apart = session({ text: "session catalog" });

    assert.deepEqual(await find(t, [joined], "catalog"), [joined]);
    assert.deepEqual(await find(t, [joined], "session"), [joined]);
    // Read as parts, `SessionCatalog` would also match the session holding the two words apart.
    assert.deepEqual(await find(t, [apart, joined], "SessionCatalog"), [joined]);
});

test("a session whose id a keyword starts is listed first, even when no field holds it", async (t) => {
    const frequent = session({ text: "quokka quokka quokka" });
    const byId = session({ id: "quokka-0000-0000", text: "unrelated" });

    const actual = await find(t, [frequent, byId], "quokka");

    assert.deepEqual(actual, [byId, frequent]);
});

test("sessions with the keyword in the title, project or source come before text-only matches", async (t) => {
    const textOnly = session({ text: "marmot marmot marmot marmot" });
    const inTitle = session({ title: "marmot" });
    const inProject = session({ project: "marmot" });
    const agyText = session({ text: "agy agy agy" });
    const agy = session({ source: "agy" });

    const byTitle = await find(t, [textOnly, inTitle], "marmot");
    const byProject = await find(t, [textOnly, inProject], "marmot");
    const bySourceKey = await find(t, [agyText, agy], "agy");
    const bySourceName = await find(t, [agyText, agy], "antigravity");

    assert.deepEqual(byTitle, [inTitle, textOnly]);
    assert.deepEqual(byProject, [inProject, textOnly]);
    assert.deepEqual(bySourceKey, [agy, agyText]);
    assert.deepEqual(bySourceName, [agy]);
});

test("the session with more keywords in its metadata ranks above one that needs message text", async (t) => {
    const needsText = session({ text: "otter badger badger badger" });
    const oneInTitle = session({ title: "otter", text: "badger" });

    const actual = await find(t, [needsText, oneInTitle], "otter badger");

    assert.deepEqual(actual, [oneInTitle, needsText]);
});

test("equal metadata is ranked by how frequent the keyword is relative to the session's length", async (t) => {
    const rare = session({ text: "needle filler filler filler" });
    const dense = session({ text: "needle needle needle filler" });
    const unrelated = session({ text: "nothing here at all" });

    const actual = await find(t, [rare, unrelated, dense], "needle");

    assert.deepEqual(actual, [dense, rare]);
});

test("equal results keep the input order", async (t) => {
    const sessions = [1, 2, 3].map(() => session({ text: "same words" }));

    const forward = await find(t, sessions, "same");
    const backward = await find(t, [...sessions].reverse(), "same");

    assert.deepEqual(forward, sessions);
    assert.deepEqual(backward, [...sessions].reverse());
});

test("an empty or punctuation-only query lists every session in the input order", async (t) => {
    const sessions = [session({ text: "a" }), session({ text: "b" }), session({ text: "c" })];

    for (const query of ["", "   ", "!!", "，。 ..."]) {
        assert.deepEqual(await find(t, sessions, query), sessions, JSON.stringify(query));
    }
});

test("only the part of a title a row can show counts as title", async (t) => {
    // Mirrors the 200-character title limit of search.ts.
    const TITLE_LIMIT = 200;
    let padding = "";
    while (padding.length <= TITLE_LIMIT) padding += "filler ";
    const late = session({ name: `${padding}zebra`, text: "zebra" });
    const early = session({ name: `zebra ${padding}`, text: "zebra" });

    const actual = await find(t, [late, early], "zebra");

    // Both are found, but only the early word is title, so it ranks first despite the order.
    assert.deepEqual(actual, [early, late]);
});

// SessionStore.excerpt()

test("there is no excerpt when the title, project, source or id already hold every matching keyword", async (t) => {
    const found = session({
        title: "otter",
        project: "badger",
        source: "codex",
        id: "heron-0000",
        text: "otter badger codex heron",
    });
    const store = await indexed(t, [found]);

    for (const query of ["", "otter", "badger", "codex", "heron", "otter badger missing"]) {
        assert.equal(store.excerpt(found, query), undefined, JSON.stringify(query));
    }
});

test("an excerpt shows where the most of the hidden keywords stand together, on one line", async (t) => {
    const filler = "filler ".repeat(80);
    const found = session({
        text: `quokka alone ${filler}then the quokka\nmet a walrus ${filler}walrus alone`,
    });

    const actual = (await indexed(t, [found])).excerpt(found, "quokka walrus")!;

    assert.ok(actual.startsWith("…"), actual);
    assert.match(actual, /then the quokka met a walrus/);
    assert.doesNotMatch(actual, /\n|alone/);
});

test("an excerpt from the beginning of the text has no leading ellipsis", async (t) => {
    const found = session({ title: "topic", text: "quokka notes" });

    const actual = (await indexed(t, [found])).excerpt(found, "quokka");

    assert.equal(actual, "topic quokka notes");
});
