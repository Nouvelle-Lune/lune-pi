import { defineSettings, type SettingsView } from "@lune_99/pi-lune-extensions-core/settings";
import { Type } from "typebox";

export const DEFAULT_MIN_DELAY_MINUTES = 1;
export const DEFAULT_MAX_DELAY_MINUTES = 24 * 60;

export const goalSettingsSchema = Type.Object({
    stalledRoundLimit: Type.Integer({ minimum: 1, maximum: 100, default: 3 }),
    automaticRunLimit: Type.Integer({ minimum: 1, maximum: 10_000, default: 50 }),
    minDelayMinutes: Type.Integer({
        minimum: 1,
        maximum: DEFAULT_MAX_DELAY_MINUTES,
        default: DEFAULT_MIN_DELAY_MINUTES,
    }),
    maxDelayMinutes: Type.Integer({
        minimum: 1,
        maximum: 7 * DEFAULT_MAX_DELAY_MINUTES,
        default: DEFAULT_MAX_DELAY_MINUTES,
    }),
});

export type GoalSettingsView = SettingsView<typeof goalSettingsSchema>;

export const goalSettings = defineSettings({ id: "pi-goal", schema: goalSettingsSchema });
