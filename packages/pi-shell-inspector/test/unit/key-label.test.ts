import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { formatKeyLabel } from "../../src/shell/key-label.ts";

describe("formatKeyLabel", () => {
    it("names super and alt as cmd and option on macOS, part by part", () => {
        const actual = formatKeyLabel("super+alt+b", "darwin");

        assert.equal(actual, "cmd+option+b");
    });

    it("maps every alternative separated by a slash", () => {
        const actual = formatKeyLabel("super+b/alt+x", "darwin");

        assert.equal(actual, "cmd+b/option+x");
    });

    it("leaves other modifiers and keys alone on macOS", () => {
        const actual = formatKeyLabel("ctrl+shift+b", "darwin");

        assert.equal(actual, "ctrl+shift+b");
    });

    it("leaves the key unchanged on other platforms", () => {
        for (const platform of ["linux", "win32"] as const) {
            assert.equal(formatKeyLabel("super+alt+b", platform), "super+alt+b");
        }
    });
});
