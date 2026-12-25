import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DEFAULT_SUMMARY_RETRY } from "../../src/options.ts";
import { resolveCompactionSettings } from "../../src/settings/schema.ts";
import { createCompactionSection } from "../../src/settings/section.ts";
import { withCompactionSettings } from "../harness/settings-host.ts";

const SUMMARY_REFERENCE = { provider: "summary-provider", id: "summary-model" };
const CLASSIFIER_REFERENCE = { provider: "jev-provider", id: "jev-classifier" };

test("configuration defaults enable session-following summaries and automatic classifier selection", async () => {
    // A fresh settings lease exposes schema defaults and follows Pi's session model and effort.
    await withCompactionSettings("lune-configuration-", async (settings) => {
        const actual = settings.snapshot();
        assert.equal(actual.enabled, true);
        assert.equal(actual.summaryModel, null);
        assert.equal(actual.classifier, null);
        assert.equal(actual.jevEnabled, false);
        assert.equal(actual.classifierConcurrency, 2);
        assert.equal(actual.preserveFailureSignals, true);
        assert.equal(actual.summaryMaxRetries, 3);
        assert.equal(actual.jevMinResultChars, 500);
        assert.equal(actual.softCompactionMode, "off");
        assert.equal(actual.softCompactionDropThreshold, 0.6);
        assert.equal(actual.softCompactionMinChars, 1_500);
        assert.equal(actual.softCompactionTriggerRatio, 0.85);
        assert.equal(actual.softCompactionMaxPostRatio, 0.5);
        assert.equal(actual.softCompactionMaxConsecutivePasses, 2);
        assert.deepEqual(actual.policy, {
            deleteThreshold: 0.7,
            deletableTools: [
                "read",
                "grep",
                "find",
                "ls",
                "codemode",
                "bash",
                "edit",
                "powershell",
                "tool_search",
            ],
        });
        const expected = { provider: "session-provider", id: "session-model" };
        const resolved = resolveCompactionSettings(actual, {
            model: expected as never,
            thinkingLevel: "high",
        });
        assert.deepEqual(resolved?.summaryModel, expected);
        assert.equal(resolved?.summaryThinkingLevel, "high");
        assert.equal(resolved?.preserveFailureSignals, true);
        assert.deepEqual(resolved?.summaryRetry, DEFAULT_SUMMARY_RETRY);
        assert.deepEqual(resolved?.softCompaction, {
            mode: "off",
            triggerRatio: 0.85,
            maxPostMaskRatio: 0.5,
            minChars: 1_500,
            dropThreshold: 0.6,
            keepRecentTokens: 20_000,
            minReclaimTokens: 10_000,
            maxConsecutivePasses: 2,
            classifier: null,
            concurrency: 2,
        });
        assert.equal(resolveCompactionSettings({ ...actual, enabled: false }), null);
    });
});

test("following requires a session model while explicit models preserve independent thinking", async () => {
    // Session-following requires a model, while an explicitly selected model keeps its saved effort.
    await withCompactionSettings("lune-configuration-", async (settings) => {
        await settings.set("enabled", true);
        assert.throws(() => resolveCompactionSettings(settings.snapshot()), /No session model/);
        await settings.set("summaryModel", SUMMARY_REFERENCE);
        await settings.set("summaryThinkingLevel", "max");
        const actual = resolveCompactionSettings(settings.snapshot(), {
            model: { provider: "session-provider", id: "session-model" } as never,
            thinkingLevel: "low",
        });
        assert.deepEqual(actual?.summaryModel, SUMMARY_REFERENCE);
        assert.equal(actual?.summaryThinkingLevel, "max");
        assert.deepEqual(actual?.jev, { enabled: false });
    });
});

test("preprocessing supports automatic or explicit classifiers without endpoint settings", async () => {
    // Jev resolves to the automatic classifier until the user selects a provider-qualified model.
    await withCompactionSettings("lune-configuration-", async (settings) => {
        await settings.set("enabled", true);
        await settings.set("summaryModel", SUMMARY_REFERENCE);
        await settings.set("jevEnabled", true);
        assert.deepEqual(resolveCompactionSettings(settings.snapshot())?.jev, {
            enabled: true,
            model: null,
            concurrency: 2,
            minResultChars: 500,
        });
        await settings.set("classifier", CLASSIFIER_REFERENCE);
        await settings.set("jevMinResultChars", 0);
        assert.deepEqual(resolveCompactionSettings(settings.snapshot())?.jev, {
            enabled: true,
            model: CLASSIFIER_REFERENCE,
            concurrency: 2,
            minResultChars: 0,
        });
        await assert.rejects(
            settings.set("policy", {
                deleteThreshold: 0.1,
                deletableTools: [],
                concurrency: 2,
            } as never),
            /Invalid/,
        );
    });
});

test("settings accept direct drop confidence from zero through one and reject values outside it", async () => {
    // The schema accepts both confidence endpoints and rejects values outside the closed interval.
    await withCompactionSettings("lune-confidence-", async (settings) => {
        for (const value of [0, 0.7, 1]) {
            await settings.set("policy", { ...settings.get("policy"), deleteThreshold: value });
            assert.equal(settings.get("policy").deleteThreshold, value);
        }
        for (const value of [-0.01, 1.01])
            await assert.rejects(
                settings.set("policy", { ...settings.get("policy"), deleteThreshold: value }),
                /Invalid/,
            );
    });
});

test("confidence saved through either settings scope reloads unchanged without version markers", async () => {
    // Nested field edits persist independently by scope and survive a backend reload.
    await withCompactionSettings("lune-confidence-reload-", async (settings, environment) => {
        const section = createCompactionSection(settings, () => []);
        const confidence = section.fields.find(({ id }) => id === '["policy","deleteThreshold"]')!;
        await confidence.set(0.7, "global");
        await confidence.set(0.2, "project");
        await settings.reload();
        assert.equal(settings.inspect("policy").globalValue?.deleteThreshold, 0.7);
        assert.equal(settings.get("policy").deleteThreshold, 0.2);
        for (const [settingsPath, expectedThreshold] of [
            [environment.settingsPath("global"), 0.7],
            [environment.settingsPath("project"), 0.2],
        ] as const) {
            const saved = JSON.parse(await readFile(settingsPath, "utf8"));
            assert.equal(saved.policy.deleteThreshold, expectedThreshold);
            assert.equal(Object.hasOwn(saved, "version"), false);
        }
    });
});

test("classifier concurrency resolves into the Jev options and is validated by the schema", async () => {
    // The configured value reaches the resolved Jev options only while Jev is enabled.
    await withCompactionSettings("lune-concurrency-", async (settings) => {
        await settings.set("enabled", true);
        await settings.set("summaryModel", SUMMARY_REFERENCE);
        await settings.set("classifierConcurrency", 5);
        assert.deepEqual(resolveCompactionSettings(settings.snapshot())?.jev, { enabled: false });
        await settings.set("jevEnabled", true);
        assert.deepEqual(resolveCompactionSettings(settings.snapshot())?.jev, {
            enabled: true,
            model: null,
            concurrency: 5,
            minResultChars: 500,
        });
        for (const value of [1, 16]) {
            await settings.set("classifierConcurrency", value);
            assert.equal(settings.get("classifierConcurrency"), value);
        }
        for (const value of [0, 17, 1.5])
            await assert.rejects(settings.set("classifierConcurrency", value), /Invalid/);
    });
});

test("new retry, failure-signal, and soft-compaction settings resolve and load legacy JSON with defaults", async () => {
    await withCompactionSettings("lune-legacy-load-", async (settings, environment) => {
        const legacy = {
            enabled: true,
            summaryModel: SUMMARY_REFERENCE,
            summaryThinkingLevel: "low",
            jevEnabled: true,
            classifier: CLASSIFIER_REFERENCE,
            classifierConcurrency: 3,
            policy: {
                deleteThreshold: 0.55,
                deletableTools: ["read", "bash"],
            },
        };
        const globalPath = environment.settingsPath("global");
        await mkdir(dirname(globalPath), { recursive: true });
        await writeFile(globalPath, JSON.stringify(legacy), "utf8");
        await settings.reload();

        const loaded = settings.snapshot();
        assert.equal(loaded.preserveFailureSignals, true);
        assert.equal(loaded.summaryMaxRetries, 3);
        assert.equal(loaded.jevMinResultChars, 500);
        assert.equal(loaded.softCompactionMode, "off");
        assert.equal(loaded.softCompactionDropThreshold, 0.6);
        assert.equal(loaded.softCompactionMinChars, 1_500);
        assert.equal(loaded.softCompactionTriggerRatio, 0.85);
        assert.equal(loaded.softCompactionMaxPostRatio, 0.5);
        assert.equal(loaded.softCompactionMaxConsecutivePasses, 2);
        assert.deepEqual(loaded.policy, legacy.policy);

        await settings.set("preserveFailureSignals", false);
        await settings.set("summaryMaxRetries", 0);
        await settings.set("softCompactionMode", "jev");
        await settings.set("softCompactionDropThreshold", 0.75);
        await settings.set("softCompactionMinChars", 2_000);
        await settings.set("softCompactionTriggerRatio", 0.9);
        await settings.set("softCompactionMaxPostRatio", 0.45);
        await settings.set("softCompactionMaxConsecutivePasses", 4);

        const resolved = resolveCompactionSettings(settings.snapshot())!;
        assert.equal(resolved.preserveFailureSignals, false);
        assert.deepEqual(resolved.summaryRetry, {
            ...DEFAULT_SUMMARY_RETRY,
            enabled: false,
            maxRetries: 0,
        });
        assert.deepEqual(resolved.softCompaction, {
            mode: "jev",
            triggerRatio: 0.9,
            maxPostMaskRatio: 0.45,
            minChars: 2_000,
            dropThreshold: 0.75,
            keepRecentTokens: 20_000,
            minReclaimTokens: 10_000,
            maxConsecutivePasses: 4,
            classifier: CLASSIFIER_REFERENCE,
            concurrency: 3,
        });
    });
});
