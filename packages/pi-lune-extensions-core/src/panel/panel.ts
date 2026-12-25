/**
 * Interactive Settings renderer, intentionally reachable only through /panel/tui.
 *
 * One interaction owns the frame, focus, section subscriptions, editors and previews.
 * It borrows registered sections/views and never owns their storage lifecycle.
 * Navigation edits scoped committed values; input/select modes stage candidates until
 * confirmation, while cycle choices commit immediately. Selection sources own discovery,
 * not persistence. Save failures and committed observer failures have different UI states.
 */
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import { Value } from "typebox/value";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
    SelectList,
    isKeyRelease,
    matchesKey,
    truncateToWidth,
    visibleWidth,
    wrapTextWithAnsi,
    type Component,
    type Focusable,
    type Input,
    type TUI,
} from "@earendil-works/pi-tui";
import { corePanel } from "../core/panel.ts";
import { isSettingsNotificationError } from "../settings/types.ts";
import type { SettingsScope } from "../settings/types.ts";
import { getSettingsPanelRegistry, type SettingsPanelRegistry } from "./host.ts";
import {
    DESCRIPTION_ROWS,
    LIST_ROWS,
    SettingsChoiceEditor,
    createInput,
    fitKeyHints,
    renderPrompt,
    type KeyHint,
} from "./choice-editor.ts";
import { MaskedInput } from "./masked-input.ts";
import {
    settingsEditor,
    valueAtScope,
    type SettingsEditorComponent,
    type SettingsMenu,
    type SettingsPanelField,
    type SettingsSection,
} from "./section.ts";
import {
    settingsWheel,
    type WheelBody,
    type WheelMessage,
    type WheelRow,
    type WheelView,
} from "./wheel.ts";

const SECRET_MASK = "••••••••";
const PROJECT_UNTRUSTED = "Project settings are disabled because this folder is not trusted.";
const PROJECT_OVERRIDES = "Project overrides global; preview shows global settings.";
/** Side-by-side preview needs room; below this width it is stacked under the list. */
const SPLIT_WIDTH = 88;
const SPLIT_GAP = 3;
const PREVIEW_ROWS = 8;

function formatValue(value: unknown): string {
    if (typeof value === "string") return value;
    return JSON.stringify(value) ?? String(value);
}

// Strings are raw text and numbers are parsed strictly; everything else is JSON. All are revalidated.
function parseValue(field: SettingsPanelField, text: string): unknown {
    const editor = settingsEditor(field);
    let value: unknown;
    if (editor === "text") value = text;
    else if (editor === "number") {
        const trimmed = text.trim();
        if (!trimmed) throw new TypeError(`Enter a number for ${field.label}`);
        value = Number(trimmed);
        if (!Number.isFinite(value)) throw new TypeError(`"${trimmed}" is not a number`);
    } else value = JSON.parse(text);
    if (!Value.Check(field.schema, value)) throw new TypeError(`Invalid value for ${field.label}`);
    return value;
}

/** Whether the value at this scope is another one than a reset would leave there. */
function isChanged(field: SettingsPanelField, scope: SettingsScope): boolean {
    if (field.menu) return false;
    const { defaultValue, globalValue, projectValue } = field.inspect();
    const inherited = scope === "project" ? (globalValue ?? defaultValue) : defaultValue;
    const value = scope === "project" ? projectValue : globalValue;
    return value !== undefined && !isDeepStrictEqual(value, inherited);
}

function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Frame-level state machine: navigation -> text/number/JSON/secret input, choice editor
 * or custom editor -> navigation. The edited field is captured on entry because
 * conditional visibility may rebuild the list while an editor is open. Navigation can
 * descend into secondary menus; the open path is kept as field IDs and resolved again
 * on every refresh, so a menu whose row disappears closes instead of showing stale fields.
 * busy serializes accepted persistence operations; disposed prevents their completion
 * from refreshing a retired interaction. Dynamic membership follows stable ctx.ui,
 * not Settings IDs across runners. Child editors must not draw a second shared frame.
 */
class SettingsPanel implements Component, Focusable {
    private sections: readonly SettingsSection[] = [];
    private activeSection = 0;
    private list: SelectList | undefined;
    private scope: SettingsScope;
    private input: Input | MaskedInput | undefined;
    private choiceEditor?: SettingsChoiceEditor;
    private customEditor: SettingsEditorComponent | undefined;
    private editing: SettingsPanelField | undefined;
    // IDs of the open menu rows, outermost first, and the pages they resolved to.
    private menuPath: string[] = [];
    private menus: { field: SettingsPanelField; menu: SettingsMenu }[] = [];
    private menuError = "";
    // List rows that are group headings; navigation steps over them.
    private headings = new Set<string>();
    // The settings of the list with their parts apart, for the wheel, which has no rows for headings.
    private rows: (WheelRow & { readonly id: string; readonly name: string })[] = [];
    private visibleFields = 0;
    // Failures of visible() checks; the field stays listed so it cannot vanish silently.
    private visibilityErrors: string[] = [];
    private preview: (Component & { dispose?: () => void }) | undefined;
    private error = "";
    private busy = false;
    private disposed = false;
    private isFocused = false;
    private readonly sectionSubscriptions = new Map<SettingsSection, () => void>();
    private releaseRegistry: (() => void) | undefined;
    private readonly ctx: ExtensionContext;
    private readonly tui: TUI;
    private readonly theme: Theme;
    private readonly done: () => void;
    private readonly registry: SettingsPanelRegistry;

    constructor(
        ctx: ExtensionContext,
        tui: TUI,
        theme: Theme,
        done: () => void,
        registry: SettingsPanelRegistry,
        options: { section?: string; scope?: SettingsScope },
    ) {
        this.ctx = ctx;
        this.tui = tui;
        this.theme = theme;
        this.done = done;
        this.registry = registry;
        this.scope = options.scope ?? "global";
        this.syncSections();
        if (options.section) {
            const index = this.sections.findIndex(({ id }) => id === options.section);
            if (index < 0) {
                this.dispose();
                throw new Error(`Unknown settings section "${options.section}"`);
            }
            this.activeSection = index;
            this.refresh();
        }
        // Subscribed last, so a failing initial binding cannot leave a subscription behind.
        this.releaseRegistry = registry.subscribe(ctx.ui, () => this.syncSections());
    }

    get focused(): boolean {
        return this.isFocused;
    }
    set focused(value: boolean) {
        this.isFocused = value;
        if (this.input) this.input.focused = value;
        if (this.choiceEditor) this.choiceEditor.focused = value;
        if (this.customEditor && "focused" in this.customEditor) this.customEditor.focused = value;
    }

    private get section(): SettingsSection | undefined {
        return this.sections[this.activeSection];
    }
    // An unavailable section has no trustworthy fields to list or edit.
    private get sectionFields(): readonly SettingsPanelField[] {
        return this.section?.unavailable === undefined ? (this.section?.fields ?? []) : [];
    }
    private get fields(): readonly SettingsPanelField[] {
        return this.menus.at(-1)?.menu.fields ?? this.sectionFields;
    }
    private get field(): SettingsPanelField | undefined {
        const id = this.list?.getSelectedItem()?.value;
        return this.fields.find((field) => field.id === id);
    }
    private get projectDisabled(): boolean {
        // An unavailable section has no scopes because it has no view, not because of trust.
        return (
            this.scope === "project" &&
            !!this.section &&
            this.section.unavailable === undefined &&
            !this.section.scopes.includes("project")
        );
    }

    // Why this field cannot be written at the current scope, if it cannot.
    private scopeError(field: SettingsPanelField): string | undefined {
        if (this.projectDisabled) return PROJECT_UNTRUSTED;
        if (!field.scopes.includes(this.scope)) return `${field.label} can only be set globally`;
        return this.disabledReason(field);
    }

    // A failing check blocks editing and says why, rather than guessing the field is usable.
    private disabledReason(field: SettingsPanelField): string | undefined {
        try {
            return field.disabled?.(this.ctx, this.scope);
        } catch (error) {
            return `Could not check whether ${field.label} can be changed: ${message(error)}`;
        }
    }

    // Sections can register or retire while the panel is open; subscriptions follow that list.
    private syncSections(): void {
        const previous = this.section;
        this.sections = [...this.registry.getSections(this.ctx.ui)].sort((left, right) => {
            if (left.id === right.id) return 0;
            if (left.id === corePanel.id) return -1;
            if (right.id === corePanel.id) return 1;
            if (left.label !== right.label) return left.label < right.label ? -1 : 1;
            return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
        });
        for (const [section, release] of this.sectionSubscriptions) {
            if (this.sections.includes(section)) continue;
            release();
            this.sectionSubscriptions.delete(section);
        }
        try {
            for (const section of this.sections) {
                if (!this.sectionSubscriptions.has(section)) {
                    this.sectionSubscriptions.set(
                        section,
                        section.subscribe(() => this.refresh()),
                    );
                }
            }
        } catch (error) {
            this.dispose();
            throw error;
        }
        // A successful retry replaces the section object, so identity falls back to its id.
        const index = this.sections.indexOf(previous!);
        this.activeSection = Math.max(
            0,
            index < 0 && previous ? this.sections.findIndex(({ id }) => id === previous.id) : index,
        );
        if (previous && previous !== this.section) {
            this.list = undefined;
            this.menuPath = [];
            this.input = undefined;
            this.editing = undefined;
            this.choiceEditor?.dispose();
            this.choiceEditor = undefined;
            this.closeCustomEditor(false);
        }
        this.refresh();
    }

    // A menu is built again from its row, so the page follows values and files changed meanwhile.
    private resolveMenus(): void {
        this.menus = [];
        this.menuError = "";
        let fields = this.sectionFields;
        for (const id of this.menuPath) {
            const field = fields.find((candidate) => candidate.id === id && candidate.menu);
            if (!field) break;
            let menu: SettingsMenu;
            try {
                menu = field.menu!(this.ctx, this.scope);
            } catch (error) {
                this.menuError = `Could not open ${field.label}: ${message(error)}`;
                break;
            }
            this.menus.push({ field, menu });
            fields = menu.fields;
        }
        this.menuPath = this.menus.map(({ field }) => field.id);
    }

    private openMenu(field: SettingsPanelField): void {
        this.menuPath = [...this.menuPath, field.id];
        this.list = undefined;
        this.refresh();
    }

    // Back to the parent list with the menu's own row selected.
    private closeMenu(): void {
        const id = this.menuPath.at(-1);
        this.menuPath = this.menuPath.slice(0, -1);
        this.list = undefined;
        this.error = "";
        this.refresh(id);
    }

    // The list is rebuilt because values, visibility and registered sections change while it is open.
    private refresh(select?: string): void {
        if (this.disposed) return;
        const selected = select ?? this.list?.getSelectedItem()?.value;
        this.resolveMenus();
        this.visibilityErrors = [];
        const fields = this.fields.filter((field) => {
            try {
                return field.visible?.(this.ctx, this.scope) ?? true;
            } catch (error) {
                this.visibilityErrors.push(
                    `Could not check whether to show ${field.label}: ${message(error)}`,
                );
                return true;
            }
        });
        this.visibleFields = fields.length;
        this.headings = new Set();
        this.rows = [];
        const items: { value: string; label: string; description: string }[] = [];
        let group: string | undefined;
        let headingIds = 0;
        for (const field of fields) {
            if (field.group !== undefined && field.group !== group) {
                let heading: string;
                // Custom sections choose arbitrary field ids, so a heading id must avoid them all.
                do heading = `\0heading:${headingIds++}`;
                while (fields.some(({ id }) => id === heading));
                this.headings.add(heading);
                items.push({
                    value: heading,
                    label: this.theme.fg("muted", this.theme.bold(field.group)),
                    description: "",
                });
            }
            group = field.group;
            const value = this.rowValue(field);
            const globalOnly = !this.projectDisabled && !field.scopes.includes(this.scope);
            const notes = [globalOnly && "global only", this.disabledReason(field)].filter(
                (note): note is string => !!note,
            );
            this.rows.push(this.wheelRow(field, value, notes));
            items.push({
                value: field.id,
                label: field.menu ? `${field.label} →` : field.label,
                description: [value, ...notes].filter(Boolean).join(" · "),
            });
        }
        this.list = new SelectList(items, LIST_ROWS, {
            selectedPrefix: (text) => this.theme.fg("accent", text),
            selectedText: (text) => this.theme.bold(this.theme.fg("text", text)),
            description: (text) => this.theme.fg("muted", text),
            scrollInfo: (text) => this.theme.fg("dim", text),
            noMatch: (text) => this.theme.fg("dim", text),
        });
        const index = items.findIndex(({ value }) => value === selected);
        this.list.setSelectedIndex(
            index >= 0
                ? index
                : Math.max(
                      0,
                      items.findIndex(({ value }) => !this.headings.has(value)),
                  ),
        );
        this.list.onSelectionChange = () => {
            this.error = "";
            this.updatePreview();
        };
        this.list.onSelect = () => this.edit();
        this.list.onCancel = () => this.back();
        this.updatePreview();
        this.tui.requestRender();
    }

    private wheelRow(field: SettingsPanelField, value: string, notes: readonly string[]) {
        const { choices, group, id, label } = field;
        const current = choices && !field.menu && valueAtScope(field.inspect(), this.scope);
        const at = choices?.findIndex((choice) => isDeepStrictEqual(choice.value, current)) ?? -1;
        const swatch = choices?.[at]?.swatch;
        return {
            id,
            name: label,
            // The wheel paints values itself, and has one line for each.
            value: stripVTControlCharacters(value).replace(/\s+/g, " ").trim(),
            notes,
            blocked: this.scopeError(field) !== undefined,
            ...(group !== undefined && { group }),
            ...(field.menu
                ? { mark: "opens" as const }
                : isChanged(field, this.scope) && { mark: "set" as const }),
            ...(swatch && { swatch }),
            ...(choices && { track: { count: choices.length, at } }),
        };
    }

    // A menu row has no value; its summary stands in, and a failing summary is shown, not thrown.
    private rowValue(field: SettingsPanelField): string {
        if (field.menu) {
            try {
                return field.formatValue?.(undefined, this.ctx, this.scope) ?? "";
            } catch (error) {
                return this.theme.fg("error", message(error));
            }
        }
        const value = valueAtScope(field.inspect(), this.scope);
        // The mask length is fixed so it cannot leak the secret's length.
        return field.secret
            ? typeof value === "string" && value
                ? SECRET_MASK
                : "(not set)"
            : (field.choices?.find((choice) => isDeepStrictEqual(choice.value, value))?.label ??
                  field.formatValue?.(value, this.ctx, this.scope) ??
                  formatValue(value));
    }

    // A failing preview must not close the panel; the error line replaces it.
    private updatePreview(): void {
        this.preview?.dispose?.();
        this.preview = undefined;
        const field = this.editing ?? this.field;
        if (!field?.preview) return;
        try {
            const choice = this.choiceEditor?.getSelectedChoice();
            const value = this.input
                ? parseValue(field, this.input.getValue())
                : choice
                  ? choice.value
                  : valueAtScope(field.inspect(), this.scope);
            this.preview = field.preview(value, this.theme, this.scope);
        } catch (error) {
            this.error = message(error);
        }
    }

    // Capture section/write scope at editor entry; candidate-range changes cannot retarget a save.
    private edit(): void {
        const field = this.field;
        if (!field) return;
        this.error = "";
        const blocked = this.scopeError(field);
        if (blocked) {
            this.error = blocked;
            return;
        }
        const section = this.section;
        const editor = settingsEditor(field);
        if (editor === "select") {
            const scope = this.scope;
            this.choiceEditor = new SettingsChoiceEditor(
                field,
                this.ctx,
                scope,
                this.theme,
                () => {
                    this.updatePreview();
                    this.tui.requestRender();
                },
                async (value, reload) => {
                    await this.commit(() => field.set(value, scope));
                    if (reload) await this.reloadSection(section, true);
                },
                () => {
                    this.choiceEditor?.dispose();
                    this.choiceEditor = undefined;
                    this.editing = undefined;
                    this.refresh();
                },
            );
            this.editing = field;
            this.choiceEditor.focused = this.focused;
            this.updatePreview();
            return;
        }
        if (editor === "custom") {
            this.openCustomEditor(field);
            return;
        }
        if (editor === "menu") {
            this.openMenu(field);
            return;
        }
        if (editor === "cycle" && field.choices?.length) {
            const current = valueAtScope(field.inspect(), this.scope);
            const index = field.choices.findIndex(({ value }) => isDeepStrictEqual(value, current));
            const choice = field.choices[(index + 1) % field.choices.length]!;
            if (choice.disabled) {
                this.error = choice.disabled;
                return;
            }
            void this.apply(() => this.commit(() => field.set(choice.value, this.scope)));
            return;
        }
        if (field.secret) {
            // Deliberately not seeded: the stored secret must never reach the screen.
            this.input = new MaskedInput((text) => this.theme.fg("dim", text));
        } else {
            const input = createInput();
            const value = valueAtScope(field.inspect(), this.scope);
            input.setValue(
                editor === "text" || editor === "number"
                    ? String(value)
                    : (JSON.stringify(value) ?? ""),
            );
            this.input = input;
        }
        this.editing = field;
        this.input.focused = this.focused;
        this.input.onEscape = () => this.cancelInput();
        this.input.onSubmit = () => this.save();
        this.updatePreview();
    }

    // Host callbacks are tied to this component instance so a closed editor cannot save.
    private openCustomEditor(field: SettingsPanelField): void {
        const scope = this.scope;
        let component: SettingsEditorComponent | undefined;
        const current = () => component !== undefined && this.customEditor === component;
        try {
            component = field.customEditor!({
                context: this.ctx,
                scope,
                theme: this.theme,
                value: Value.Clone(valueAtScope(field.inspect(), scope)),
                submit: (value) => {
                    if (current()) this.submitCustom(field, scope, value);
                },
                cancel: () => {
                    if (current()) this.closeCustomEditor();
                },
                requestRender: () => {
                    if (current()) this.tui.requestRender();
                },
            });
        } catch (error) {
            this.error = `Could not open the editor for ${field.label}: ${message(error)}`;
            return;
        }
        this.customEditor = component;
        this.editing = field;
        if ("focused" in component) component.focused = this.focused;
    }

    private submitCustom(field: SettingsPanelField, scope: SettingsScope, value: unknown): void {
        if (this.busy) {
            this.error = "A save is already in progress";
        } else if (!Value.Check(field.schema, value)) {
            this.error = `Invalid value for ${field.label}`;
        } else {
            const component = this.customEditor;
            void this.apply(async () => {
                await this.commit(() => field.set(Value.Clone(value), scope));
                if (this.customEditor === component) this.closeCustomEditor(false);
            });
        }
        this.tui.requestRender();
    }

    private closeCustomEditor(refresh = true): void {
        const component = this.customEditor;
        if (!component) return;
        this.customEditor = undefined;
        this.editing = undefined;
        try {
            component.dispose?.();
        } catch (error) {
            this.error = `Editor cleanup failed: ${message(error)}`;
        }
        if (refresh) this.refresh();
    }

    private cancelInput(): void {
        this.input = undefined;
        this.editing = undefined;
        this.error = "";
        this.updatePreview();
    }

    private save(reload = false): void {
        // An empty secret input means "keep current"; saving it would silently wipe the secret.
        if (this.input instanceof MaskedInput && !this.input.getValue()) {
            this.cancelInput();
            if (!reload) return;
        }
        const field = this.input ? this.editing : this.field;
        const editing = !!this.input;
        let value: unknown;
        try {
            if (field && editing) {
                value = parseValue(field, this.input!.getValue());
            }
        } catch (error) {
            this.error = error instanceof Error ? error.message : String(error);
            return;
        }
        const section = this.section;
        const scope = this.scope;
        void this.apply(async () => {
            if (field && editing) {
                await this.commit(() => field.set(value, scope));
                this.input = undefined;
                this.editing = undefined;
            }
            if (reload) await this.reloadSection(section, !!field && editing);
        });
    }

    // An observer error follows a real commit: close the candidate editor instead of retrying a save.
    private async commit(operation: () => Promise<void>): Promise<void> {
        try {
            await operation();
        } catch (error) {
            if (!isSettingsNotificationError(error)) throw error;
            this.error = `Saved; ${error.message}`;
        }
    }

    // Retrying replaces the failed section; its failure text stays on screen if it fails again.
    private retry(section: SettingsSection): void {
        void this.apply(async () => {
            try {
                await section.reload();
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                throw new Error(
                    isSettingsNotificationError(error)
                        ? `Reloaded; ${message}`
                        : `Retry failed: ${message}`,
                    { cause: error },
                );
            }
        });
    }

    // Reload is separate from save; a failed reread must not imply that a successful write rolled back.
    private async reloadSection(
        section: SettingsSection | undefined,
        saved: boolean,
    ): Promise<void> {
        try {
            await section?.reload();
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const status = isSettingsNotificationError(error)
                ? `Reloaded; ${message}`
                : `${saved ? "Saved, but reload failed" : "Reload failed"}: ${message}`;
            this.error = [this.error, status].filter(Boolean).join("; ");
        }
    }

    // Writes are awaited before refreshing, so a failed save keeps the real state visible.
    private async apply(operation: () => Promise<void>): Promise<void> {
        this.busy = true;
        this.error = "";
        this.tui.requestRender();
        try {
            await operation();
        } catch (error) {
            this.error = error instanceof Error ? error.message : String(error);
        } finally {
            this.busy = false;
            if (!this.disposed) this.refresh();
        }
    }

    /**
     * Route input to exactly one mode; persistence suppresses further actions.
     * Ctrl+G changes persistence scope only in navigation. Inside a selector, Tab
     * changes its candidate range and Ctrl+R refreshes discovery rather than reset.
     * Left/Right switch sections only in navigation; open inputs and editors keep them.
     */
    handleInput(data: string): void {
        // Key-release events would otherwise repeat the action on terminals that report them.
        if (this.disposed || this.busy || isKeyRelease(data)) return;
        if (this.choiceEditor) {
            this.choiceEditor.handleInput(data);
            this.tui.requestRender();
            return;
        }
        if (this.customEditor) {
            // Escape stays with the panel so a faulty editor can never trap the user.
            if (matchesKey(data, "escape")) this.closeCustomEditor();
            else
                try {
                    this.customEditor.handleInput(data);
                } catch (error) {
                    this.error = message(error);
                }
            this.tui.requestRender();
            return;
        }
        if (matchesKey(data, "ctrl+s")) {
            const section = this.section;
            if (section?.unavailable !== undefined) this.retry(section);
            else this.save(true);
        } else if (this.input) {
            const previous = this.input.getValue();
            this.input.handleInput(data);
            if (this.input && previous !== this.input.getValue()) {
                this.error = "";
                this.updatePreview();
            }
        } else if (
            (["tab", "shift+tab", "left", "right"] as const).some((key) => matchesKey(data, key))
        ) {
            if (this.sections.length) {
                const delta = matchesKey(data, "shift+tab") || matchesKey(data, "left") ? -1 : 1;
                this.activeSection =
                    (this.activeSection + delta + this.sections.length) % this.sections.length;
                this.list = undefined;
                this.menuPath = [];
                this.error = "";
                this.refresh();
            }
        } else if (this.section?.unavailable !== undefined) {
            if (matchesKey(data, "escape")) this.close();
        } else if (matchesKey(data, "ctrl+g")) {
            this.scope = this.scope === "global" ? "project" : "global";
            this.error = "";
            this.refresh();
        } else if (matchesKey(data, "ctrl+r")) {
            const field = this.field;
            const blocked = field && this.scopeError(field);
            if (blocked) this.error = blocked;
            else if (field?.menu) this.error = `Open ${field.label} to reset the settings in it`;
            else if (field) void this.apply(() => this.commit(() => field.reset(this.scope)));
        } else if (matchesKey(data, "escape")) {
            this.back();
        } else if (data === " ") {
            this.edit();
        } else {
            this.list?.handleInput(data);
            // Repeating the same key keeps its direction, including the list's wrap-around.
            for (
                let step = 0;
                this.isHeading(this.list?.getSelectedItem()?.value) && step < this.headings.size;
                step++
            )
                this.list?.handleInput(data);
        }
        this.tui.requestRender();
    }

    private back(): void {
        if (this.menuPath.length) this.closeMenu();
        else this.close();
    }

    private isHeading(value: string | undefined): boolean {
        return value !== undefined && this.headings.has(value);
    }

    // ---- What both looks show ----

    /** Why there is no list to show, if there is none. */
    private get notice(): readonly WheelMessage[] | undefined {
        const muted = (text: string): WheelMessage[] => [{ text, tone: "muted" }];
        if (!this.sections.length) return muted("No extensions have registered settings.");
        if (this.section?.unavailable !== undefined)
            return [
                { text: "Settings could not be loaded:", tone: "error" },
                { text: this.section.unavailable, tone: "error" },
                { text: "", tone: "muted" },
                { text: "Fix the problem, then press Ctrl+S to retry.", tone: "muted" },
            ];
        if (this.menus.length && !this.fields.length)
            return muted(this.menus.at(-1)!.menu.emptyMessage ?? "This menu is empty.");
        if (!this.section?.fields.length)
            return muted("No settings are available in this section yet.");
        if (!this.visibleFields) return muted("No settings in this section apply right now.");
        return undefined;
    }

    private get warnings(): string[] {
        const field = this.editing ?? this.field;
        const overridden =
            this.scope === "global" && field && !field.menu && field.inspect().source === "project";
        return [
            ...(this.projectDisabled ? [PROJECT_UNTRUSTED] : []),
            ...(overridden ? [PROJECT_OVERRIDES] : []),
        ];
    }

    private get errors(): string[] {
        return [this.error, this.menuError, ...this.visibilityErrors].filter(Boolean);
    }

    /** Scope and progress; a selector adds its candidate range. */
    private get facts(): string[] {
        return (
            this.choiceEditor?.titleMeta ?? [
                this.scope,
                ...(this.busy ? ["Saving / loading…"] : []),
            ]
        );
    }

    private get previewTitle(): string {
        return this.input || this.choiceEditor ? "PREVIEW · UNSAVED" : "PREVIEW";
    }

    private isSplit(width: number): boolean {
        return width >= SPLIT_WIDTH && !this.input && !!(this.editing ?? this.field)?.preview;
    }

    // A preview comes from its section's extension, so its failure must not take down the panel.
    private renderPreview(preview: Component, width: number): string[] {
        try {
            const lines = preview.render(width).flatMap((line) => line.split(/\r?\n/));
            return lines.slice(0, PREVIEW_ROWS);
        } catch (error) {
            return [this.theme.fg("error", `Preview failed: ${message(error)}`)];
        }
    }

    /** Sets the preview beside the body; `divider` is as wide as the gap between them. */
    private beside(
        body: readonly string[],
        preview: readonly string[],
        width: number,
        divider: string,
    ): string[] {
        return Array.from({ length: Math.max(body.length, preview.length) }, (_, index) => {
            const left = truncateToWidth(body[index] ?? "", width);
            const padding = " ".repeat(Math.max(0, width - visibleWidth(left)));
            return left + padding + divider + (preview[index] ?? "");
        });
    }

    /**
     * Own the common frame for navigation and nested selectors/previews.
     * Width is terminal-cell based, not string length; bound preview rows and reserve
     * description space so ordinary selection changes do not shift the surrounding UI.
     */
    render(width: number): string[] {
        width = Math.max(0, Math.floor(width));
        if (width === 0) return [];
        // Asked for on every frame, because this very panel can switch the theme and its display.
        const wheel = settingsWheel(this.theme);
        const lines = wheel ? wheel.render(this.wheelView, width) : this.renderPlain(width);
        return lines.map((line) => truncateToWidth(line, width));
    }

    // ---- The wheel ----

    private get wheelView(): WheelView {
        const { choiceEditor, customEditor, preview, section } = this;
        const field = this.editing ?? this.field;
        const choice = choiceEditor?.getSelectedChoice();
        const [scope = "", ...facts] = this.facts;
        const said = (tone: WheelMessage["tone"], texts: readonly string[]) =>
            texts.map((text): WheelMessage => ({ text, tone }));
        return {
            tabs: this.sections.map((candidate) => ({
                label: candidate.label,
                active: candidate === section,
                failed: candidate.unavailable !== undefined,
            })),
            // Only an editor that draws itself leaves no place for the name of its setting.
            path: [
                ...this.menus.map((menu) => menu.field.label),
                ...(customEditor && field ? [field.label] : []),
            ],
            scope: scope.charAt(0).toUpperCase() + scope.slice(1),
            facts,
            nameWidth: Math.max(0, ...this.rows.map(({ name }) => visibleWidth(name))),
            body: this.wheelBody,
            messages: [
                ...said("error", [choiceEditor?.failure ?? "", ...this.errors].filter(Boolean)),
                ...said("warning", this.warnings),
            ],
            about: choice?.description
                ? { title: choice.label, text: choice.description }
                : { text: field?.description },
            ...(preview && { preview: (room: number) => this.renderPreview(preview, room) }),
            hints: (room) => this.renderHints(room),
        };
    }

    private get wheelBody(): WheelBody {
        const { choiceEditor, customEditor, input, notice, rows } = this;
        if (notice) return { kind: "notice", lines: notice };
        if (customEditor) return { kind: "page", render: (room) => this.renderCustomEditor(room) };
        if (choiceEditor) return { kind: "rows", ...choiceEditor.turning };
        const id = (this.editing ?? this.field)?.id;
        return {
            kind: "rows",
            rows,
            selected: Math.max(
                0,
                rows.findIndex((row) => row.id === id),
            ),
            ...(input && { input: (room: number) => input.render(room).join("") }),
        };
    }

    // ---- The plain look ----

    private renderPlain(width: number): string[] {
        const { theme } = this;
        const rule = theme.fg("borderMuted", "─".repeat(width));
        const tabs = this.sections
            .map((section, index) =>
                index === this.activeSection
                    ? theme.bold(theme.fg("text", section.label))
                    : theme.fg(
                          section.unavailable === undefined ? "muted" : "error",
                          section.label,
                      ),
            )
            .join(theme.fg("dim", " / "));
        const field = this.editing ?? this.field;
        const split = this.isSplit(width);
        const bodyWidth = split ? Math.floor((width - SPLIT_GAP) / 2) : width;
        let body = this.plainBody(bodyWidth);
        const description = field?.description
            ? wrapTextWithAnsi(theme.fg("muted", field.description), bodyWidth).slice(
                  0,
                  DESCRIPTION_ROWS,
              )
            : [];
        // Reserve a description row so ordinary selection changes keep the frame stationary.
        body.push("", ...(description.length ? description : [""]));
        body.push(...this.warnings.map((text) => theme.fg("warning", text)));
        if (this.preview) {
            const room = split ? width - bodyWidth - SPLIT_GAP : width;
            const preview = [
                theme.fg("muted", this.previewTitle),
                "",
                ...this.renderPreview(this.preview, room),
            ];
            if (split) body = this.beside(body, preview, bodyWidth, theme.fg("borderMuted", " │ "));
            else body.push("", rule, ...preview);
        }
        const { errors } = this;
        if (errors.length) body.push("", ...errors.map((text) => theme.fg("error", text)));
        return [
            rule,
            this.renderHeader(),
            tabs,
            rule,
            ...body,
            rule,
            this.renderHints(width),
            rule,
        ];
    }

    private plainBody(width: number): string[] {
        const { notice } = this;
        if (notice)
            return notice.flatMap(({ text, tone }) =>
                tone === "error"
                    ? wrapTextWithAnsi(this.theme.fg(tone, text), width)
                    : [text && this.theme.fg(tone, text)],
            );
        if (this.input) return renderPrompt(this.input, width);
        if (this.customEditor) return [...this.renderCustomEditor(width)];
        return this.choiceEditor?.renderBody(width) ?? this.list?.render(width) ?? [];
    }

    // Scope and progress are metadata, so only the title carries emphasis.
    private renderHeader(): string {
        if (this.choiceEditor) return this.choiceEditor.renderTitle();
        const title = this.editing
            ? this.editing.label
            : ["Lune settings", ...this.menus.map(({ field }) => field.label)].join(" › ");
        return [
            this.theme.bold(this.theme.fg("text", title)),
            ...this.facts.map((text) => this.theme.fg("muted", text)),
        ].join(this.theme.fg("dim", " · "));
    }

    // Richest hint set that fits; the shortest is truncated only when nothing else does.
    private renderHints(width: number): string {
        if (this.choiceEditor) return this.choiceEditor.renderHelp(width);
        if (this.customEditor) {
            const help = this.customEditor.help;
            const cancel = this.theme.fg("text", "Esc") + " " + this.theme.fg("muted", "cancel");
            return help ? this.theme.fg("muted", help) + "  " + cancel : cancel;
        }
        let tiers: readonly (readonly KeyHint[])[];
        if (this.input instanceof MaskedInput)
            tiers = [
                [
                    ["Enter", "save"],
                    ["empty Enter", "keep current"],
                    ["Esc", "back"],
                ],
                [
                    ["Enter", "save"],
                    ["Esc", "back"],
                ],
            ];
        else if (this.input)
            tiers = [
                [
                    ["Enter", "save"],
                    ["Ctrl+S", "save/reload"],
                    ["Esc", "back"],
                ],
                [
                    ["Enter", "save"],
                    ["Esc", "back"],
                ],
            ];
        else if (this.section?.unavailable !== undefined)
            tiers = [
                [
                    ["Tab/←→", "section"],
                    ["Ctrl+S", "retry"],
                    ["Esc", "close"],
                ],
                [
                    ["Ctrl+S", "retry"],
                    ["Esc", "close"],
                ],
            ];
        else {
            const close = this.menus.length ? "back" : "close";
            tiers = [
                [
                    ["↑↓", "select"],
                    ["Enter", "change"],
                    ["Tab/←→", "section"],
                    ["Ctrl+G", "scope"],
                    ["Ctrl+S", "reload"],
                    ["Ctrl+R", "reset"],
                    ["Esc", close],
                ],
                [
                    ["↑↓", "select"],
                    ["Enter", "change"],
                    ["Tab", "section"],
                    ["Ctrl+G", "scope"],
                    ["Ctrl+R", "reset"],
                    ["Esc", close],
                ],
                [
                    ["↑↓", "select"],
                    ["Enter", "change"],
                    ["Ctrl+G", "scope"],
                    ["Esc", close],
                ],
                [
                    ["Enter", "change"],
                    ["Esc", close],
                ],
            ];
        }
        return fitKeyHints(this.theme, tiers, width);
    }

    // A throwing editor render must not take down the shared frame; Esc still closes it.
    private renderCustomEditor(width: number): readonly string[] {
        try {
            return this.customEditor!.render(width);
        } catch (error) {
            return [this.theme.fg("error", `Editor failed to render: ${message(error)}`)];
        }
    }

    invalidate(): void {
        this.customEditor?.invalidate();
        this.choiceEditor?.invalidate();
        this.list?.invalidate();
        this.input?.invalidate();
        this.updatePreview();
        this.preview?.invalidate();
    }

    private close(): void {
        this.dispose();
        this.done();
    }

    /**
     * Retire only interaction-owned discovery, previews and subscriptions.
     * Accepted writes may still finish, but no refresh is requested afterward.
     * Registered sections and their borrowed Settings views remain owner-managed.
     */
    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.choiceEditor?.dispose();
        this.closeCustomEditor(false);
        this.releaseRegistry?.();
        for (const release of this.sectionSubscriptions.values()) release();
        this.sectionSubscriptions.clear();
        this.preview?.dispose?.();
        this.preview = undefined;
    }
}

/**
 * Open one interactive Settings session over currently registered sections.
 *
 * Requires native TUI mode and the /panel/tui runtime peer. No Settings acquisition
 * occurs; consumers must register sections separately in this ctx.ui scope.
 * Closing releases interaction resources, not section registrations or Settings.
 * A previously accepted save may finish even when the interaction has closed.
 *
 * @param ctx Current native Pi context; do not reuse it after session retirement.
 * @param options Initial section ID and persistence scope (global by default).
 * @returns Resolves when the custom interaction finishes.
 * @throws For non-TUI mode, an unknown initial section or host/rendering failures.
 */
export async function openSettingsPanel(
    ctx: ExtensionContext,
    options: { section?: string; scope?: SettingsScope } = {},
): Promise<void> {
    if (ctx.mode !== "tui") throw new Error("Lune settings require interactive TUI mode");
    await ctx.ui.custom<void>(
        (tui, theme, _keybindings, done) =>
            new SettingsPanel(ctx, tui, theme, done, getSettingsPanelRegistry(), options),
    );
}
