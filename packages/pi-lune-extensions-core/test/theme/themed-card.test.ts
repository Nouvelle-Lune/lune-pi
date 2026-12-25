import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";

import { publishThemeRenderer } from "../../src/theme/host.ts";
import {
    ThemedCard,
    type LuneActivity,
    type LuneRecord,
    type LuneThemeRenderer,
    type LuneVoice,
} from "../../src/theme/index.ts";
import { piTheme, removeThemeGlobals, rows } from "./harness.ts";

afterEach(removeThemeGlobals);

const activity: LuneActivity = { title: "jobs", entries: [] };
const record: LuneRecord = { title: "note", status: "done", blocks: [] };
const voice: LuneVoice = { name: "GOAL", mark: "✧" };
const click = {} as TuiMouseEvent;

function themeDrawing(card: Component): LuneThemeRenderer {
    return { version: 1, renderActivity: () => card };
}

function activityCard(content: () => LuneActivity | undefined = () => activity) {
    return new ThemedCard("renderActivity", content, {
        plain: rows("plain"),
        expanded: false,
        theme: piTheme,
    });
}

test("keeps its plain look while no theme draws this card", () => {
    const card = new ThemedCard("renderRecord", () => record, {
        plain: rows("plain"),
        expanded: false,
        theme: piTheme,
    });
    assert.deepEqual(card.render(40), ["plain"]);

    for (const theme of [
        themeDrawing(rows("themed")),
        { ...themeDrawing(rows("themed")), renderRecord: () => undefined as never },
        {
            ...themeDrawing(rows("themed")),
            version: 2 as 1,
            renderRecord: () => rows("themed"),
        },
    ]) {
        publishThemeRenderer(theme);
        assert.deepEqual(card.render(40), ["plain"]);
    }
});

test("draws the theme's card, made from the content, the options and Pi's theme", () => {
    const key = {};
    const asked: unknown[] = [];
    const theme = {
        version: 1 as const,
        label: "from this",
        renderActivity(...args: unknown[]): Component {
            asked.push(args);
            return { render: (width) => [this.label, `${width}`], invalidate() {} };
        },
    };
    publishThemeRenderer(theme);
    const card = new ThemedCard("renderActivity", () => activity, {
        plain: rows("plain"),
        expanded: true,
        key,
        theme: piTheme,
    });

    assert.deepEqual(card.render(40), ["from this", "40"]);
    assert.deepEqual(asked, [[activity, { expanded: true, key }, piTheme]]);
});

test("makes one card per theme object, however often the frame is drawn", () => {
    let reads = 0;
    const made = { first: 0, second: 0 };
    const theme = (name: "first" | "second"): LuneThemeRenderer => ({
        version: 1,
        renderActivity: () => {
            made[name]++;
            return rows(name);
        },
    });
    const card = activityCard(() => {
        reads++;
        return activity;
    });
    const first = theme("first");

    const release = publishThemeRenderer(first);
    card.render(40);
    assert.deepEqual(card.render(40), ["first"]);
    assert.deepEqual([reads, made.first], [1, 1]);

    release();
    assert.deepEqual(card.render(40), ["plain"]);
    publishThemeRenderer(first);
    assert.deepEqual(card.render(40), ["first"]);
    assert.deepEqual([reads, made.first], [1, 1]);

    publishThemeRenderer(theme("second"));
    card.render(40);
    assert.deepEqual(card.render(40), ["second"]);
    assert.deepEqual([reads, made.second], [2, 1]);
});

test("draws nothing with the theme when there is no content, and the plain look without it", () => {
    const card = activityCard(() => undefined);
    const release = publishThemeRenderer(themeDrawing(rows("themed")));

    assert.deepEqual(card.render(40), []);
    release();
    assert.deepEqual(card.render(40), ["plain"]);
});

test("follows a voice method that comes and goes on the same theme", () => {
    let narrative = false;
    publishThemeRenderer({
        ...themeDrawing(rows()),
        get renderVoice() {
            return narrative ? () => rows("voice") : undefined;
        },
    });
    const card = new ThemedCard("renderVoice", () => voice, {
        plain: rows("plain"),
        expanded: false,
        theme: piTheme,
    });

    assert.deepEqual(card.render(40), ["plain"]);
    narrative = true;
    assert.deepEqual(card.render(40), ["voice"]);
    narrative = false;
    assert.deepEqual(card.render(40), ["plain"]);
});

type Source = "content" | "method" | "render" | "handleMouse";

for (const failing of ["content", "method", "render", "handleMouse"] as const) {
    test(`keeps the plain look after the ${failing} throws, until another theme takes over`, () => {
        let source: Source | undefined = failing;
        let attempts = 0;
        const fail = (at: Source) => {
            if (at !== source) return;
            attempts++;
            throw new Error(`${at} failed`);
        };
        publishThemeRenderer({
            version: 1,
            renderActivity: () => {
                fail("method");
                return {
                    render: () => {
                        fail("render");
                        return ["themed"];
                    },
                    handleMouse: () => {
                        fail("handleMouse");
                        return undefined;
                    },
                    invalidate() {},
                };
            },
        });
        const card = activityCard(() => {
            fail("content");
            return activity;
        });

        if (failing === "handleMouse") assert.equal(card.handleMouse(click), undefined);
        assert.deepEqual(card.render(40), ["plain"]);
        assert.deepEqual(card.render(40), ["plain"]);
        assert.equal(card.handleMouse(click), undefined);
        assert.equal(attempts, 1);

        source = undefined;
        publishThemeRenderer(themeDrawing(rows("later")));
        assert.deepEqual(card.render(40), ["later"]);
    });
}

test("passes mouse events to the theme's card, also before it was ever drawn", () => {
    const result = {} as TuiMouseEventResult;
    const events: TuiMouseEvent[] = [];
    publishThemeRenderer(
        themeDrawing({
            ...rows("themed"),
            handleMouse: (event) => {
                events.push(event);
                return result;
            },
        }),
    );

    assert.equal(activityCard().handleMouse(click), result);
    assert.deepEqual(events, [click]);
});

test("gives no mouse result without a theme or when its card takes no mouse", () => {
    const card = activityCard();
    assert.equal(card.handleMouse(click), undefined);

    publishThemeRenderer(themeDrawing(rows("themed")));
    assert.equal(card.handleMouse(click), undefined);
    assert.deepEqual(card.render(40), ["themed"]);
});

test("invalidates the theme's card and the plain look, also before the first frame", () => {
    const invalidated: string[] = [];
    const component = (name: string): Component => ({
        render: () => [name],
        invalidate: () => void invalidated.push(name),
    });
    publishThemeRenderer(themeDrawing(component("themed")));
    const card = new ThemedCard("renderActivity", () => activity, {
        plain: component("plain"),
        expanded: false,
        theme: piTheme,
    });

    card.invalidate();
    assert.deepEqual(invalidated, ["plain"]);
    card.render(40);
    invalidated.length = 0;
    card.invalidate();
    assert.deepEqual(invalidated.sort(), ["plain", "themed"]);
});
