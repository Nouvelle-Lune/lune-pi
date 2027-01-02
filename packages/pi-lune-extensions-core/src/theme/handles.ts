/**
 * The global names under which the theme and the other extensions find each other.
 *
 * Every extension runs its own copy of Core, and some use the names without Core, so what they share is
 * on `globalThis` and not in this module. The names and shapes are part of the contract in types.ts.
 */
import type {
    CompactionProgress,
    ComposerDockHost,
    ComposerFrameHost,
    ComposerLabel,
    LuneThemeRenderer,
    LuneToolPresenter,
} from "./types.ts";

const globals = globalThis as Record<symbol, unknown>;

/** One value that its owner publishes while it is there. Read it again on every use. */
class Handle<Value extends { readonly version: 1 }> {
    private readonly key: symbol;

    constructor(name: string) {
        this.key = Symbol.for(name);
    }

    read(): Value | undefined {
        const value = globals[this.key] as Value | undefined;
        return value?.version === 1 ? value : undefined;
    }

    /** The release leaves a value that someone else has published since. */
    publish(value: Value): () => void {
        Object.defineProperty(globals, this.key, { value, configurable: true, writable: true });
        return () => {
            if (globals[this.key] === value) delete globals[this.key];
        };
    }
}

interface SharedRegistry<Value> {
    readonly version: 1;
    readonly presenters?: Map<string, Value>;
    readonly labels?: Map<string, Value>;
    /** What each load registered under a name, oldest first. Missing when someone without Core began. */
    loads?: Map<string, Value[]>;
}

/** Values that extensions register by name and the theme reads. Whoever comes first creates it. */
class Registry<Value> {
    private readonly key: symbol;
    private readonly field: "presenters" | "labels";

    constructor(name: string, field: "presenters" | "labels") {
        this.key = Symbol.for(name);
        this.field = field;
    }

    entries(): Map<string, Value> | undefined {
        const entries = this.shared()?.[this.field];
        return entries instanceof Map ? entries : undefined;
    }

    /**
     * A process can hold several loads of an extension, because the main session and the subagents it
     * starts each load their own. The oldest counts: it belongs to the main session, which is the one
     * the theme draws. When it is released, the next one follows.
     */
    register(name: string, value: Value): () => void {
        const entries = this.entries() ?? this.create();
        const all = (this.shared()!.loads ??= new Map());
        const loads = all.get(name) ?? [];
        all.set(name, loads);
        loads.push(value);
        entries.set(name, loads[0]!);

        let released = false;
        return () => {
            if (released) return;
            released = true;
            const current = loads[0];
            loads.splice(loads.indexOf(value), 1);
            // Someone without Core has set another value since.
            if (entries.get(name) !== current) return;
            if (loads[0] === undefined) entries.delete(name);
            else entries.set(name, loads[0]);
        };
    }

    private shared(): SharedRegistry<Value> | undefined {
        const shared = globals[this.key] as SharedRegistry<Value> | undefined;
        return shared?.version === 1 ? shared : undefined;
    }

    private create(): Map<string, Value> {
        const entries = new Map<string, Value>();
        Object.defineProperty(globals, this.key, {
            value: { version: 1, [this.field]: entries },
            configurable: true,
            writable: true,
        });
        return entries;
    }
}

export const themeRenderer = new Handle<LuneThemeRenderer>("@lune_99/pi-core-theme/renderer/v1");
export const composerFrameHost = new Handle<ComposerFrameHost>(
    "@lune_99/pi-core-theme/composer-frame/v1",
);
export const composerDockHost = new Handle<ComposerDockHost>("@lune_99/pi-dock/composer-dock/v1");
export const compactionStatus = new Handle<CompactionProgress>(
    "@lune_99/pi-core-theme/compaction-progress/v1",
);

export const toolPresenters = new Registry<LuneToolPresenter>(
    "@lune_99/pi-core-theme/tool-presenter/v1",
    "presenters",
);
export const labels = new Registry<ComposerLabel>(
    "@lune_99/pi-core-theme/composer-labels/v1",
    "labels",
);
