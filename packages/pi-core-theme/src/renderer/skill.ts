import type { SlashCommandInfo, Theme } from "@earendil-works/pi-coding-agent";
import { mixColors } from "@earendil-works/pi-tui";
import { moonlightColor } from "../ui/style.ts";
import { localPath } from "../utils/links.ts";
import { baseName } from "./narrative.ts";
import { singleLine } from "./tool/summary.ts";

/** Marks a skill wherever the transcript names one. */
export const SKILL_MARK = "✦";
const SKILL_FILE = "SKILL.md";
/** Pi lists each skill as the command that calls it. */
const COMMAND_PREFIX = "skill:";

export interface Skill {
    readonly name: string;
    readonly description?: string;
}

/**
 * Tells which reads load a skill. Pi reports no skill call: the model loads one by reading its
 * file, so the path is all there is to go by.
 */
export class SkillCatalog {
    private readonly commands: () => readonly SlashCommandInfo[];
    private loaded: Map<string, Skill> | undefined;

    constructor(commands: () => readonly SlashCommandInfo[]) {
        this.commands = commands;
    }

    /** Reads Pi's skills anew, which other extensions still add to once a session has started. */
    refresh(): void {
        this.loaded = undefined;
    }

    private get skills(): Map<string, Skill> {
        this.loaded ??= new Map(
            this.commands()
                .filter(({ source }) => source === "skill")
                .map(({ name, description, sourceInfo }) => [
                    sourceInfo.path,
                    {
                        name: name.slice(COMMAND_PREFIX.length),
                        description: singleLine(description),
                    },
                ]),
        );
        return this.loaded;
    }

    /**
     * The skill a call loads. A `SKILL.md` Pi has not loaded still counts and goes by its folder,
     * as in Pi's own cards: a reopened session can name a skill that is gone by now.
     */
    called(name: string, args: Record<string, unknown>, cwd: string): Skill | undefined {
        if (baseName(name) !== "read") return undefined;
        const path = singleLine(args.path ?? args.file_path);
        if (!path.endsWith(".md")) return undefined;
        const absolute = localPath(path, cwd);
        const known = this.skills.get(absolute);
        if (known) return known;
        const [folder, file] = absolute.split(/[\\/]/).slice(-2);
        return folder && file === SKILL_FILE ? { name: folder } : undefined;
    }
}

/** Words lit like a rising moon: from the accent to full moonlight, a step for each character. */
export function moonrise(theme: Theme, words: readonly string[]): string[] {
    const last = words.reduce((sum, word) => sum + [...word].length, 0) - 1;
    const light = moonlightColor(theme);
    let step = 0;
    return words.map((word) =>
        [...word]
            .map((char) => {
                const risen = last > 0 ? step++ / last : 1;
                const fg = mixColors(theme.colors.accent, light, risen, "srgb");
                return theme.style(char, { fg, bold: true });
            })
            .join(""),
    );
}
