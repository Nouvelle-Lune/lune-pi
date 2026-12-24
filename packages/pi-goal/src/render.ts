import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";

import { NOTE_MESSAGE, type NoteDetails } from "./note.ts";
import { OBJECTIVE_MESSAGE, readObjectiveDetails } from "./objective.ts";

/** Lines the text up with the messages around it. */
const TRANSCRIPT_INDENT = 1;

export function registerMessageRenderers(pi: ExtensionAPI): void {
    pi.registerMessageRenderer<NoteDetails>(NOTE_MESSAGE, (message, _options, theme) =>
        message.details ? renderNote(message.details, theme) : undefined,
    );

    pi.registerMessageRenderer(OBJECTIVE_MESSAGE, (message, _options, theme) => {
        const details = readObjectiveDetails(message.details);
        if (!details) return undefined;
        if (details.previous === undefined)
            return renderNote({ title: "Goal", body: details.objective, tone: "accent" }, theme);
        // Always in full: this is how the user sees what a change by the agent did to the goal.
        return new Text(
            [
                theme.bold(theme.fg("accent", `Goal changed, revision ${details.revision}`)),
                `${theme.fg("muted", "Before: ")}${theme.fg("dim", details.previous)}`,
                `${theme.fg("muted", "Now: ")}${theme.fg("text", details.objective)}`,
            ].join("\n"),
            TRANSCRIPT_INDENT,
            0,
        );
    });
}

function renderNote({ title, body, tone }: NoteDetails, theme: Theme): Text {
    const heading = theme.fg(tone, title);
    return new Text(
        (tone === "muted" ? heading : theme.bold(heading)) +
            (body ? theme.fg("muted", ` · ${body}`) : ""),
        TRANSCRIPT_INDENT,
        0,
    );
}
