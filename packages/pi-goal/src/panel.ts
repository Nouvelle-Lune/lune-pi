import { defineSettingsPanel } from "@lune_99/pi-lune-extensions-core/panel";

import { goalSettings } from "./settings.ts";

export const goalPanel = defineSettingsPanel(goalSettings, {
    id: "goal",
    label: "Goal",
    fields: [
        {
            path: "stalledRoundLimit",
            label: "Stalled rounds",
            description:
                "The goal stops after this many rounds in a row in which the agent made no progress and did not say why it stopped. Defaults to 3.",
        },
        {
            path: "automaticRunLimit",
            label: "Automatic runs",
            description:
                "Continuations and wakeups allowed since your last message, /goal resume or /goal edit. Defaults to 50.",
        },
        {
            path: "minDelayMinutes",
            label: "Shortest wakeup (minutes)",
            description: "The agent cannot set a wakeup sooner than this. Defaults to 1.",
        },
        {
            path: "maxDelayMinutes",
            label: "Longest wakeup (minutes)",
            description:
                "The agent cannot set a wakeup later than this. Defaults to 1440, one day.",
        },
    ],
});
