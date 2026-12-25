/**
 * What the user typed since the goal was last set or changed.
 *
 * Pi stores a message that an extension sent like one the user typed, so the session cannot prove
 * who wrote it. Only the `input` event can, which is why this is kept in memory and starts empty
 * after a reload.
 */
export class TypedMessages {
    private texts: string[] = [];

    record(text: string): void {
        this.texts.push(normalizeSpacing(text));
    }

    clear(): void {
        this.texts = [];
    }

    contains(quote: string): boolean {
        const wanted = normalizeSpacing(quote);
        return wanted.length > 0 && this.texts.some((text) => text.includes(wanted));
    }
}

function normalizeSpacing(text: string): string {
    return text.replace(/\s+/gu, " ").trim();
}
