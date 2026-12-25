import test from "node:test";
import assert from "node:assert/strict";
import {
    validateOptions,
    DEFAULT_COMPACTION_POLICY,
    DEFAULT_CLASSIFIER_CONCURRENCY,
    DEFAULT_MIN_RESULT_CHARS,
    DEFAULT_SOFT_COMPACTION_OPTIONS,
    DEFAULT_SUMMARY_MAX_RETRIES,
    DEFAULT_SUMMARY_RETRY,
    MAX_CLASSIFIER_CONCURRENCY,
    MAX_SUMMARY_RETRIES,
} from "../../src/options.ts";
import type { CompactionOptions, SoftCompactionOptions } from "../../src/options.ts";
import { policy } from "../harness/fixtures.ts";

function options(overrides: Partial<CompactionOptions> = {}): CompactionOptions {
    return {
        summaryModel: { provider: "summary", id: "model" },
        summaryThinkingLevel: "off",
        jev: { enabled: false },
        policy: policy(),
        ...overrides,
    };
}

test("options require a summary identity and a valid deletion threshold", () => {
    assert.doesNotThrow(() => validateOptions(options()));
    for (const summaryModel of [
        { provider: "", id: "model" },
        { provider: "p", id: " " },
    ])
        assert.throws(() => validateOptions(options({ summaryModel })), /summary model/);
    for (const deleteThreshold of [-1, 1.001, Number.NaN, Infinity])
        assert.throws(
            () => validateOptions(options({ policy: policy({ deleteThreshold }) })),
            /deleteThreshold/,
        );
    for (const deleteThreshold of [0, 0.5, 0.7, 1])
        assert.doesNotThrow(() =>
            validateOptions(options({ policy: policy({ deleteThreshold }) })),
        );
});

test("tool policy accepts explicit user selections and rejects invalid identifiers", () => {
    assert.doesNotThrow(() =>
        validateOptions(
            options({
                policy: policy({ deletableTools: ["bash", "write", "edit", "mcp__docs_search"] }),
            }),
        ),
    );
    for (const deletableTools of [["read", "read"], [" "]])
        assert.throws(
            () => validateOptions(options({ policy: policy({ deletableTools }) })),
            /unique, non-empty/,
        );
});

test("classifier settings accept automatic mode or an explicit provider-qualified model", () => {
    assert.doesNotThrow(() =>
        validateOptions(options({ jev: { enabled: true, model: null, concurrency: 2 } })),
    );
    assert.doesNotThrow(() =>
        validateOptions(
            options({
                jev: {
                    enabled: true,
                    model: { provider: "typesafe", id: "jev-latest" },
                    concurrency: 2,
                },
            }),
        ),
    );
    assert.throws(
        () =>
            validateOptions(
                options({
                    jev: { enabled: true, model: { provider: "", id: "jev" }, concurrency: 2 },
                }),
            ),
        /Classifier reference/,
    );
});

test("default policy exposes only user intent and remains frozen", () => {
    assert.deepEqual(DEFAULT_COMPACTION_POLICY, {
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
    assert.ok(Object.isFrozen(DEFAULT_COMPACTION_POLICY));
    assert.ok(Object.isFrozen(DEFAULT_COMPACTION_POLICY.deletableTools));
});

test("classifier concurrency accepts integers from 1 to 16 when Jev is enabled", () => {
    for (const concurrency of [1, 2, 16])
        assert.doesNotThrow(() =>
            validateOptions(options({ jev: { enabled: true, model: null, concurrency } })),
        );
    for (const concurrency of [0, -1, 17, 1.5, Number.NaN, Infinity])
        assert.throws(
            () => validateOptions(options({ jev: { enabled: true, model: null, concurrency } })),
            /Classifier concurrency must be an integer from 1 to 16/,
        );
});

test("classifier concurrency is not checked when Jev is disabled", () => {
    assert.doesNotThrow(() => validateOptions(options({ jev: { enabled: false } })));
});

test("the default classifier concurrency is valid and within the cap", () => {
    assert.equal(DEFAULT_CLASSIFIER_CONCURRENCY, 2);
    assert.equal(MAX_CLASSIFIER_CONCURRENCY, 16);
    assert.doesNotThrow(() =>
        validateOptions(
            options({
                jev: { enabled: true, model: null, concurrency: DEFAULT_CLASSIFIER_CONCURRENCY },
            }),
        ),
    );
});

test("jev minResultChars accepts non-negative integers and rejects invalid values", () => {
    assert.equal(DEFAULT_MIN_RESULT_CHARS, 500);
    for (const minResultChars of [0, 1, DEFAULT_MIN_RESULT_CHARS, 10_000]) {
        assert.doesNotThrow(() =>
            validateOptions(
                options({
                    jev: { enabled: true, model: null, concurrency: 2, minResultChars },
                }),
            ),
        );
    }
    for (const minResultChars of [-1, 1.5, Number.NaN, Infinity]) {
        assert.throws(
            () =>
                validateOptions(
                    options({
                        jev: { enabled: true, model: null, concurrency: 2, minResultChars },
                    }),
                ),
            /minResultChars must be a non-negative integer/,
        );
    }
});

test("summaryRetry validates maxRetries, baseDelayMs, and optional maxAgentDelayMs", () => {
    assert.equal(DEFAULT_SUMMARY_MAX_RETRIES, 3);
    assert.equal(MAX_SUMMARY_RETRIES, 6);
    assert.deepEqual(DEFAULT_SUMMARY_RETRY, {
        enabled: true,
        maxRetries: 3,
        baseDelayMs: 2_000,
        maxAgentDelayMs: 60_000,
    });
    assert.ok(Object.isFrozen(DEFAULT_SUMMARY_RETRY));
    assert.doesNotThrow(() => validateOptions(options({ summaryRetry: DEFAULT_SUMMARY_RETRY })));

    for (const maxRetries of [0, 3, MAX_SUMMARY_RETRIES]) {
        assert.doesNotThrow(() =>
            validateOptions(
                options({
                    summaryRetry: { enabled: maxRetries > 0, maxRetries, baseDelayMs: 0 },
                }),
            ),
        );
    }
    for (const maxRetries of [-1, MAX_SUMMARY_RETRIES + 1, 1.5, Number.NaN, Infinity]) {
        assert.throws(
            () =>
                validateOptions(
                    options({
                        summaryRetry: { enabled: true, maxRetries, baseDelayMs: 10 },
                    }),
                ),
            /Summary maxRetries must be an integer from 0 to 6/,
        );
    }
    for (const baseDelayMs of [-1, Number.NaN, Infinity]) {
        assert.throws(
            () =>
                validateOptions(
                    options({
                        summaryRetry: { enabled: true, maxRetries: 1, baseDelayMs },
                    }),
                ),
            /baseDelayMs must be a non-negative finite number/,
        );
    }
    for (const maxAgentDelayMs of [-1, Number.NaN, Infinity]) {
        assert.throws(
            () =>
                validateOptions(
                    options({
                        summaryRetry: {
                            enabled: true,
                            maxRetries: 1,
                            baseDelayMs: 10,
                            maxAgentDelayMs,
                        },
                    }),
                ),
            /maxAgentDelayMs must be a non-negative finite number/,
        );
    }
});

function soft(overrides: Partial<SoftCompactionOptions> = {}): SoftCompactionOptions {
    return { ...DEFAULT_SOFT_COMPACTION_OPTIONS, ...overrides };
}

test("softCompaction defaults are frozen and valid, and invalid bounds are rejected", () => {
    assert.ok(Object.isFrozen(DEFAULT_SOFT_COMPACTION_OPTIONS));
    assert.doesNotThrow(() =>
        validateOptions(options({ softCompaction: DEFAULT_SOFT_COMPACTION_OPTIONS })),
    );
    for (const mode of ["off", "heuristic", "jev"] as const) {
        assert.doesNotThrow(() => validateOptions(options({ softCompaction: soft({ mode }) })));
    }
    assert.throws(
        () => validateOptions(options({ softCompaction: soft({ mode: "auto" as never }) })),
        /Soft compaction mode must be off, heuristic, or jev/,
    );

    for (const triggerRatio of [0.01, 0.85, 1]) {
        assert.doesNotThrow(() =>
            validateOptions(options({ softCompaction: soft({ triggerRatio }) })),
        );
    }
    for (const triggerRatio of [0, -0.1, 1.01, Number.NaN, Infinity]) {
        assert.throws(
            () => validateOptions(options({ softCompaction: soft({ triggerRatio }) })),
            /triggerRatio/,
        );
    }

    for (const maxPostMaskRatio of [0.01, 0.5, 0.99]) {
        assert.doesNotThrow(() =>
            validateOptions(options({ softCompaction: soft({ maxPostMaskRatio }) })),
        );
    }
    for (const maxPostMaskRatio of [0, 1, -0.1, 1.01, Number.NaN, Infinity]) {
        assert.throws(
            () => validateOptions(options({ softCompaction: soft({ maxPostMaskRatio }) })),
            /maxPostMaskRatio/,
        );
    }

    for (const badInt of [-1, 1.5, Number.NaN, Infinity]) {
        assert.throws(
            () => validateOptions(options({ softCompaction: soft({ minChars: badInt }) })),
            /minChars/,
        );
        assert.throws(
            () => validateOptions(options({ softCompaction: soft({ keepRecentTokens: badInt }) })),
            /keepRecentTokens/,
        );
        assert.throws(
            () => validateOptions(options({ softCompaction: soft({ minReclaimTokens: badInt }) })),
            /minReclaimTokens/,
        );
    }

    for (const dropThreshold of [0, 0.6, 1]) {
        assert.doesNotThrow(() =>
            validateOptions(options({ softCompaction: soft({ dropThreshold }) })),
        );
    }
    for (const dropThreshold of [-0.01, 1.01, Number.NaN, Infinity]) {
        assert.throws(
            () => validateOptions(options({ softCompaction: soft({ dropThreshold }) })),
            /dropThreshold/,
        );
    }

    for (const maxConsecutivePasses of [0, -1, 1.5, Number.NaN]) {
        assert.throws(
            () => validateOptions(options({ softCompaction: soft({ maxConsecutivePasses }) })),
            /maxConsecutivePasses/,
        );
    }
});

test("softCompaction validates classifier and concurrency only in jev mode", () => {
    for (const mode of ["off", "heuristic"] as const) {
        assert.doesNotThrow(() =>
            validateOptions(
                options({
                    softCompaction: soft({
                        mode,
                        classifier: { provider: "", id: "" },
                        concurrency: 0,
                    }),
                }),
            ),
        );
    }

    assert.doesNotThrow(() =>
        validateOptions(
            options({
                softCompaction: soft({
                    mode: "jev",
                    classifier: { provider: "p", id: "clf" },
                    concurrency: 16,
                }),
            }),
        ),
    );
    assert.throws(
        () =>
            validateOptions(
                options({
                    softCompaction: soft({
                        mode: "jev",
                        classifier: { provider: " ", id: "clf" },
                    }),
                }),
            ),
        /Classifier reference/,
    );
    for (const concurrency of [0, 17, 1.5, Number.NaN]) {
        assert.throws(
            () =>
                validateOptions(
                    options({
                        softCompaction: soft({ mode: "jev", concurrency }),
                    }),
                ),
            /Classifier concurrency must be an integer from 1 to 16/,
        );
    }
});
