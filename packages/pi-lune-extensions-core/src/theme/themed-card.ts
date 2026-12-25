import type { Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { themeRenderer } from "./handles.ts";
import type {
    LuneActivity,
    LuneActivityOptions,
    LuneRecord,
    LuneThemeRenderer,
    LuneVoice,
} from "./types.ts";

/** The methods of `LuneThemeRenderer` that draw a card, each with what it draws. */
export interface ThemedCardContent {
    readonly renderActivity: LuneActivity;
    readonly renderRecord: LuneRecord;
    readonly renderVoice: LuneVoice;
}

export interface ThemedCardOptions extends LuneActivityOptions {
    readonly theme: Theme;
    /** How the message looks on its own. */
    readonly plain: Component;
}

/** Stands for a message that a narrative transcript already tells elsewhere. */
const NOTHING: Component = { render: () => [], invalidate() {} };

/**
 * A message or entry in the transcript that the theme draws, and that keeps its plain look while the
 * theme is off or has no such card.
 *
 * The user can switch the theme while the message is on screen, so the card looks it up on every frame.
 * A theme that fails to draw this card is not asked again until it is replaced: Pi draws on every
 * frame, and an exception there would end the process.
 */
export class ThemedCard<Method extends keyof ThemedCardContent> implements Component {
    private readonly method: Method;
    private readonly content: () => ThemedCardContent[Method] | undefined;
    private readonly options: ThemedCardOptions;
    private drawn:
        | { readonly by: LuneThemeRenderer; readonly card: Component | undefined }
        | undefined;
    private failed: LuneThemeRenderer | undefined;

    /** `content` is read when the theme first draws the card; undefined draws nothing. */
    constructor(
        method: Method,
        content: () => ThemedCardContent[Method] | undefined,
        options: ThemedCardOptions,
    ) {
        this.method = method;
        this.content = content;
        this.options = options;
    }

    render(width: number): readonly string[] {
        return this.withTheme((card) => card.render(width)) ?? this.options.plain.render(width);
    }

    /** Only the theme's cards have click targets. */
    handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
        return this.withTheme((card) => card.handleMouse?.(event));
    }

    invalidate(): void {
        this.drawn?.card?.invalidate();
        this.options.plain.invalidate();
    }

    private withTheme<Result>(use: (card: Component) => Result): Result | undefined {
        const renderer = themeRenderer.read();
        if (!renderer || renderer === this.failed) return undefined;
        try {
            const card = this.card(renderer);
            return card && use(card);
        } catch {
            this.failed = renderer;
            this.drawn = undefined;
            return undefined;
        }
    }

    private card(renderer: LuneThemeRenderer): Component | undefined {
        // Asked for on every frame, because `renderVoice` comes and goes with the tool display.
        if (!renderer[this.method]) return undefined;
        if (this.drawn?.by !== renderer) this.drawn = { by: renderer, card: this.draw(renderer) };
        return this.drawn.card;
    }

    private draw(renderer: LuneThemeRenderer): Component | undefined {
        const content = this.content();
        if (!content) return NOTHING;
        const { expanded, key, theme } = this.options;
        // TypeScript cannot tell that a method and the content declared for it belong together.
        const method = renderer[this.method] as (
            this: LuneThemeRenderer,
            content: ThemedCardContent[Method],
            options: LuneActivityOptions,
            theme: Theme,
        ) => Component | undefined;
        return method.call(renderer, content, { expanded, key }, theme);
    }
}
