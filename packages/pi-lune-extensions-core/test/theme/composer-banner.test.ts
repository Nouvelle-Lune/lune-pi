import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { publishComposerFrame } from "../../src/theme/host.ts";
import {
    ComposerBanner,
    type ComposerBannerContent,
    type ComposerFrameHost,
} from "../../src/theme/index.ts";
import { piTheme, removeThemeGlobals, rows } from "./harness.ts";

afterEach(removeThemeGlobals);

function banner(content: () => ComposerBannerContent) {
    return new ComposerBanner(content, { plain: rows("plain"), theme: piTheme });
}

test("keeps its plain look while no active frame draws banners", () => {
    const notice = banner(() => ({ label: "indexing", body: "1 of 2" }));
    assert.deepEqual(notice.render(40), ["plain"]);

    for (const frame of [
        { version: 1, active: false, renderAboveBanner: () => ["framed"] },
        { version: 1, active: true },
    ] as const) {
        publishComposerFrame(frame);
        assert.deepEqual(notice.render(40), ["plain"]);
    }
});

test("lets an active frame draw it, with the content read anew on every frame", () => {
    let progress = 0;
    const themes: unknown[] = [];
    publishComposerFrame({
        version: 1,
        active: true,
        renderAboveBanner: (width, theme, content) => {
            themes.push(theme);
            return [`${width} ${content.label} ${content.body}`];
        },
    });
    const notice = banner(() => ({ label: "indexing", body: `${++progress}` }));

    assert.deepEqual(notice.render(40), ["40 indexing 1"]);
    assert.deepEqual(notice.render(60), ["60 indexing 2"]);
    assert.equal(themes[0], piTheme);
});

for (const failing of ["content", "frame"] as const) {
    test(`keeps the plain look after the ${failing} throws, until another frame takes over`, () => {
        let broken = true;
        let attempts = 0;
        const fail = (at: typeof failing) => {
            if (!broken || at !== failing) return;
            attempts++;
            throw new Error(`${at} failed`);
        };
        const frame = (row: string): ComposerFrameHost => ({
            version: 1,
            active: true,
            renderAboveBanner: () => {
                fail("frame");
                return [row];
            },
        });
        publishComposerFrame(frame("first"));
        const notice = banner(() => {
            fail("content");
            return { label: "indexing", body: "" };
        });

        assert.deepEqual(notice.render(40), ["plain"]);
        assert.deepEqual(notice.render(40), ["plain"]);
        assert.equal(attempts, 1);

        broken = false;
        publishComposerFrame(frame("later"));
        assert.deepEqual(notice.render(40), ["later"]);
    });
}
