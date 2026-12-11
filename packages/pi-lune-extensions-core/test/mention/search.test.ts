import assert from "node:assert/strict";
import { test } from "node:test";
import { prepareSearch, searchSessions, words } from "../../src/mention/search.ts";
import type { LocalSession, SessionSource } from "../../src/mention/session.ts";

interface Spec {
    title?: string;
    /** Text of the later messages; the title is part of the message text as well. */
    text?: string;
    project?: string;
    source?: SessionSource;
    id?: string;
    messageCount?: number;
}

let counter = 0;
function session(spec: Spec = {}): LocalSession {
    counter += 1;
    const title = spec.title ?? "topic";
    return {
        source: spec.source ?? "pi",
        path: `/sessions/${counter}.jsonl`,
        id: spec.id ?? `sess-${counter}-0000`,
        cwd: `/work/${spec.project ?? "project"}`,
        created: new Date(0),
        modified: new Date(0),
        messageCount: spec.messageCount ?? 1,
        firstMessage: title,
        allMessagesText: `${title} ${spec.text ?? ""}`,
    };
}

const find = (sessions: LocalSession[], query: string, exclude?: string) =>
    searchSessions(sessions, query, exclude);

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

// searchSessions()

test("every keyword must match", () => {
    const both = session({ text: "quokka walrus" });
    const first = session({ text: "quokka" });
    const second = session({ text: "walrus" });

    const actual = find([first, both, second], "quokka walrus");

    assert.deepEqual(actual, [both]);
});

test("a keyword matches the words it starts but not the middle of a word", () => {
    const walrus = session({ text: "walrus" });
    const recap = session({ text: "recap" });

    assert.deepEqual(find([walrus, recap], "walr"), [walrus]);
    assert.deepEqual(find([walrus, recap], "alru"), []);
    assert.deepEqual(find([walrus, recap], "cap"), []);
    assert.deepEqual(find([walrus, recap], "rec"), [recap]);
});

test("a whole-word match ranks above a longer word it only starts", () => {
    const longer = session({ text: "capture" });
    const whole = session({ text: "cap" });

    const actual = find([longer, whole], "cap");

    assert.deepEqual(actual, [whole, longer]);
});

test("Chinese keywords find text containing them, one character or two", () => {
    const match = session({ text: "我们讨论缓存策略" });
    const other = session({ text: "完全不同的内容" });

    assert.deepEqual(find([other, match], "缓存"), [match]);
    assert.deepEqual(find([other, match], "缓"), [match]);
    assert.deepEqual(find([other, match], "策略"), [match]);
});

test("a camel-case word is found by its parts, while a camel-case keyword is not split", () => {
    const joined = session({ text: "SessionCatalog" });
    const apart = session({ text: "session catalog" });

    assert.deepEqual(find([joined], "catalog"), [joined]);
    assert.deepEqual(find([joined], "session"), [joined]);
    // Read as parts, `SessionCatalog` would also match the session holding the two words apart.
    assert.deepEqual(find([apart, joined], "SessionCatalog"), [joined]);
});

test("a session whose id a keyword starts is listed first, even when no field holds it", () => {
    const frequent = session({ text: "quokka quokka quokka" });
    const byId = session({ id: "quokka-0000-0000", text: "unrelated" });

    const actual = find([frequent, byId], "quokka");

    assert.deepEqual(actual, [byId, frequent]);
});

test("sessions with the keyword in the title, project or source come before text-only matches", () => {
    const textOnly = session({ text: "marmot marmot marmot marmot" });
    const inTitle = session({ title: "marmot" });
    const inProject = session({ project: "marmot" });
    const agyText = session({ text: "agy agy agy" });
    const agy = session({ source: "agy" });

    const byTitle = find([textOnly, inTitle], "marmot");
    const byProject = find([textOnly, inProject], "marmot");
    const bySourceKey = find([agyText, agy], "agy");
    const bySourceName = find([agyText, agy], "antigravity");

    assert.deepEqual(byTitle, [inTitle, textOnly]);
    assert.deepEqual(byProject, [inProject, textOnly]);
    assert.deepEqual(bySourceKey, [agy, agyText]);
    assert.deepEqual(bySourceName, [agy]);
});

test("the session with more keywords in its metadata ranks above one that needs message text", () => {
    const needsText = session({ text: "otter badger badger badger" });
    const oneInTitle = session({ title: "otter", text: "badger" });

    const actual = find([needsText, oneInTitle], "otter badger");

    assert.deepEqual(actual, [oneInTitle, needsText]);
});

test("equal metadata is ranked by how frequent the keyword is relative to the session's length", () => {
    const rare = session({ text: "needle filler filler filler" });
    const dense = session({ text: "needle needle needle filler" });
    const unrelated = session({ text: "nothing here at all" });

    const actual = find([rare, unrelated, dense], "needle");

    assert.deepEqual(actual, [dense, rare]);
});

test("equal results keep the input order", () => {
    const sessions = [1, 2, 3].map(() => session({ text: "same words" }));

    const forward = find(sessions, "same");
    const backward = find([...sessions].reverse(), "same");

    assert.deepEqual(forward, sessions);
    assert.deepEqual(backward, [...sessions].reverse());
});

test("the running session and sessions without messages are never listed", () => {
    const running = session({ text: "quokka" });
    const empty = session({ text: "quokka", messageCount: 0 });
    const kept = session({ text: "quokka" });

    assert.deepEqual(find([running, empty, kept], "quokka", running.path), [kept]);
    assert.deepEqual(find([running, empty, kept], "", running.path), [kept]);
});

test("an empty or punctuation-only query lists every session in the input order", () => {
    const sessions = [session({ text: "a" }), session({ text: "b" }), session({ text: "c" })];

    for (const query of ["", "   ", "!!", "，。 ..."]) {
        assert.deepEqual(find(sessions, query), sessions, JSON.stringify(query));
    }
});

test("only the part of the first message a row can show counts as title", () => {
    // Mirrors the 200-character title limit of search.ts.
    const TITLE_LIMIT = 200;
    let padding = "";
    while (padding.length <= TITLE_LIMIT) padding += "filler ";
    const late = session({ title: `${padding}zebra` });
    const early = session({ title: `zebra ${padding}` });

    const actual = find([late, early], "zebra");

    // Both are found, but only the early word is title, so it ranks first despite the order.
    assert.deepEqual(actual, [early, late]);
});

// prepareSearch()

test("an aborted prepareSearch leaves searches correct", async () => {
    const sessions = [session({ text: "quokka" }), session({ text: "walrus" })];
    const controller = new AbortController();
    controller.abort();

    await prepareSearch(sessions, controller.signal);
    const actual = find(sessions, "walrus");

    assert.deepEqual(actual, [sessions[1]]);
});

test("prepareSearch keeps working after an earlier one was aborted midway", async () => {
    const sessions = Array.from({ length: 4 }, (_, index) =>
        session({ text: Array.from({ length: 30_000 }, (_, n) => `w${index}x${n}`).join(" ") }),
    );
    const controller = new AbortController();
    const first = prepareSearch(sessions, controller.signal);
    controller.abort();
    await first;

    await prepareSearch(sessions, new AbortController().signal);
    const actual = find(sessions, "w2x29999");

    assert.deepEqual(actual, [sessions[2]]);
});

test("prepareSearch gives the event loop a turn while indexing a large list", async () => {
    const sessions = Array.from({ length: 4 }, (_, index) =>
        session({ text: Array.from({ length: 50_000 }, (_, n) => `w${index}x${n}`).join(" ") }),
    );
    let turnTaken = false;
    setImmediate(() => {
        turnTaken = true;
    });

    await prepareSearch(sessions, new AbortController().signal);

    // Each session takes far longer than one slice, so the callback ran before the end.
    assert.equal(turnTaken, true);
});
