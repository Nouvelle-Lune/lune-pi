import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Value } from "typebox/value";
import { coreSettings, MENTION_CACHE_MAX_MB, MENTION_CACHE_MIN_MB } from "../src/core/settings.ts";
import { INDEX_BUDGET_MB } from "../src/mention/budget.ts";
import { createSettingsSandbox } from "../src/testing/index.ts";

async function fixture(t: TestContext) {
    const sandbox = await createSettingsSandbox({ prefix: "lune-core-settings-" });
    t.after(() => sandbox.dispose());
    return sandbox;
}

test("the Mention settings default to the index budget", async (t) => {
    const sandbox = await fixture(t);
    const { settings } = await sandbox.acquire(coreSettings);

    const expected = { cacheSizeMB: INDEX_BUDGET_MB };
    const actual = settings.get("mention");

    assert.deepEqual(actual, expected);
    assert.equal(await sandbox.readStored(coreSettings, "global"), undefined);
});

// The stored size used to bound another thing, so both earlier versions drop it.
for (const [version, stored] of [
    [1, { mention: { cacheSizeMB: 8 } }],
    [2, { $version: 2, mention: { cacheSizeMB: 8, textLimit: 12000 } }],
] as const) {
    test(`a Mention value stored by version ${version} falls back to the default`, async (t) => {
        const sandbox = await fixture(t);
        await sandbox.writeStored(coreSettings, "global", stored);

        const { settings } = await sandbox.acquire(coreSettings);

        assert.deepEqual(settings.get("mention"), { cacheSizeMB: INDEX_BUDGET_MB });
        assert.equal((await sandbox.readStored(coreSettings, "global"))?.["mention"], undefined);
    });
}

test("migration does not hide an invalid cache size of the current version", async (t) => {
    const sandbox = await fixture(t);
    await sandbox.writeStored(coreSettings, "global", {
        $version: 3,
        mention: { cacheSizeMB: MENTION_CACHE_MAX_MB + 1 },
    });

    await assert.rejects(sandbox.acquire(coreSettings));
});

for (const cacheSizeMB of [
    MENTION_CACHE_MIN_MB - 1,
    MENTION_CACHE_MAX_MB + 1,
    MENTION_CACHE_MIN_MB + 0.5,
]) {
    test(`a session cache size of ${cacheSizeMB} is rejected and the stored value is kept`, async (t) => {
        const sandbox = await fixture(t);
        const { settings } = await sandbox.acquire(coreSettings);

        await assert.rejects(settings.set("mention", { cacheSizeMB }));

        assert.deepEqual(settings.get("mention"), { cacheSizeMB: INDEX_BUDGET_MB });
        assert.equal(await sandbox.readStored(coreSettings, "global"), undefined);
    });
}

test("the smallest and largest cache sizes are accepted and stored globally", async (t) => {
    const sandbox = await fixture(t);
    const { settings } = await sandbox.acquire(coreSettings);

    await settings.set("mention", { cacheSizeMB: MENTION_CACHE_MIN_MB });
    await settings.set("mention", { cacheSizeMB: MENTION_CACHE_MAX_MB });

    const expected = { $version: 3, mention: { cacheSizeMB: MENTION_CACHE_MAX_MB } };
    const actual = await sandbox.readStored(coreSettings, "global");
    assert.deepEqual(actual, expected);
});

for (const { key, stored, other } of [
    { key: "mention", stored: { cacheSizeMB: 9 }, other: { cacheSizeMB: 8 } },
    { key: "sendNowKeys", stored: "f5", other: "f6" },
] as const) {
    test(`${key} is global only: a project file is refused and a project write is rejected`, async (t) => {
        const sandbox = await fixture(t);
        await sandbox.writeStored(coreSettings, "project", { $version: 3, [key]: stored });

        await assert.rejects(sandbox.acquire(coreSettings), /can only be stored globally/);

        // An untrusted project is not read, so the same file cannot reach the value.
        const { settings } = await sandbox.acquire(coreSettings, { projectTrusted: false });
        assert.deepEqual(settings.get(key), Value.Create(coreSettings.schema)[key]);
        await assert.rejects(
            settings.set(key, other, { scope: "project" }),
            /can only be stored globally/,
        );
    });
}

for (const keys of [
    "super+enter",
    "",
    "f5",
    "f12 ctrl+shift+super+k",
    "ctrl+, ctrl++",
    "  super+enter   alt+m  ",
]) {
    test(`the send now keys "${keys}" are accepted and stored globally`, async (t) => {
        const sandbox = await fixture(t);
        const { settings } = await sandbox.acquire(coreSettings);

        await settings.set("sendNowKeys", keys);

        const expected = { $version: 3, sendNowKeys: keys };
        const actual = await sandbox.readStored(coreSettings, "global");
        assert.deepEqual(actual, expected);
    });
}

for (const keys of [
    "cmd+enter",
    "enter",
    "m",
    "shift+m",
    "alt+",
    "super+enter,alt+m",
    "f13",
    "alt+m m",
]) {
    test(`the send now keys "${keys}" are rejected and nothing is stored`, async (t) => {
        const sandbox = await fixture(t);
        const { settings } = await sandbox.acquire(coreSettings);

        await assert.rejects(settings.set("sendNowKeys", keys));

        assert.equal(await sandbox.readStored(coreSettings, "global"), undefined);
    });
}

test("compacted messages are hidden by default and nothing is stored for it", async (t) => {
    const sandbox = await fixture(t);
    const { settings } = await sandbox.acquire(coreSettings);

    const actual = settings.get("showCompactedMessages");

    assert.equal(actual, false);
    assert.equal(await sandbox.readStored(coreSettings, "global"), undefined);
});
