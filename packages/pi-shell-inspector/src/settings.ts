import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { defineSettings } from "@lune_99/pi-lune-extensions-core/settings";

// Node treats a delay above this limit as 1 ms.
const maxTimeoutMs = 2_147_483_647;

export const shellInspectorSchema = Type.Object({
    /**
     * Pi key id that moves running foreground `bash` calls into background shells.
     *
     * Command keys only reach Pi through the Kitty keyboard protocol, so a terminal without it needs
     * another key here.
     */
    moveToBackgroundKey: Type.String({ minLength: 1, default: "super+b" }),
    /** How long a foreground call runs before the dock and `/shell` offer to move it. */
    moveHintDelaySeconds: Type.Integer({
        minimum: 0,
        maximum: Math.floor(maxTimeoutMs / 1000),
        default: 3,
    }),
});
export type ShellInspectorSettings = Static<typeof shellInspectorSchema>;

export const shellInspectorSettings = defineSettings({
    id: "pi-shell-inspector",
    schema: shellInspectorSchema,
});

/** The schema defaults, for a host that installs the extension without reading the settings file. */
export function defaultShellInspectorSettings(): ShellInspectorSettings {
    return Value.Create(shellInspectorSchema);
}
