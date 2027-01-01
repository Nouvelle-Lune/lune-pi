export function writeReceipt(path: string, content: string): string {
    let lines = content.length > 0 && !content.endsWith("\n") ? 1 : 0;
    for (let i = content.indexOf("\n"); i !== -1; i = content.indexOf("\n", i + 1)) lines++;
    const bytes = Buffer.byteLength(content);
    return `Wrote ${path} (${lines} ${lines === 1 ? "line" : "lines"}, ${bytes} ${bytes === 1 ? "byte" : "bytes"} UTF-8).`;
}

const MAX_RANGES = 10;

// Pi's unified patch has separate old and new coordinates. The display diff and the
// first changed line alone can't locate later blocks after insertions or deletions.
export function editSummary(patch: string): string | undefined {
    let line: number | undefined;
    let added = 0;
    let removed = 0;
    const ranges: { start: number; end: number }[] = [];
    let omitted = false;
    for (const [row] of patch.matchAll(/[^\n]+/g)) {
        if (row.startsWith("@@ ")) {
            const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
            if (!header) return;
            line = Number(header[1]);
        } else if (line !== undefined) {
            if (row[0] === "-") removed++;
            if (row[0] === " ") line++;
            if (row[0] !== "+") continue;
            const last = ranges.at(-1);
            if (last && last.end + 1 === line) last.end = line;
            else if (ranges.length < MAX_RANGES) ranges.push({ start: line, end: line });
            else omitted = true;
            added++;
            line++;
        }
    }
    if (added === 0 && removed === 0) return;
    const counts = `+${added} -${removed}.`;
    if (!added) return counts;
    const positions = ranges.map(({ start, end }) => (start === end ? start : `${start}-${end}`));
    return `${counts} New/changed lines: ${positions.join(", ")}${omitted ? ", ..." : "."}`;
}
