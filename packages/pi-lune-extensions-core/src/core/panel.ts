import { defineSettingsPanel } from "../panel/definition.ts";
import { coreSettings, MENTION_CACHE_MAX_MB, MENTION_CACHE_MIN_MB } from "./settings.ts";

export const corePanel = defineSettingsPanel(coreSettings, {
    id: "core",
    label: "Core",
    fields: (field) => [
        field("showCompactedMessages", {
            label: "Show compacted messages",
            description:
                "Keep the messages that a compaction replaced in the chat, above its summary. " +
                "The model still gets only the summary. When off, Pi hides them, and /tree " +
                "shows the full history.",
        }),
        field("sendNowKeys", {
            label: "Send now keys",
            description:
                "Keys that send your message without waiting for tools, separated by spaces, such " +
                "as super+enter alt+m. A reply is completed first; press again to stop it. Super " +
                "is Cmd and alt is Option on a Mac. Leave it empty to turn this off. A change " +
                "applies after /reload.",
            formatValue: (value) => value.trim() || "off",
        }),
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
