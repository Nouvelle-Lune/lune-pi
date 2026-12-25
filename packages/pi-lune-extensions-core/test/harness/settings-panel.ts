import path from "node:path";
import type { TestContext } from "node:test";
import { Type } from "typebox";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
    stripTerminalSequences,
    truncateToWidth,
    type Component,
    type TUI,
} from "@earendil-works/pi-tui";
import { defineSettings } from "../../src/settings/index.ts";
import { createSettingsSandbox } from "../../src/testing/index.ts";
import { createSettingsSection, registerSettingsSection } from "../../src/panel/host.ts";

export const keys = {
    enter: "\r",
    escape: "\x1b",
    down: "\x1b[B",
    tab: "\t",
    scope: "\x07",
    reset: "\x12",
    saveReload: "\x13",
    removedReload: "\x0c",
    backspace: "\x7f",
    end: "\x1b[F",
    left: "\x1b[D",
    right: "\x1b[C",
};
export const theme = {
    fg: (_color: string, text: string) => text,
    bold: (text: string) => text,
} as unknown as Theme;

export class PanelUi {
    panel: (Component & { dispose?: () => void; focused?: boolean }) | undefined;
    renders = 0;
    private readonly renderWaiters = new Set<() => void>();
    readonly tui = {
        requestRender: () => {
            this.renders++;
            for (const check of [...this.renderWaiters]) check();
        },
    } as unknown as TUI;

    private readonly activeTheme: Theme;

    constructor(activeTheme: Theme = theme) {
        this.activeTheme = activeTheme;
    }

    async custom(
        factory: (tui: TUI, theme: Theme, keybindings: unknown, done: () => void) => Component,
    ): Promise<void> {
        await new Promise<void>((resolve) => {
            this.panel = factory(this.tui, this.activeTheme, {}, resolve);
            this.panel.focused = true;
        });
    }

    text(width = 100): string {
        return this.panel!.render(width).map(stripTerminalSequences).join("\n");
    }

    waitFor(condition: () => boolean): Promise<void> {
        if (condition()) return Promise.resolve();
        return new Promise<void>((resolve) => {
            const check = () => {
                if (!condition()) return;
                this.renderWaiters.delete(check);
                resolve();
            };
            this.renderWaiters.add(check);
        });
    }

    press(key: string): void {
        this.panel!.handleInput!(key);
    }
    async save(key = keys.enter): Promise<void> {
        this.press(key);
        await this.waitFor(() => !this.text().includes("Saving / loading"));
    }
}

export function schema() {
    return Type.Object({
        enabled: Type.Boolean({ default: true }),
        density: Type.Union([Type.Literal("base"), Type.Literal("full")], {
            default: "base",
        }),
        count: Type.Integer({ default: 1, minimum: 0 }),
        caption: Type.Union([Type.String(), Type.Null()], { default: "default" }),
    });
}

export async function fixture(
    t: TestContext,
    options: { projectTrusted?: boolean; theme?: Theme } = {},
) {
    const projectTrusted = options.projectTrusted ?? true;
    const sandbox = await createSettingsSandbox({ prefix: "lune-panel-" });
    const root = path.dirname(sandbox.agentDir);
    const ui = new PanelUi(options.theme);
    const ctx = {
        mode: "tui",
        hasUI: true,
        cwd: sandbox.cwd,
        ui,
        isProjectTrusted: () => projectTrusted,
    } as unknown as ExtensionContext;
    const definition = defineSettings({ id: "sample", schema: schema() });
    const settingsPath = (scope: "global" | "project") => sandbox.settingsFile(definition, scope);
    const lease = await sandbox.acquire(definition, { projectTrusted });
    const manager = lease.settings;
    let previewsCreated = 0;
    let previewsDisposed = 0;
    const section = createSettingsSection(manager, {
        label: "Sample",
        fields: {
            count: {
                label: "Count",
                description: "Number of visible sample items.",
                presentation: true,
                preview: ({ value, values, scope }) => {
                    previewsCreated++;
                    return {
                        render: (width) => [
                            truncateToWidth(
                                `Sample ${value} / ${values.density} / ${scope}`,
                                width,
                            ),
                        ],
                        invalidate() {},
                        dispose() {
                            previewsDisposed++;
                        },
                    };
                },
            },
            caption: {
                preview: ({ value }) => ({
                    render: () => [JSON.stringify(value)],
                    invalidate() {},
                }),
            },
        },
    });
    const releases: Array<() => void | Promise<void>> = [registerSettingsSection(ui, section)];
    t.after(async () => {
        ui.panel?.dispose?.();
        for (const release of releases) await release();
        await sandbox.dispose();
    });
    return {
        manager,
        ctx,
        ui,
        section,
        releases,
        root,
        sandbox,
        settingsPath,
        previews: () => ({ created: previewsCreated, disposed: previewsDisposed }),
    };
}
