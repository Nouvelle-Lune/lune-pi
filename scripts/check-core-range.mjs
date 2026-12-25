// Compiles each package against the lowest Core version that it accepts. The workspace links every
// package to the Core beside it, so nothing else notices an export that the published one lacks.
import { execFile } from "node:child_process";
import {
    cpSync,
    existsSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";

const CORE = "@lune_99/pi-lune-extensions-core";
const root = join(import.meta.dirname, "..");
const run = promisify(execFile);
const readManifest = (folder) => JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));

function lowestAccepted(name, range) {
    const [, version] = /^\^(\d+\.\d+\.\d+)$/.exec(range) ?? [];
    if (!version) throw new Error(`${name}: this check does not know the Core range ${range}`);
    return version;
}

/** Puts the package beside a published Core, which its imports then find before the local one. */
async function compile(folder, version, work) {
    const copy = join(work, version, basename(folder));
    mkdirSync(copy);
    for (const part of ["package.json", "tsconfig.json", "extension.ts", "src"])
        if (existsSync(join(folder, part)))
            cpSync(join(folder, part), join(copy, part), { recursive: true });
    try {
        await run(process.execPath, [join(root, "node_modules/typescript/bin/tsc")], { cwd: copy });
        return undefined;
    } catch (error) {
        return error.stdout || String(error);
    }
}

async function unpackCore(version, work) {
    const folder = join(work, version, "node_modules", CORE);
    mkdirSync(folder, { recursive: true });
    const { stdout } = await run("npm", ["pack", `${CORE}@${version}`, "--pack-destination", work]);
    const archive = join(work, stdout.trim().split("\n").at(-1));
    await run("tar", ["-xzf", archive, "-C", folder, "--strip-components=1"]);
}

const packages = readManifest(root)
    .workspaces.map((path) => ({
        folder: join(root, path),
        manifest: readManifest(join(root, path)),
    }))
    .filter(({ manifest }) => manifest.dependencies?.[CORE]);
const byVersion = Map.groupBy(packages, ({ manifest }) =>
    lowestAccepted(manifest.name, manifest.dependencies[CORE]),
);
const { stdout } = await run("npm", ["view", CORE, "versions", "--json"]);
const published = JSON.parse(stdout);
const work = mkdtempSync(join(tmpdir(), "lune-core-range-"));
try {
    symlinkSync(join(root, "node_modules"), join(work, "node_modules"));
    for (const [version, users] of byVersion) {
        if (!published.includes(version)) {
            console.log(
                `Core ${version} is not on npm yet: nothing to check for ${users.length} packages`,
            );
            continue;
        }
        await unpackCore(version, work);
        const results = await Promise.all(
            users.map(({ folder }) => compile(folder, version, work)),
        );
        for (const [index, errors] of results.entries()) {
            const { name } = users[index].manifest;
            console.log(`${name} with Core ${version}: ${errors ? "fails" : "compiles"}`);
            if (!errors) continue;
            console.log(errors);
            process.exitCode = 1;
        }
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
