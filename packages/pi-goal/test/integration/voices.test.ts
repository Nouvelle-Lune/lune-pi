/** How the goal speaks in Core Theme's narrative transcript, through Pi's renderer registry. */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import {
    blocked,
    clock,
    complete,
    createGate,
    fail,
    goalCall,
    Harness,
    held,
    MINUTE,
    say,
    setWakeup,
    until,
    wakeup,
} from "../harness.ts";

const RENDERER = Symbol.for("@lune_99/pi-core-theme/renderer/v1");
const PRESENTERS = Symbol.for("@lune_99/pi-core-theme/tool-presenter/v1");
const hosts = globalThis as Record<symbol, unknown>;

interface Voice {
    name: string;
    mark: string;
    place?: "opens" | "closes";
    status?: string;
    text?: string;
    about?: string;
    heading?: string;
    items?: string[];
    change?: { from: string; to: string };
}
interface Heading {
    summary?: string;
    told?: { verb: string; one: string };
    voice?: Voice;
}
interface Surface {
    render(width: number): string[];
    invalidate(): void;
}

const theme = { fg: (_tone: string, text: string) => text, bold: (text: string) => text };
/** What the stand-in theme draws in place of a voice. */
const VOICED = "<voice>";

/** Stands in for Core Theme: while `narrative`, it publishes a renderer that draws voices. */
function standInTheme(t: TestContext) {
    const spoken: Voice[] = [];
    const state = { narrative: true };
    const renderVoice = (voice: Voice): Surface => {
        spoken.push(voice);
        return { render: () => [VOICED], invalidate() {} };
    };
    Object.defineProperty(hosts, RENDERER, {
        configurable: true,
        value: {
            version: 1,
            get renderVoice() {
                return state.narrative ? renderVoice : undefined;
            },
        },
    });
    t.after(() => {
        delete hosts[RENDERER];
    });
    return { spoken, state };
}

/** A message of the package's as Pi would mount it. */
function mount(h: Harness, message: { customType: string; details?: unknown; content?: unknown }) {
    const renderer = h.session.extensionRunner.getMessageRenderer(message.customType);
    assert.ok(renderer, `a renderer for ${message.customType}`);
    const surface = renderer(
        { role: "custom", display: true, timestamp: Date.now(), ...message } as never,
        { expanded: false } as never,
        theme as never,
    ) as Surface | undefined;
    assert.ok(surface);
    return surface;
}

const drawn = (surface: Surface) => surface.render(80).join("\n");

/** Each stored note's event and the voice it speaks with. */
function noteVoices(h: Harness, spoken: Voice[]) {
    return h.messages("pi-goal:note").map((entry) => {
        const before = spoken.length;
        drawn(mount(h, entry));
        assert.equal(spoken.length, before + 1, "one voice per note");
        const { event } = entry.details as { event: { kind: string } };
        return { kind: event.kind, voice: spoken.at(-1)! };
    });
}
const placed = (notes: ReturnType<typeof noteVoices>) =>
    notes.map(({ kind, voice }) => [kind, voice.name, voice.place]);

function presenter(name: "goal" | "wakeup") {
    const registry = hosts[PRESENTERS] as {
        presenters: Map<string, { presentHeading(context: object): Heading | undefined }>;
    };
    const found = registry.presenters.get(name);
    assert.ok(found, `a presenter for ${name}`);
    return found;
}
/** The arguments, result and failure of each call of one tool, in order. */
function callsOf(h: Harness, name: string) {
    const args = h.entries.flatMap((entry) =>
        entry.type === "message" && entry.message.role === "assistant"
            ? entry.message.content.flatMap((part) =>
                  part.type === "toolCall" && part.name === name ? [part.arguments] : [],
              )
            : [],
    );
    return h.toolResults(name).map((result, index) => ({
        args: args[index]!,
        isError: result.isError,
        result: { details: result.details },
    }));
}
const headings = (h: Harness, name: "goal" | "wakeup") =>
    callsOf(h, name).map((call) => presenter(name).presentHeading(call));

test("a run that goes on, pauses, resumes and ends notes each with its voice and place", async (t) => {
    const { spoken } = standInTheme(t);
    const h = await Harness.create(t);
    h.script(say("one"), held(createGate()));
    await h.prompt("/goal OBJ-ALPHA");
    await until(() => h.requests.length === 2, "the goal went on");
    await h.prompt("/goal pause");
    await h.settle(2, 300);
    h.script(blocked());
    await h.prompt("/goal resume");
    await h.settle(3);
    await h.prompt("/goal clear");
    await h.idle();

    const notes = noteVoices(h, spoken);
    assert.deepEqual(placed(notes), [
        ["continued", "GOAL", "opens"],
        ["paused", "GOAL", "closes"],
        ["restarted", "GOAL", "opens"],
        ["ended", "GOAL", undefined],
    ]);
    assert.equal(notes[0]!.voice.heading, "OBJ-ALPHA");
    assert.equal(notes[2]!.voice.heading, "OBJ-ALPHA");
});

test("a kept standalone wakeup and the wakeup that fires speak as a wakeup", async (t) => {
    const { spoken } = standInTheme(t);
    const h = await Harness.create(t);
    h.script(setWakeup("STANDALONE-CHECK", { wait: false }), say("ok"));
    await h.prompt("remind me");
    await h.settle(2);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(3);
    h.script(blocked());
    clock.advance(61 * MINUTE);
    await h.settle(4);

    const notes = noteVoices(h, spoken);
    assert.deepEqual(placed(notes), [
        ["wakeup-kept", "WAKEUP", undefined],
        ["woke", "WAKEUP", "opens"],
    ]);
    assert.equal(notes[1]!.voice.text, "STANDALONE-CHECK");
});

for (const narrative of [true, false]) {
    const shown = narrative ? "without a pop-up in narrative" : "with a pop-up otherwise";
    test(`a stalled goal adds its note to the transcript, ${shown}`, async (t) => {
        const stand = standInTheme(t);
        stand.state.narrative = narrative;
        const h = await Harness.create(t);
        h.script(say("one"), say("two"), say("three"));
        await h.prompt("/goal OBJ-ALPHA");
        await h.settle(3, 300);

        assert.equal(h.goal()?.stop?.kind, "stalled");
        assert.equal(h.warnings().length, narrative ? 0 : 1);
        const stalled = h
            .messages("pi-goal:note")
            .filter(
                (entry) => (entry.details as { event: { kind: string } }).event.kind === "stalled",
            );
        assert.equal(stalled.length, 1);
        stand.state.narrative = true;
        drawn(mount(h, stalled[0]!));
        assert.equal(stand.spoken.at(-1)?.place, "closes");
    });
}

test("a blocked or failed goal raises no pop-up, and the failure's note closes with its reason", async (t) => {
    const { spoken } = standInTheme(t);
    const h = await Harness.create(t);
    h.script(blocked(), fail("PROVIDER-SAYS-usage limit reached"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    await h.prompt("how is it going?");
    await h.settle(2, 300);

    assert.equal(h.goal()?.pause?.cause, "failed");
    const popUps = h.notifications.filter((notice) => notice.level !== "info");
    assert.deepEqual(popUps, []);
    const [paused] = noteVoices(h, spoken).filter((note) => note.kind === "paused");
    assert.equal(paused?.voice.place, "closes");
    assert.equal(paused?.voice.mark, "✕");
    assert.match(paused?.voice.items?.join() ?? "", /PROVIDER-SAYS/);
});

test("goal calls head nothing without the theme, so other displays keep their own", async (t) => {
    const { state } = standInTheme(t);
    const h = await Harness.create(t);
    h.script(setWakeup("GOAL-CHECK"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    h.script(complete(), say("final reply"));
    await h.prompt("done?");
    await h.settle(3);

    assert.ok([...headings(h, "goal"), ...headings(h, "wakeup")].every(Boolean));
    state.narrative = false;
    assert.deepEqual([...headings(h, "goal"), ...headings(h, "wakeup")], [undefined, undefined]);
    delete hosts[RENDERER];
    assert.deepEqual([...headings(h, "goal"), ...headings(h, "wakeup")], [undefined, undefined]);
});

test("only a wakeup call that ends the run has a voice, and it closes", async (t) => {
    standInTheme(t);
    const h = await Harness.create(t);
    h.script(
        setWakeup("GOAL-CHECK", { wait: false }),
        wakeup({ action: "cancel" }),
        wakeup({ action: "cancel" }),
        setWakeup("GOAL-AGAIN"),
    );
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(4);
    h.script(wakeup({ action: "wait" }));
    h.event();
    await h.settle(5);

    const actual = headings(h, "wakeup").map((heading) => [
        heading?.summary,
        heading?.voice?.name,
        heading?.voice?.place,
    ]);
    assert.deepEqual(actual, [
        ["GOAL-CHECK", undefined, undefined],
        ["GOAL-CHECK", undefined, undefined],
        ["", undefined, undefined],
        ["GOAL-AGAIN", "GOAL", "closes"],
        ["GOAL-AGAIN", "GOAL", "closes"],
    ]);
    assert.equal(headings(h, "wakeup")[3]?.voice?.about, "GOAL-AGAIN");
    assert.ok(headings(h, "wakeup").every((heading) => heading?.told?.one === "wakeup"));
});

test("waiting without a goal speaks as a wakeup, not as the goal", async (t) => {
    standInTheme(t);
    const h = await Harness.create(t);
    h.script(setWakeup("STANDALONE-CHECK"));
    await h.prompt("check it later");
    await h.settle(1);

    const [actual] = headings(h, "wakeup");
    assert.equal(actual?.voice?.name, "WAKEUP");
    assert.equal(actual?.voice?.place, "closes");
});

test("a need closes the turn, met evidence does not, and a refused call has no voice", async (t) => {
    standInTheme(t);
    const h = await Harness.create(t);
    h.script(blocked("NEED-ACCESS"));
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    h.script(
        goalCall({ action: "revise", objective: "OBJ-BETA", quote: "never said" }),
        complete(),
        say("final reply"),
    );
    await h.prompt("go on");
    await h.settle(4);

    const actual = headings(h, "goal").map((heading) => [
        heading?.voice?.place,
        heading?.voice?.items,
    ]);
    assert.deepEqual(actual, [
        ["closes", ["NEED-ACCESS"]],
        [undefined, undefined],
        [undefined, ["requirement: met"]],
    ]);
});

test("a revision by the agent's call is told once in narrative and again in the plain look", async (t) => {
    const { spoken, state } = standInTheme(t);
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    h.script(goalCall({ action: "revise", objective: "OBJ-BETA", quote: "use rust" }), blocked());
    await h.prompt("use rust");
    await h.settle(3);
    const [first, revised] = h.messages("pi-goal:objective");
    assert.ok(first && revised);

    const call = headings(h, "goal")[1]?.voice;
    assert.deepEqual([call?.change?.from, call?.change?.to], ["OBJ-ALPHA", "OBJ-BETA"]);

    drawn(mount(h, first));
    assert.equal(spoken.at(-1)?.place, "opens");
    assert.equal(spoken.at(-1)?.text, "OBJ-ALPHA");

    const before = spoken.length;
    const surface = mount(h, revised);
    assert.equal(drawn(surface), "");
    assert.equal(spoken.length, before);
    state.narrative = false;
    assert.match(drawn(surface), /OBJ-ALPHA[\s\S]*OBJ-BETA/);
});

test("the display is chosen on every render, not once", async (t) => {
    const { state } = standInTheme(t);
    state.narrative = false;
    const h = await Harness.create(t);
    h.script(blocked());
    await h.prompt("/goal OBJ-ALPHA");
    await h.settle(1);
    const [objective] = h.messages("pi-goal:objective");
    const surface = mount(h, objective!);
    const plain = drawn(surface);
    assert.match(plain, /OBJ-ALPHA/);

    state.narrative = true;
    assert.equal(drawn(surface), VOICED);
    state.narrative = false;
    assert.equal(drawn(surface), plain);
    delete hosts[RENDERER];
    assert.equal(drawn(surface), plain);
});

test("a note from a session before notes had events keeps the plain look", async (t) => {
    const { spoken } = standInTheme(t);
    const h = await Harness.create(t);

    const surface = mount(h, {
        customType: "pi-goal:note",
        content: "text",
        details: { title: "OLD-TITLE", body: "OLD-BODY", tone: "muted" },
    });

    assert.match(drawn(surface), /OLD-TITLE[\s\S]*OLD-BODY/);
    assert.equal(spoken.length, 0);
});

test("shutting down releases both presenters", async (t) => {
    const h = await Harness.create(t);
    presenter("goal");
    presenter("wakeup");

    await h.close();

    const { presenters } = hosts[PRESENTERS] as { presenters: Map<string, unknown> };
    assert.equal(presenters.has("goal"), false);
    assert.equal(presenters.has("wakeup"), false);
});
