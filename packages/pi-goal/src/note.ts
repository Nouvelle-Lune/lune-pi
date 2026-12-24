/** Short messages from this package to the agent, shown to the user as one line. */
export const NOTE_MESSAGE = "pi-goal:note";

export interface NoteDetails {
    title: string;
    body?: string;
    tone: "accent" | "warning" | "muted";
}
