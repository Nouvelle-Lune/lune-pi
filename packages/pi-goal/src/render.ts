import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Text, type Component, type TuiMouseEvent } from "@earendil-works/pi-tui";

import { voiceRenderer, type LuneVoice } from "./lune-theme.ts";
import { NOTE_MESSAGE, type NoteDetails } from "./note.ts";
import { OBJECTIVE_MESSAGE, readObjectiveDetails } from "./objective.ts";
import { noteVoice, objectiveVoice } from "./voices.ts";

/** Lines the text up with the messages around it. */
const TRANSCRIPT_INDENT = 1;

export function registerMessageRenderers(pi: ExtensionAPI): void {
    pi.registerMessageRenderer<NoteDetails>(NOTE_MESSAGE, (message, { expanded }, theme) => {
        const { details, timestamp } = message;
        if (!details) return undefined;
        const note = renderNote(details, theme);
        if (!details.event) return note;
        const voice = noteVoice(details.event, timestamp);
        return new VoiceMessage(voice, note, { expanded, key: message }, theme);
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
        const voice = details.toldByCall ? undefined : objectiveVoice(details, message.timestamp);
        return new VoiceMessage(voice, plain, { expanded, key: message }, theme);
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

/**
 * A message the Lune theme tells as a voice, and that keeps its plain look everywhere else. One
 * without a voice stays silent there, because a call already told it.
 */
class VoiceMessage implements Component {
    private readonly voice: LuneVoice | undefined;
    private readonly plain: Component;
    private readonly options: { expanded: boolean; key: object };
    private readonly theme: Theme;
    private drawn: { by: ReturnType<typeof voiceRenderer>; as: Component | undefined } | undefined;

    constructor(
        voice: LuneVoice | undefined,
        plain: Component,
        options: { expanded: boolean; key: object },
        theme: Theme,
    ) {
        this.voice = voice;
        this.plain = plain;
        this.options = options;
        this.theme = theme;
    }

    /** The theme can change its display or be switched off at any time. */
    private surface(): Component | undefined {
        const by = voiceRenderer();
        if (!by) return this.plain;
        if (this.drawn?.by !== by) {
            const as = this.voice && (by(this.voice, this.options, this.theme) ?? this.plain);
            this.drawn = { by, as };
        }
        return this.drawn.as;
    }

    invalidate(): void {
        this.drawn?.as?.invalidate();
        this.plain.invalidate();
    }

    render(width: number) {
        return this.surface()?.render(width) ?? [];
    }

    handleMouse(event: TuiMouseEvent) {
        return this.surface()?.handleMouse?.(event);
    }
}
