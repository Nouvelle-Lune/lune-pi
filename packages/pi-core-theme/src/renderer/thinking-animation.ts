import type { Theme } from "@earendil-works/pi-coding-agent";
import { foregroundAnsi, mixColors } from "@earendil-works/pi-tui";
import { STAGES, stageColor } from "../ui/style.ts";

// Every frame re-renders the whole transcript, so long sessions pay this rate in CPU while thinking.
export const THINKING_FPS = 30;
export const THINKING_FRAME_MS = 1000 / THINKING_FPS;
export const thinkingFrame = () => Math.floor(Date.now() / THINKING_FRAME_MS);
const stars = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
const STAR_MS = 120;
const LAST_COLOR_STEP = 63;

// Only the thinking heading animates; cached body rows never participate in these color frames.
export class ThinkingAnimation {
    private colors?: Theme["colors"];
    private palette: string[] = [];
    private color(theme: Theme, amount: number): string {
        const colors = theme.colors;
        if (this.colors !== colors) {
            const { thinkingText, accent } = colors;
            const mode = theme.getColorMode();
            this.palette = Array.from({ length: LAST_COLOR_STEP + 1 }, (_, step) => {
                // Keep an indexed accent in the terminal's own palette at the peak.
                const color =
                    step === LAST_COLOR_STEP
                        ? accent
                        : mixColors(thinkingText, accent, step / LAST_COLOR_STEP, "srgb");
                return foregroundAnsi(color, mode);
            });
            this.colors = colors;
        }
        return this.palette[Math.round(amount * LAST_COLOR_STEP)]!;
    }
    render(theme: Theme, now: number): string {
        const { mark, word } = this.frame(theme, now);
        return `${mark} ${word}`;
    }
    /** The mark and the word apart, for a row that seats the mark on the spine. */
    frame(theme: Theme, now: number): { mark: string; word: string } {
        const phase = now / 900;
        const star = stars[Math.floor(now / STAR_MS) % stars.length]!;
        const mark = `${this.color(theme, (Math.sin(phase * Math.PI * 2) + 1) / 2)}${star}\x1b[39m`;
        const word = [..."Thinking"]
            .map(
                (char, index) =>
                    this.color(theme, (Math.cos(phase * Math.PI * 2 - index * 0.6) + 1) / 2) + char,
            )
            .join("");
        return { mark, word: `${word}\x1b[39m` };
    }
}

/** What a narrative turn under way says it is doing; each turn draws from this list at random. */
export const TURN_VERBS = [
    "Accomplishing",
    "Actioning",
    "Actualizing",
    "Architecting",
    "Baking",
    "Beaming",
    "Beboppin'",
    "Befuddling",
    "Billowing",
    "Blanching",
    "Bloviating",
    "Boogieing",
    "Boondoggling",
    "Booping",
    "Bootstrapping",
    "Brewing",
    "Brewing ideas",
    "Bunning",
    "Burrowing",
    "Calculating",
    "Canoodling",
    "Caramelizing",
    "Cascading",
    "Catapulting",
    "Cerebrating",
    "Channeling",
    "Channelling",
    "Choreographing",
    "Churning",
    "Clauding",
    "Coalescing",
    "Cogitating",
    "Combobulating",
    "Composing",
    "Computing",
    "Concocting",
    "Connecting dots",
    "Considering",
    "Contemplating",
    "Cooking",
    "Crafting",
    "Creating",
    "Crunching",
    "Crystallizing",
    "Cultivating",
    "Daydreaming",
    "Deciphering",
    "Deliberating",
    "Determining",
    "Dilly-dallying",
    "Discombobulating",
    "Doing",
    "Doodling",
    "Drizzling",
    "Ebbing",
    "Effecting",
    "Elucidating",
    "Embellishing",
    "Enchanting",
    "Envisioning",
    "Fermenting",
    "Fiddle-faddling",
    "Finagling",
    "Flambéing",
    "Flibbertigibbeting",
    "Flowing",
    "Flummoxing",
    "Fluttering",
    "Following threads",
    "Forging",
    "Forming",
    "Frolicking",
    "Frosting",
    "Gallivanting",
    "Galloping",
    "Garnishing",
    "Generating",
    "Germinating",
    "Gesticulating",
    "Gitifying",
    "Grooving",
    "Gusting",
    "Harmonizing",
    "Hashing",
    "Hatching",
    "Herding",
    "Honking",
    "Hullaballooing",
    "Hyperspacing",
    "Ideating",
    "Imagining",
    "Improvising",
    "Incubating",
    "Inferring",
    "Infusing",
    "Ionizing",
    "Jitterbugging",
    "Julienning",
    "Kneading",
    "Leavening",
    "Levitating",
    "Lollygagging",
    "Manifesting",
    "Marinating",
    "Meandering",
    "Metamorphosing",
    "Misting",
    "Moongazing",
    "Moonwalking",
    "Moseying",
    "Mulling",
    "Musing",
    "Mustering",
    "Nebulizing",
    "Nesting",
    "Newspapering",
    "Noodling",
    "Nucleating",
    "Orbiting",
    "Orchestrating",
    "Osmosing",
    "Perambulating",
    "Percolating",
    "Perusing",
    "Philosophising",
    "Photosynthesizing",
    "Pollinating",
    "Pondering",
    "Pontificating",
    "Pouncing",
    "Precipitating",
    "Prestidigitating",
    "Processing",
    "Proofing",
    "Propagating",
    "Puttering",
    "Puzzling",
    "Quantumizing",
    "Razzle-dazzling",
    "Razzmatazzing",
    "Recombobulating",
    "Reticulating",
    "Roosting",
    "Ruminating",
    "Sautéing",
    "Scampering",
    "Schlepping",
    "Scurrying",
    "Seasoning",
    "Shenaniganing",
    "Shimmying",
    "Simmering",
    "Skedaddling",
    "Sketching",
    "Slithering",
    "Smooshing",
    "Sock-hopping",
    "Spelunking",
    "Spinning",
    "Sprouting",
    "Stargazing",
    "Stewing",
    "Sublimating",
    "Swirling",
    "Swooping",
    "Symbioting",
    "Synthesizing",
    "Tempering",
    "Thinking",
    "Thundering",
    "Tinkering",
    "Tomfoolering",
    "Topsy-turvying",
    "Transfiguring",
    "Transmuting",
    "Twisting",
    "Undulating",
    "Unfurling",
    "Unravelling",
    "Untangling",
    "Vibing",
    "Waddling",
    "Wandering",
    "Warping",
    "Weighing options",
    "Whatchamacalliting",
    "Whirlpooling",
    "Whirring",
    "Whisking",
    "Wibbling",
    "Working",
    "Wrangling",
    "Zesting",
    "Zigzagging",
] as const;

let seedCounter = 0;

/** A small deterministic 32-bit generator (Mulberry32); a seed makes a draw sequence repeatable. */
export class TurnRandom {
    private state: number;
    constructor(seed = (Date.now() + Math.imul(seedCounter++, 0x9e3779b9)) >>> 0) {
        this.state = seed >>> 0;
    }
    /** A fraction in [0, 1). */
    next(): number {
        this.state = (this.state + 0x6d2b79f5) | 0;
        let value = this.state;
        value = Math.imul(value ^ (value >>> 15), value | 1);
        value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
        return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    }
    /** An integer in [0, limit). */
    below(limit: number): number {
        return Math.floor(this.next() * limit);
    }
}

/** A verb holds the heading this long; the next one then resolves letter by letter. */
const VERB_MS = 3200;
const RESOLVE_MS = 520;
/** Letters still to resolve scramble through the stars at this pace, each at its own offset. */
const SCRAMBLE_MS = 60;
const SCRAMBLE_STRIDE = 7;
/** The outgoing verb still stands this many letters past the scramble. */
const SCRAMBLE_BAND = 2;
/** The wave passes through every stage colour once in this long. */
const WAVE_MS = 2400;
/** Each stage colour blends into the next over this many steps. */
const WAVE_STEPS = 16;
/** How far each letter trails the one before it, and the star leads the word, as shares of the wave. */
const WAVE_SPREAD = 0.085;
const STAR_LEAD = 0.35;
const ELLIPSIS = "…";

/**
 * The heading of a narrative turn under way: a star and a verb ending in an ellipsis, drawn in
 * random order each turn, worn in every stage colour as a travelling wave.
 */
export class TurnAnimation {
    private colors?: Theme["colors"];
    private name?: string;
    private wave: string[] = [];
    private scramble = "";
    private readonly random: TurnRandom;
    private deck: string[] = [];
    private picked: string[] = [];
    private lastElapsed = 0;
    private started = false;
    constructor(seed?: number) {
        this.random = new TurnRandom(seed);
    }
    private refresh(theme: Theme) {
        if (this.colors === theme.colors && this.name === theme.name) return;
        const mode = theme.getColorMode();
        const stops = STAGES.map((stage) => stageColor(theme, stage));
        this.wave = stops.flatMap((stop, index) => {
            const next = stops[(index + 1) % stops.length]!;
            // Each stop keeps its own color, so an indexed palette color stays the terminal's own.
            return Array.from({ length: WAVE_STEPS }, (_, step) =>
                foregroundAnsi(
                    step ? mixColors(stop, next, step / WAVE_STEPS, "srgb") : stop,
                    mode,
                ),
            );
        });
        this.scramble = foregroundAnsi(theme.colors.dim, mode);
        this.colors = theme.colors;
        this.name = theme.name;
    }
    /** The wave's color at `position`, counted in whole passes. */
    private color(position: number): string {
        const step = Math.floor((position - Math.floor(position)) * this.wave.length);
        return this.wave[step % this.wave.length]!;
    }
    private shuffle() {
        const deck = [...TURN_VERBS];
        for (let index = deck.length - 1; index > 0; index--) {
            const swap = this.random.below(index + 1);
            [deck[index], deck[swap]] = [deck[swap]!, deck[index]!];
        }
        this.deck = deck;
    }
    private draw(): string {
        if (!this.deck.length) this.shuffle();
        let index = this.deck.length - 1;
        if (this.deck[index] === this.picked.at(-1) && index > 0) index--;
        const [verb] = this.deck.splice(index, 1);
        this.picked.push(verb!);
        return verb!;
    }
    private verbAt(count: number): string {
        while (this.picked.length <= count) this.draw();
        return this.picked[count]!;
    }
    /** `turnMs` is how long the turn has run, which picks the verb and paces its change. */
    render(theme: Theme, now: number, turnMs: number): string {
        this.refresh(theme);
        const wave = now / WAVE_MS;
        const star = stars[Math.floor(now / STAR_MS) % stars.length]!;
        const elapsed = Math.max(0, turnMs);
        if (!this.started || elapsed < this.lastElapsed) {
            this.started = true;
            this.deck = [];
            this.picked = [];
        }
        this.lastElapsed = elapsed;
        const count = Math.floor(elapsed / VERB_MS);
        const verb = this.verbAt(count);
        const previous = count ? this.verbAt(count - 1) : verb;
        const word = [...verb, ELLIPSIS];
        const before = [...previous, ELLIPSIS];
        const resolved = count ? Math.min(1, (elapsed - count * VERB_MS) / RESOLVE_MS) : 1;
        const length = resolved < 1 ? Math.max(word.length, before.length) : word.length;
        const front = resolved * length;
        const tick = Math.floor(now / SCRAMBLE_MS);
        let text = "";
        for (let index = 0; index < length; index++) {
            const settled = index < front;
            const standing = !settled && index > front + SCRAMBLE_BAND && index < before.length;
            const char = settled
                ? word[index]
                : standing
                  ? before[index]
                  : stars[(index * SCRAMBLE_STRIDE + tick) % stars.length];
            if (!char) continue;
            const color =
                settled || standing ? this.color(wave - index * WAVE_SPREAD) : this.scramble;
            text += color + char;
        }
        return `${theme.bold(`${this.color(wave + STAR_LEAD)}${star}\x1b[39m`)} ${text}\x1b[39m`;
    }
}
