import { Type } from "typebox";
import { KEY_LIST_PATTERN } from "../input/keys.ts";
import { INDEX_BUDGET_MB } from "../mention/budget.ts";
import { defineSettings } from "../settings/definition.ts";

/** Bounds of the searchable message text a user can choose to keep, in megabytes. */
export const MENTION_CACHE_MIN_MB = 1;
export const MENTION_CACHE_MAX_MB = 4096;

export const coreSettings = defineSettings({
    id: "pi-lune-extensions-core",
    schema: Type.Object({
        showCompactedMessages: Type.Boolean({ default: false }),
        // Many terminals keep Command+Enter for themselves, so a second key works out of the box.
        sendNowKeys: Type.String({ pattern: KEY_LIST_PATTERN, default: "super+enter alt+m" }),
        mention: Type.Object(
            {
                cacheSizeMB: Type.Integer({
                    minimum: MENTION_CACHE_MIN_MB,
                    maximum: MENTION_CACHE_MAX_MB,
                    default: INDEX_BUDGET_MB,
                }),
            },
            {
                additionalProperties: false,
                default: { cacheSizeMB: INDEX_BUDGET_MB },
            },
        ),
    }),
    migrations: [
        // Filled in a text limit, which the next version drops with the rest.
        (overrides) => overrides,
        // The size used to bound a file that every load read in full, and now bounds the text in
        // a database, so a size chosen for the old meaning is far too small.
        (overrides) => {
            const { mention: _, ...rest } = overrides;
            return rest;
        },
    ],
    // Every Pi process shares one database. Projects with different sizes would make each
    // process drop the text that the other stored, and read it again.
    // Pi takes shortcuts while Core loads, before it knows whether to trust the project.
    globalOnly: ["mention", "sendNowKeys"],
});
