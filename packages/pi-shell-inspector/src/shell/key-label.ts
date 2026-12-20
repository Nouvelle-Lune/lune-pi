/**
 * How a Pi key id reads on this platform.
 *
 * Mirrors pi's own `formatKeyText`, which is not exported on its own, and extends it to the command
 * modifier: pi spells `alt` as `option` on macOS, and `super` is the key macOS calls `cmd`.
 */
const DARWIN_MODIFIER_NAMES: Readonly<Record<string, string>> = {
    alt: "option",
    super: "cmd",
};

export function formatKeyLabel(key: string, platform: NodeJS.Platform = process.platform): string {
    return key
        .split("/")
        .map((combo) =>
            combo
                .split("+")
                .map((part) =>
                    platform === "darwin"
                        ? (DARWIN_MODIFIER_NAMES[part.toLowerCase()] ?? part)
                        : part,
                )
                .join("+"),
        )
        .join("/");
}
