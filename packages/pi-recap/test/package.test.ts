import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const execute = promisify(execFile);
const repository = path.resolve(import.meta.dirname, "..");

test("the packed package holds every file that its exports and Pi entry name", async () => {
    const manifest = JSON.parse(await readFile(path.join(repository, "package.json"), "utf8")) as {
        exports: Record<string, Record<string, string>>;
        pi: { extensions: string[] };
    };
    const { stdout } = await execute("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
        cwd: repository,
    });
    const [report] = JSON.parse(stdout) as [{ files: { path: string }[] }];
    const packed = new Set(report.files.map((entry) => entry.path));
    const named = [
        ...Object.values(manifest.exports).flatMap((target) => Object.values(target)),
        ...manifest.pi.extensions,
    ];

    assert.ok(named.length > 0);
    assert.deepEqual(
        named.filter((target) => !packed.has(path.posix.normalize(target))),
        [],
    );
});
