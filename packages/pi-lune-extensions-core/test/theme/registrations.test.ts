import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { pathToFileURL } from "node:url";

import {
    compactionProgress,
    composerDock,
    composerLabels,
    lookupToolPresenter,
    publishComposerFrame,
    publishThemeRenderer,
} from "../../src/theme/host.ts";
import {
    composerFrame,
    luneThemeRenderer,
    luneThemeTokens,
    publishCompactionProgress,
    publishComposerDock,
    registerComposerLabel,
    registerToolPresenters,
    type ComposerLabel,
    type LuneThemeRenderer,
    type LuneThemeTokens,
    type LuneToolPresenter,
} from "../../src/theme/index.ts";
import { globals, NAMES, piTheme, removeThemeGlobals, rows } from "./harness.ts";

afterEach(removeThemeGlobals);

const presenter = (): LuneToolPresenter => ({ version: 1 });
const label = (text: string): ComposerLabel => ({ render: () => text });
const renderer = (): LuneThemeRenderer => ({ version: 1, renderActivity: () => rows() });

test("finds every registered presenter until its release, which works only once", () => {
    const search = presenter();
    const read = presenter();
    const release = registerToolPresenters({ search, read });
    assert.equal(lookupToolPresenter("search"), search);
    assert.equal(lookupToolPresenter("read"), read);

    release();
    assert.equal(lookupToolPresenter("search"), undefined);
    assert.equal(lookupToolPresenter("read"), undefined);

    const next = presenter();
    registerToolPresenters({ search: next });
    release();
    assert.equal(lookupToolPresenter("search"), next);
});

test("does not find a presenter of another contract version", () => {
    registerToolPresenters({ search: { version: 2 as 1 } });
    assert.equal(lookupToolPresenter("search"), undefined);
});

test("the oldest registration of a name counts, and the next oldest follows it", () => {
    const [first, second, third] = [presenter(), presenter(), presenter()];
    const releaseFirst = registerToolPresenters({ search: first });
    const releaseSecond = registerToolPresenters({ search: second });
    const releaseThird = registerToolPresenters({ search: third });
    assert.equal(lookupToolPresenter("search"), first);

    releaseFirst();
    assert.equal(lookupToolPresenter("search"), second);
    releaseSecond();
    assert.equal(lookupToolPresenter("search"), third);
    releaseThird();
    assert.equal(lookupToolPresenter("search"), undefined);
});

test("releasing a registration that does not count changes nothing", () => {
    const [first, second, third] = [presenter(), presenter(), presenter()];
    const releaseFirst = registerToolPresenters({ search: first });
    const releaseSecond = registerToolPresenters({ search: second });
    const releaseThird = registerToolPresenters({ search: third });

    releaseSecond();
    assert.equal(lookupToolPresenter("search"), first);
    releaseFirst();
    assert.equal(lookupToolPresenter("search"), third);
    releaseThird();
    assert.equal(lookupToolPresenter("search"), undefined);
});

test("separate copies of Core see each other's registrations and share one order", async (t) => {
    const folder = await mkdtemp(path.join(os.tmpdir(), "lune-theme-copy-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    await cp(path.resolve(import.meta.dirname, "../../src/theme"), folder, { recursive: true });
    await writeFile(path.join(folder, "package.json"), '{ "type": "module" }');
    const load = (file: string) => import(pathToFileURL(path.join(folder, file)).href);
    const copy = (await load("index.ts")) as typeof import("../../src/theme/index.ts");
    const host = (await load("host.ts")) as typeof import("../../src/theme/host.ts");
    assert.notEqual(copy.registerToolPresenters, registerToolPresenters);

    const [ours, theirs] = [presenter(), presenter()];
    const releaseOurs = registerToolPresenters({ search: ours });
    const releaseTheirs = copy.registerToolPresenters({ search: theirs });
    const theirLabel = label("theirs");
    const releaseLabel = copy.registerComposerLabel("goal", theirLabel);
    assert.equal(host.lookupToolPresenter("search"), ours);
    assert.deepEqual(composerLabels(), [theirLabel]);

    releaseOurs();
    assert.equal(lookupToolPresenter("search"), theirs);
    assert.equal(host.lookupToolPresenter("search"), theirs);
    releaseTheirs();
    releaseLabel();
    assert.equal(lookupToolPresenter("search"), undefined);
    assert.deepEqual(composerLabels(), []);
});

test("uses registries that an extension without Core made, and does not replace them", () => {
    const theirs = presenter();
    const theirLabel = label("theirs");
    const presenters = { version: 1, presenters: new Map([["grep", theirs]]) };
    const labels = { version: 1, labels: new Map([["theirs", theirLabel]]) };
    globals[Symbol.for(NAMES.presenters)] = presenters;
    globals[Symbol.for(NAMES.labels)] = labels;
    const [ours, ourLabel] = [presenter(), label("ours")];

    const releasePresenter = registerToolPresenters({ search: ours });
    const releaseLabel = registerComposerLabel("ours", ourLabel);
    assert.equal(globals[Symbol.for(NAMES.presenters)], presenters);
    assert.equal(globals[Symbol.for(NAMES.labels)], labels);
    assert.equal(presenters.presenters.get("search"), ours);
    assert.equal(lookupToolPresenter("grep"), theirs);
    assert.deepEqual(composerLabels(), [theirLabel, ourLabel]);

    releasePresenter();
    releaseLabel();
    assert.equal(lookupToolPresenter("grep"), theirs);
    assert.equal(lookupToolPresenter("search"), undefined);
    assert.deepEqual(composerLabels(), [theirLabel]);
});

test("a release leaves a value that someone without Core has set since", () => {
    const releasePresenter = registerToolPresenters({ search: presenter() });
    const releaseLabel = registerComposerLabel("goal", label("ours"));
    const theirs = presenter();
    const theirLabel = label("theirs");
    const shared = (name: string) =>
        globals[Symbol.for(name)] as Record<string, Map<string, unknown>>;
    shared(NAMES.presenters).presenters!.set("search", theirs);
    shared(NAMES.labels).labels!.set("goal", theirLabel);

    releasePresenter();
    releaseLabel();
    assert.equal(lookupToolPresenter("search"), theirs);
    assert.deepEqual(composerLabels(), [theirLabel]);
});

test("a composer label is there until its release", () => {
    const goal = label("GOAL");
    const release = registerComposerLabel("goal", goal);
    assert.deepEqual(composerLabels(), [goal]);
    release();
    assert.deepEqual(composerLabels(), []);
});

test("tells the labels when a frame is published and when it is withdrawn", () => {
    const seen: (boolean | undefined)[] = [];
    registerComposerLabel("plain", label("no listener"));
    registerComposerLabel("goal", {
        render: () => undefined,
        onFrameChange: () => void seen.push(composerFrame()?.drawsLabels),
    });

    const release = publishComposerFrame({ version: 1, active: true, drawsLabels: true });
    assert.deepEqual(seen, [true]);
    release();
    assert.deepEqual(seen, [true, undefined]);
});

test("returns the composer frame only while it is active", () => {
    let active = false;
    const frame = {
        version: 1 as const,
        get active() {
            return active;
        },
    };
    const release = publishComposerFrame(frame);
    assert.equal(composerFrame(), undefined);
    active = true;
    assert.equal(composerFrame(), frame);
    release();
    assert.equal(composerFrame(), undefined);
});

test("finds a Dock only while it attaches to the composer, and not after its release", () => {
    let attaches = false;
    const dock = { version: 1 as const, attachesToComposer: () => attaches };
    const release = publishComposerDock(dock);
    assert.equal(composerDock(), undefined);
    attaches = true;
    assert.equal(composerDock(), dock);
    release();
    assert.equal(composerDock(), undefined);
});

test("returns the theme published now, which an earlier release does not take away", () => {
    assert.equal(luneThemeRenderer(), undefined);
    const releaseFirst = publishThemeRenderer(renderer());
    const second = renderer();
    const releaseSecond = publishThemeRenderer(second);

    releaseFirst();
    assert.equal(luneThemeRenderer(), second);
    releaseSecond();
    assert.equal(luneThemeRenderer(), undefined);
});

test("gives the compaction progress published now, which an earlier release does not take away", () => {
    assert.equal(compactionProgress(), undefined);
    const releaseFirst = publishCompactionProgress({ version: 1, note: "retry 1/3" });
    const second = { version: 1 as const, task: { label: "Reviewing", completed: 1, total: 2 } };
    const releaseSecond = publishCompactionProgress(second);

    releaseFirst();
    assert.equal(compactionProgress(), second);
    releaseSecond();
    assert.equal(compactionProgress(), undefined);
});

test("gives the theme's colors for Pi's theme, and none when the theme cannot", () => {
    assert.equal(luneThemeTokens(piTheme), undefined);

    const tokens = {} as LuneThemeTokens;
    const asked: unknown[] = [];
    publishThemeRenderer({
        ...renderer(),
        tokens: (theme) => {
            asked.push(theme);
            return tokens;
        },
    });
    assert.equal(luneThemeTokens(piTheme), tokens);
    assert.equal(asked[0], piTheme);

    publishThemeRenderer(renderer());
    assert.equal(luneThemeTokens(piTheme), undefined);

    publishThemeRenderer({
        ...renderer(),
        tokens: () => {
            throw new Error("tokens failed");
        },
    });
    assert.equal(luneThemeTokens(piTheme), undefined);
});

test("publishes and registers under the global names of the guide", () => {
    const theme = renderer();
    const frame = { version: 1 as const, active: true };
    const dock = { version: 1 as const, attachesToComposer: () => true };
    publishThemeRenderer(theme);
    publishComposerFrame(frame);
    publishComposerDock(dock);
    const progress = { version: 1 as const };
    publishCompactionProgress(progress);
    const search = presenter();
    const goal = label("GOAL");
    registerToolPresenters({ search });
    registerComposerLabel("goal", goal);
    const at = (name: string) => globals[Symbol.for(name)];

    assert.equal(at(NAMES.renderer), theme);
    assert.equal(at(NAMES.frame), frame);
    assert.equal(at(NAMES.dock), dock);
    assert.equal(at(NAMES.compaction), progress);
    const presenters = at(NAMES.presenters) as {
        version: number;
        presenters: Map<string, unknown>;
    };
    assert.equal(presenters.version, 1);
    assert.equal(presenters.presenters.get("search"), search);
    const labels = at(NAMES.labels) as { version: number; labels: Map<string, unknown> };
    assert.equal(labels.version, 1);
    assert.equal(labels.labels.get("goal"), goal);
});
