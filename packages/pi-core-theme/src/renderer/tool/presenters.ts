import type { LuneToolPresenter } from "@lune_99/pi-lune-extensions-core/theme";
import { lookupToolPresenter } from "@lune_99/pi-lune-extensions-core/theme/host";

/** What every tool that was asked for had last. */
const known = new Map<string, LuneToolPresenter | undefined>();
let revision = 0;

/** The presenter of a tool. A row that keeps what it told follows `presenterRevision`. */
export function presenterOf(name: string): LuneToolPresenter | undefined {
    const presenter = lookupToolPresenter(name);
    if (known.has(name) && known.get(name) !== presenter) revision++;
    known.set(name, presenter);
    return presenter;
}

/** Goes up when a tool that was asked for has another presenter, as extensions do not announce that. */
export function presenterRevision(): number {
    for (const name of known.keys()) presenterOf(name);
    return revision;
}
