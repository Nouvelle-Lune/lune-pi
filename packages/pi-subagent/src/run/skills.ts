import { readFileSync } from "node:fs";
import { dirname } from "node:path";

import { parseFrontmatter, type Skill } from "@earendil-works/pi-coding-agent";

import { SUBAGENT_GUIDE } from "./guide.ts";
import type { RunSkill } from "./types.ts";

/**
 * Read the skills that a definition preloads, by exact name, from those the run itself finds. A
 * missing one fails the start: the definition's body may rely on it.
 */
export function readSkills(names: readonly string[], available: readonly Skill[]): RunSkill[] {
    const missing = names.filter((name) => !available.some((skill) => skill.name === name));

    if (missing.length > 0) {
        throw new Error(
            `Skills not available in the run: ${missing.join(", ")}. ` +
                (available.length > 0
                    ? `Available: ${available.map((skill) => skill.name).join(", ")}.`
                    : "The run finds no skills."),
        );
    }

    return names.map((name) => {
        const file = available.find((skill) => skill.name === name)!.filePath;

        return { name, file, text: parseFrontmatter(readFileSync(file, "utf8")).body.trim() };
    });
}

/** What a run's system prompt gets after Pi's own: the definition body, its skills, the guide. */
export function runPrompt(body: string | undefined, skills: readonly RunSkill[]): string[] {
    return [body ?? "", skillsSection(skills), SUBAGENT_GUIDE];
}

/** Each skill in the block that Pi's own `/skill:<name>` command writes. */
function skillsSection(skills: readonly RunSkill[]): string {
    if (skills.length === 0) {
        return "";
    }

    return [
        "# Loaded skills",
        "These skills are already loaded in full. Follow them without reading their SKILL.md again.",
        ...skills.map(
            ({ name, file, text }) =>
                `<skill name="${name}" location="${file}">\n` +
                `References are relative to ${dirname(file)}.\n\n${text}\n</skill>`,
        ),
    ].join("\n\n");
}
