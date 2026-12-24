import { defineSettingsPanel } from "../panel/definition.ts";
import { coreSettings, MENTION_CACHE_MAX_MB, MENTION_CACHE_MIN_MB } from "./settings.ts";

export const corePanel = defineSettingsPanel(coreSettings, {
    id: "core",
    label: "Core",
    fields: (field) => [
        field(["mention", "cacheSizeMB"], {
            label: "Session cache size",
            description:
                `Message text that @@ can search, ${MENTION_CACHE_MIN_MB} to ` +
                `${MENTION_CACHE_MAX_MB} MB, newest sessions first. Older sessions stay listed ` +
                `and are found by title and project. The database takes about 1.5 times as much ` +
                `disk space.`,
            inMenu: "mention",
            formatValue: (value) => `${value} MB`,
        }),
    ],
    menus: [
        {
            id: "mention",
            label: "Mention",
            description: "Settings for @ and @@ session mentions.",
            summary: ({ values }) => `cache ${values.mention.cacheSizeMB} MB`,
        },
    ],
});
