import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const repository = path.resolve(import.meta.dirname, "..");

test("root, Panel, delivery and theme entries import and execute with only the required TypeBox peer installed", async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "lune-optional-peers-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const modules = path.join(root, "node_modules");
    const core = path.join(modules, "@lune_99", "pi-lune-extensions-core");
    await mkdir(core, { recursive: true });
    await cp(path.join(repository, "dist"), path.join(core, "dist"), { recursive: true });
    await writeFile(
        path.join(core, "package.json"),
        await readFile(path.join(repository, "package.json")),
    );
    await symlink(
        path.join(repository, "../../node_modules/typebox"),
        path.join(modules, "typebox"),
    );
    const entry = path.join(root, "consumer.mjs");
    await writeFile(
        entry,
        `
import assert from "node:assert/strict";
import { Type } from "typebox";
import * as core from "@lune_99/pi-lune-extensions-core";
import * as delivery from "@lune_99/pi-lune-extensions-core/delivery";
import * as panel from "@lune_99/pi-lune-extensions-core/panel";
import * as testing from "@lune_99/pi-lune-extensions-core/testing";
import * as theme from "@lune_99/pi-lune-extensions-core/theme";
import * as themeHost from "@lune_99/pi-lune-extensions-core/theme/host";
assert.deepEqual(Object.keys(core).sort(), ["ResourceScope", "bindSettings", "createDockContribution", "defineSettings", "defineSettingsPanel", "readGlobalSettings", "registerSettingsPanel", "scopedExtension"]);
assert.deepEqual(Object.keys(testing), ["createSettingsSandbox"]);
const sandbox = await testing.createSettingsSandbox();
const sandboxDefinition = core.defineSettings({ id: "boundary", schema: Type.Object({ count: Type.Integer({ default: 3 }) }) });
await sandbox.writeStored(sandboxDefinition, "global", { count: 5 });
assert.deepEqual(await sandbox.readStored(sandboxDefinition, "global"), { count: 5 });
assert.equal(await sandbox.readStored(sandboxDefinition, "project"), undefined);
await sandbox.dispose();
const definition = core.defineSettings({ id: "minimal", schema: Type.Object({ count: Type.Integer({ default: 3 }) }) });
const declaration = core.defineSettingsPanel(definition, { label: "Minimal" });
assert.equal(declaration.fields[0].path, "count");
assert.equal("openSettingsPanel" in panel, false);
const source = panel.modelChoices({ scopes: ["all"], specialChoices: [{ value: null, label: "Automatic" }] });
const choices = await source.load({ scope: "global", values: {}, signal: new AbortController().signal, context: { scopedModels: [], modelRegistry: { getAvailable: () => [] } } });
assert.deepEqual(choices, [{ value: null, label: "Automatic" }]);
assert.deepEqual(Object.keys(delivery).sort(), ["MessageDelivery", "StartGate"]);
assert.deepEqual(Object.keys(theme).sort(), ["ComposerBanner", "ThemedCard", "composerFrame", "luneThemeRenderer", "luneThemeTokens", "publishCompactionProgress", "publishComposerDock", "registerComposerLabel", "registerToolPresenters"]);
assert.deepEqual(Object.keys(themeHost).sort(), ["compactionProgress", "composerDock", "composerLabels", "lookupToolPresenter", "publishComposerFrame", "publishThemeRenderer"]);
const resources = new core.ResourceScope();
let released = false;
resources.defer(() => { released = true; });
await resources.dispose();
assert.equal(released, true);
const listeners = new Map();
const pi = { on(name, handler) { const group = listeners.get(name) ?? new Set(); group.add(handler); listeners.set(name, group); return () => group.delete(handler); } };
const binding = core.bindSettings(pi, definition);
const registration = core.registerSettingsPanel(declaration, binding);
await registration.dispose();
await binding.dispose();
const messages = new delivery.MessageDelivery(pi, { isIdle: () => true }, { take: () => [] });
messages.dispose();
assert.equal([...listeners.values()].reduce((count, group) => count + group.size, 0), 0);
await assert.rejects(import("@lune_99/pi-lune-extensions-core/panel/tui"), { code: "ERR_MODULE_NOT_FOUND" });
process.stdout.write("Optional runtime peer boundary passed\\n");
`,
    );
    const { stdout } = await execute(process.execPath, [entry], { cwd: root });
    assert.equal(stdout, "Optional runtime peer boundary passed\n");
});

interface Manifest {
    name: string;
    exports: Record<string, Record<"types" | "module-sync" | "default", string>>;
    pi: { extensions: string[] };
}

async function readManifest(): Promise<Manifest> {
    return JSON.parse(await readFile(path.join(repository, "package.json"), "utf8")) as Manifest;
}

test("every package export names a declaration, a compiled module and a source, and the testing entry is declared", async () => {
    const manifest = await readManifest();
    assert.ok("./testing" in manifest.exports);
    for (const [name, target] of Object.entries(manifest.exports)) {
        assert.deepEqual(Object.keys(target), ["types", "module-sync", "default"], name);
        assert.match(target.types, /^\.\/dist\/.+\.d\.ts$/, name);
        assert.match(target["module-sync"], /^\.\/dist\/.+\.js$/, name);
        assert.match(target.default, /^\.\/src\/.+(?<!\.d)\.ts$/, name);
        for (const file of Object.values(target))
            assert.ok(
                (await readFile(path.join(repository, file), "utf8")).length > 0,
                `${name} must resolve to ${file}`,
            );
    }
});

test("Node resolves every package entry to the compiled module and Pi's loader to the source", async () => {
    // Pi's loader hands compiled modules to Node, which then loads a second copy of Pi and TypeBox
    // beside the running one.
    const manifest = await readManifest();
    const fromPi = createRequire(import.meta.resolve("@earendil-works/pi-coding-agent"));
    const { createJiti } = fromPi("jiti") as {
        createJiti(
            from: string,
            options: { moduleCache: boolean },
        ): { esmResolve(name: string): string };
    };
    const piLoader = createJiti(import.meta.url, { moduleCache: false });
    const file = (target: string) => pathToFileURL(path.join(repository, target)).href;

    for (const [entry, target] of Object.entries(manifest.exports)) {
        const name = manifest.name + entry.slice(1);
        const actual = { node: import.meta.resolve(name), pi: piLoader.esmResolve(name) };
        const expected = { node: file(target["module-sync"]), pi: file(target.default) };
        assert.deepEqual(actual, expected, name);
    }
});

test("the packed package holds every file that its exports and Pi entry name", async () => {
    const manifest = await readManifest();
    const { stdout } = await execute("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
        cwd: repository,
    });
    const [report] = JSON.parse(stdout) as [{ files: { path: string }[] }];
    const packed = new Set(report.files.map((entry) => entry.path));
    const named = [
        ...Object.values(manifest.exports).flatMap((target) => Object.values(target)),
        ...manifest.pi.extensions,
    ];

    assert.deepEqual(
        named.filter((target) => !packed.has(path.posix.normalize(target))),
        [],
    );
});

test("README documentation targets exist in the Git-tracked repository rather than ignored local files", async () => {
    const { stdout } = await execute("git", ["ls-files", "-z", "--", "docs"], { cwd: repository });
    const tracked = new Set(stdout.split("\0").filter(Boolean));
    const readme = await readFile(path.join(repository, "README.md"), "utf8");
    const targets = [...readme.matchAll(/\]\((docs\/[^)#]+)(?:#[^)]*)?\)/g)].map(
        (match) => match[1]!,
    );
    assert.ok(targets.length >= 6);
    for (const target of targets) {
        assert.ok(tracked.has(target), `README target must be tracked: ${target}`);
        assert.ok((await readFile(path.join(repository, target), "utf8")).trim().length);
    }
});
