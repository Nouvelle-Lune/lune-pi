const SGR_PATTERN = /\x1b\[([0-9;]*)m/g;
/** What `0` resets, except the background. */
const STYLE_RESETS = [39, 22, 23, 24, 25, 27, 28, 29, 59];

/** Splits `1;38;2;9;9;9` into its codes, each with the numbers that belong to it. */
function sgrCodes(params: string): number[][] {
    const numbers = params.split(";").map(Number);
    const codes: number[][] = [];
    for (let index = 0; index < numbers.length; ) {
        const isColor = numbers[index] === 38 || numbers[index] === 48;
        const length = !isColor ? 1 : numbers[index + 1] === 5 ? 3 : 5;
        codes.push(numbers.slice(index, index + length));
        index += length;
    }
    return codes;
}

function rewriteSgr(text: string, rewrite: (code: number[]) => number[]): string {
    return text.replace(SGR_PATTERN, (_sequence, params: string) => {
        const kept = sgrCodes(params).flatMap(rewrite);
        return kept.length > 0 ? `\x1b[${kept.join(";")}m` : "";
    });
}

function setsBackground(code: number): boolean {
    return (code >= 40 && code <= 49) || (code >= 100 && code <= 107);
}

/** Keeps the foreground styles only, so the background behind the text shows through. */
export function dropBackgrounds(text: string): string {
    return rewriteSgr(text, (code) =>
        code[0] === 0 ? STYLE_RESETS : setsBackground(code[0]!) ? [] : code,
    );
}

/** Keeps the background that is set behind the text to the end of the row. */
export function dropBackgroundResets(text: string): string {
    return rewriteSgr(text, (code) => (code[0] === 0 ? STYLE_RESETS : code[0] === 49 ? [] : code));
}

/** A row of `text` on `background`, also behind the parts that follow a reset in the text. */
export function onBackground(text: string, background: string): string {
    const continued = text.replace(SGR_PATTERN, (sequence, params: string) =>
        sgrCodes(params).some(([code]) => code === 0 || code === 49)
            ? `${sequence}${background}`
            : sequence,
    );
    return dropBackgroundResets(`${background}${continued}${background}`);
}
