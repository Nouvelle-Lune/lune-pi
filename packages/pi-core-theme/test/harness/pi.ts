/** The registrations the theme makes with Pi at load, with nothing behind them. */
export function themeRegistrations() {
    return { registerToolRenderer() {}, registerMarkdownTransformer() {} };
}

/** Pi's editor slot, which records every factory the theme gives it. */
export function fakeEditorSlot(initial?: unknown) {
    let current = initial;
    const sets: unknown[] = [];
    return {
        hooks: {
            getEditorComponent: () => current,
            setEditorComponent(factory: unknown) {
                sets.push(factory);
                current = factory;
            },
        },
        sets,
        current: () => current,
        /** Another extension takes the slot. */
        takeOver(factory: unknown) {
            current = factory;
        },
    };
}
