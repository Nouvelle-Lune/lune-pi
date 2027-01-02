# The look of the Lune theme

With `/theme` your extension looks like
[Pi Core Theme](https://www.npmjs.com/package/@lune_99/pi-core-theme) while the user has that theme
on, and keeps its own look otherwise. The theme is not a dependency: nothing here needs it to be
installed or loaded first.

## A message in the transcript

`ThemedCard` is a component for a message or entry renderer. The theme draws it as a card, and
`plain` is how it looks on its own.

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { ThemedCard } from "@lune_99/pi-lune-extensions-core/theme";

interface JobsEnded {
    jobs: { id: string; name: string; failed: boolean; output: string }[];
}

export default function (pi: ExtensionAPI): void {
    pi.registerMessageRenderer<JobsEnded>("example.jobs", (message, { expanded }, theme) => {
        const { details } = message;
        if (!details) return undefined;
        const { jobs } = details;

        return new ThemedCard(
            "renderActivity",
            () => ({
                title: "jobs",
                stage: "run",
                told: { verb: "Finished", one: "job" },
                entries: jobs.map((job) => ({
                    id: job.id,
                    name: job.name,
                    status: job.failed ? "failed" : "done",
                    output: job.output,
                })),
            }),
            {
                plain: new Text(`${jobs.length} jobs ended`, 1, 0),
                expanded,
                key: details,
                theme,
            },
        );
    });
}
```

The first argument chooses the card, the second returns its content:

| Card             | Content        | Looks like                                                                 |
| ---------------- | -------------- | -------------------------------------------------------------------------- |
| `renderActivity` | `LuneActivity` | A call tree: a heading and one row per entry, with its error and output    |
| `renderRecord`   | `LuneRecord`   | One row that opens to show more, for something that is not a tool call     |
| `renderVoice`    | `LuneVoice`    | Something that speaks up in the transcript, as `├─ GOAL ✧ waiting until 9` |

- **Voices exist only in the theme's `narrative` tool display.** In the other displays the message
  keeps its plain look.
- **In `narrative` a card is a row on the line of its turn.** `collapsedBlocks` of a record show
  below its closed row, for what a reader should see without opening it.
- **Without any of this a message still has its place there.** A message with no renderer is told
  under its `customType`, so give the type a name that says who is speaking. Its text folds past 12
  lines; put what matters first, or draw the message yourself, as the theme never folds that.
- **Content is read when the theme first draws the card.** If it is `undefined`, the theme draws
  nothing, for example because a tool call already told the same.
- **`key` lets the user open the card with a click.** Use an object that stays the same, such as the
  message's own data, because Pi rebuilds the component often. Without it, only Pi's expand toggle
  opens the card.
- **A theme that fails cannot take your message away.** The card then keeps its plain look until
  another theme takes over.
- **Hand over plain text.** The theme does the coloring, and an escape sequence would show up as text.

## The rows of your tools

The theme draws tool calls on its own. A presenter says what the row of one tool shows:

```ts
import { registerToolPresenters } from "@lune_99/pi-lune-extensions-core/theme";

const release = registerToolPresenters({
    example_search: {
        version: 1,
        presentHeading: ({ args }) => ({
            stage: "search",
            summary: typeof args.query === "string" ? args.query : "",
        }),
    },
});

pi.on("session_shutdown", release);
```

- `presentHeading` fills the row and `presentExpanded` what opens below it. What you leave out keeps
  the theme's default, and so does the whole call when a presenter throws.
- **Check what you read.** A call is drawn while the model still writes its arguments, and `details`
  may come from an older version of your extension.
- **`subjects` ties calls together.** Calls, entries and records about the same thing, such as one
  background job, share its `id`, so a narrative transcript tells it once; a record's subject state
  replaces what its earlier call reported.
- **`told` and `voice` are for the narrative display.** `told` words the call as a step, such as
  `Set 1 wakeup`. With `voice` the finished call speaks up instead.
- **Register when your extension loads and release in `session_shutdown`.** A subagent loads your
  extension again in the same process. The oldest registration counts, which is the one of the
  session on screen, and the next one follows when it is released.

## A notice above the input box

`ComposerBanner` does for a widget what `ThemedCard` does for a message. While the theme frames the
input box, the notice is a strip of that frame:

```ts
ctx.ui.setWidget(
    "example",
    (_tui, theme) =>
        new ComposerBanner(() => ({ glyph: "◐", label: "indexing", body: progress() }), {
            plain: new Text("Indexing…", 1, 0),
            theme,
        }),
);
```

Its content is read on every frame.

## A label on the input box

A label is a short text at the right end of the bottom edge, as in `╰──── GOAL ✧ ──╯`.
`registerComposerLabel(id, label)` returns the release for `session_shutdown`.

`render(width, theme)` runs on every frame and returns one row of at most `width` columns, or
`undefined` for none. Shorten the text yourself: a label that does not fit is left out. The box draws
labels while `composerFrame()?.drawsLabels` is true, and `onFrameChange()` says that this may have
changed, so you can show the text elsewhere. A Dock on the input box takes this edge.

## Work before a compaction

If your extension works through something before Pi's summary, the theme can show it where it shows
the compaction, on the top edge of the input box:

```ts
const release = publishCompactionProgress({
    version: 1,
    task: { label: "Reviewing 53 calls", completed: 29, total: 61 },
    note: "retry 1/3",
});
```

The edge fills as `completed` nears `total`; give 0 as the `total` until you know it. `note` is a
short remark for the moment. Leave `task` out once the summary is being written. Publish again for
every change, and call the release of the one before.

The theme does this while `composerFrame()?.drawsCompaction` is true. Ask on every frame, and show
the progress in a `ComposerBanner` otherwise. Publish from the widget that Pi mounts, not from your
run: a subagent in the same process may compact too, and its widgets are never mounted.

## Colors for your own panel

`luneThemeTokens(theme)` gives you the theme's colors, or `undefined` while it is off. Ask on every
frame, because the user can switch the theme while your panel is open:

```ts
const tokens = luneThemeTokens(theme);
const title = tokens ? tokens.stageText("run", "Jobs") : theme.fg("text", "Jobs");
const row = tokens ? tokens.paintRow(line, "surfaceActive") : theme.bg("selectedBg", line);
```

## Writing a theme or a Dock

`/theme/host` is the theme's side. `publishThemeRenderer` and `publishComposerFrame` offer what the
theme draws, only while it does so. `lookupToolPresenter`, `composerLabels`, `composerDock` and
`compactionProgress` read what others registered, so call them on every frame. A Dock that continues the frame of the input
box offers itself with `publishComposerDock` from `/theme`.

## Without Core

Both sides meet under global names, so an extension can also take part without Core:

| `globalThis[Symbol.for(name)]`                  | Value                                                           | Set by                                   |
| ----------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------- |
| `@lune_99/pi-core-theme/renderer/v1`            | `LuneThemeRenderer`                                             | The theme, while it draws the transcript |
| `@lune_99/pi-core-theme/composer-frame/v1`      | `ComposerFrameHost`                                             | The theme, while it draws the input box  |
| `@lune_99/pi-core-theme/tool-presenter/v1`      | `{ version: 1, presenters: Map<tool name, LuneToolPresenter> }` | Whoever comes first                      |
| `@lune_99/pi-core-theme/composer-labels/v1`     | `{ version: 1, labels: Map<id, ComposerLabel> }`                | Whoever comes first                      |
| `@lune_99/pi-core-theme/compaction-progress/v1` | `CompactionProgress`                                            | Whoever works before the summary         |
| `@lune_99/pi-dock/composer-dock/v1`             | `ComposerDockHost`                                              | The Dock                                 |

The types of `/theme` describe the values. Look them up on every use, and ignore one whose `version`
is not `1`. Version 1 only ever gains optional members; anything else needs a new name.
