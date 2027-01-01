import type { ToolInfo } from "@earendil-works/pi-coding-agent";

import { REPORT_TOOL_NAME } from "./run/report-tool.ts";
import { SUBAGENT_TOOL_NAMES } from "./tools/subagent-tools.ts";

/**
 * Tools that work only in the main session, by name, because a run loads none of the packages that
 * own them.
 */
const MAIN_SESSION_TOOL_NAMES: ReadonlySet<string> = new Set([
    // Runs do not start runs.
    ...SUBAGENT_TOOL_NAMES,
    // Pi Goal steers the session the user is in, and a run ends with its report.
    "goal",
    "wakeup",
    // Ask Question needs the panel of the TUI. A run asks with a needs_input report.
    "ask_user_questions",
    "withdraw_user_questions",
    // Only Shell Inspector's own bash starts background shells, and a run keeps Pi's bash.
    "background_shell",
    "kill_background_shell",
]);

/** Splits tool names into those a run may ask for and those that only the main session has. */
export function splitMainSessionTools(names: readonly string[]): {
    forRuns: string[];
    mainOnly: string[];
} {
    return {
        forRuns: names.filter((name) => !MAIN_SESSION_TOOL_NAMES.has(name)),
        mainOnly: names.filter((name) => MAIN_SESSION_TOOL_NAMES.has(name)),
    };
}

/** Why a selection of tools cannot start a run, or `undefined`. */
export function mainSessionToolsProblem(names: readonly string[]): string | undefined {
    const { mainOnly } = splitMainSessionTools(names);

    return mainOnly.length > 0
        ? `Not available in a run: ${mainOnly.join(", ")}. Only the main session can use ` +
              `${mainOnly.length === 1 ? "this tool" : "these tools"}; remove ` +
              `${mainOnly.length === 1 ? "it" : "them"} from tools. A run asks questions with a ` +
              "needs_input report and has Pi's own bash, without background mode."
        : undefined;
}

/** A tool that one of the parent's user or project extensions registers. */
export interface ExtensionTool {
    name: string;
    description: string;
    /** The file of the extension that registers it; a run that selects the tool loads it. */
    path: string;
}

/**
 * The parent's tools that a run can get by loading the extension that registers them.
 *
 * Names the run has on its own stay Pi's: a parent extension that replaces `bash` does not replace
 * the run's native one. Tools that work only in the main session are left out.
 */
export function listExtensionTools(
    tools: readonly ToolInfo[],
    options: { runTools: ReadonlySet<string>; projectTrusted: boolean },
): ExtensionTool[] {
    return tools.flatMap((tool) => {
        const { path, scope } = tool.sourceInfo;

        if (
            isSyntheticPath(path) ||
            tool.exposure === "hidden" ||
            options.runTools.has(tool.name) ||
            tool.name === REPORT_TOOL_NAME ||
            tool.name.startsWith("mcp__") ||
            MAIN_SESSION_TOOL_NAMES.has(tool.name) ||
            (scope === "project" && !options.projectTrusted)
        ) {
            return [];
        }

        return [{ name: tool.name, description: tool.description, path }];
    });
}

/** Pi gives tools and extensions without a file a `builtin:<name>` or `<kind:name>` path. */
export function isSyntheticPath(path: string): boolean {
    return path.startsWith("builtin:") || path.startsWith("<");
}
