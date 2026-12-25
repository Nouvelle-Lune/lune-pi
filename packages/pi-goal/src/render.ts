import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { ThemedCard } from "@lune_99/pi-lune-extensions-core/theme";

import { NOTE_MESSAGE, type NoteDetails } from "./note.ts";
import { OBJECTIVE_MESSAGE, readObjectiveDetails } from "./objective.ts";
import { noteVoice, objectiveVoice } from "./voices.ts";

/** Lines the text up with the messages around it. */
const TRANSCRIPT_INDENT = 1;

export function registerMessageRenderers(pi: ExtensionAPI): void {
    pi.registerMessageRenderer<NoteDetails>(NOTE_MESSAGE, (message, { expanded }, theme) => {
        const { details, timestamp } = message;
        if (!details) return undefined;
        const { event } = details;
        const plain = renderNote(details, theme);
        if (!event) return plain;
        return new ThemedCard("renderVoice", () => noteVoice(event, timestamp), {
            plain,
            expanded,
            key: message,
            theme,
        });
    });

    pi.registerMessageRenderer(OBJECTIVE_MESSAGE, (message, { expanded }, theme) => {
        const details = readObjectiveDetails(message.details);
        if (!details) return undefined;
        const { objective, previous, revision } = details;
        const plain =
            previous === undefined
                ? renderNote({ title: "Goal", body: objective, tone: "accent" }, theme)
                : new Text(
                      [
                          theme.bold(theme.fg("accent", `Goal changed, revision ${revision}`)),
                          ...describeChange(previous, objective, theme),
                      ].join("\n"),
                      TRANSCRIPT_INDENT,
                      0,
                  );
        return new ThemedCard(
            "renderVoice",
            // A narrative transcript told a change by the agent where it told the call.
            () => (details.toldByCall ? undefined : objectiveVoice(details, message.timestamp)),
            { plain, expanded, key: message, theme },
        );
    });
}

/** Always in full: this is how the user sees what a change by the agent did to the goal. */
export function describeChange(from: string, to: string, theme: Theme): string[] {
    return [
        `${theme.fg("muted", "Before: ")}${theme.fg("dim", from)}`,
        `${theme.fg("muted", "Now: ")}${theme.fg("text", to)}`,
    ];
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
