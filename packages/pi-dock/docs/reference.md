[Back to the README](../README.md)

# Lune Dock

A compact, keyboard-operated status block below the Pi editor. It shows the model, working
directory and usage statistics, and holds one cell per Lune Pi extension. Select a cell with the
keyboard and press Enter to open its existing interface directly; there is no action menu.

```text
──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 ○ Shell │ ○ Ask                                                                │ (anthropic) claude-opus-5-5 · max
──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
   …/local-extensions/pi-recap   (main)      │ R187k │ CH 98.9% │ ↑28k  ↓5.6k │ $0.008  │  27k/1.0M · 2.7%  │ (auto)
──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
```

The dock **replaces Pi's built-in footer**, so every statistic it showed stays visible:

| Row  | Left                                         | Right                                                                                                               |
| ---- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Dock | Module cells, one per contributing extension | `(provider) model · thinking level · 48.2 tok/s`                                                                    |
| Info | Working directory, git branch, session name  | Cache `W`rite, cache `R`ead, `CH` cache hit, tokens `↑in ↓out`, cost, context use (`used/window · share`), `(auto)` |

Statuses set by other extensions through `ctx.ui.setStatus()` follow on a row of their own. A
status that does not fit is dropped whole, last first, and a dim `+N` counts the hidden ones.
The statistics sit on a fixed grid against the right edge. Every statistic owns a slot of fixed
width and keeps it whether or not it has data, so no bar or label ever moves while a session runs.
Text starts one column after its bar, with the label attached to its number; a growing number uses
only the padding behind it. A slot with no data yet stays blank: a fresh session shows only context
use and `(auto)`, and the others fill their own columns once Pi reports tokens, cache or cost.
Slots that often stay blank, such as cache writes for providers that do not report them, sit on
the left, so their blank columns join the gap after the directory. Tokens, cache and cost are totals of
the whole session on every branch, as in Pi's footer, and include the runs of Lune Subagent.

The model and speed are flush right. The divider before them continues one of the info row's bars,
with any spare padding between the divider and model, never after the speed. It takes the rightmost
bar that leaves room within half the row, dropping the provider and then the speed before giving up
divider alignment.

The speed segment follows the thinking level (or model name for models without thinking) with single
spaces and the same `·` separator, as in `model · max · 48.2 tok/s`. Without a reliable measurement the
entire segment stays hidden, including its separator and unit. Once measured, the latest speed stays
visible through subsequent generation and after completion or cancellation, until a new valid
measurement replaces it. It is highlighted while an assistant response is generating and dimmed when
finished.

When Lune Core Theme's rounded composer frame is active and Dock uses the `ruled` or `boxed` style,
Dock attaches directly below the editor as the lower half of one continuous rounded frame (`├...┤`,
`│...│`, `╰...╯`), embedding workspace and compact usage telemetry into the closing border so no
duplicate horizontal rules appear between the input box and the dock. `compact`, `minimal`, `classic`
and standalone sessions without Core Theme keep their existing frames unchanged.

Speed is decode speed: the provider-reported output tokens after the first one, divided by the time
from the first streamed content (text, thinking or tool call) to the end of Pi's measured response
duration. The wait for the first token (request, queueing and prompt processing) is excluded.
Reasoning tokens the provider reports but never streams were generated during that wait, so they are
excluded as well. Abnormal measurements are dropped: responses that end in an error or are aborted,
responses not seen from their start or without streamed content, decode windows shorter than 100 ms
(a response delivered in one burst), and responses without a token after the first. Pi does not
provide a reliable cross-provider live token count; partial usage, text length, stream chunks, tool
usage and tool execution time are not used. A dropped measurement does not erase the previous value
or invent a zero. The measurement resets on detachment,
reload, session replacement or tree navigation, and is hidden for a different model. Narrow terminals
drop the entire speed segment before truncating the model; no part of its number or unit is clipped.
The model visibility switch also controls speed, and `classic` leaves Pi's footer unchanged.

Which slots are reserved depends on the terminal width, the project folder and the branch, never on
the numbers. The row keeps room only for the project folder and branch (at most 40 columns, or the
branch alone when it is longer). The statistics take the rest, so a narrowing terminal first
shortens the directory from the left, down to `…/project`. Then it drops cache writes, cache
reads, tokens, cost, hit rate and `(auto)` in that order, and always keeps context use. The
directory is fitted against the full reservation, so it does not move as numbers arrive. The
session name goes before the project folder, and the branch goes last. Below 40 columns the model
is hidden so the cells keep the whole row.
Provider shows only when more than one is available, and `(auto)` while Pi's auto-compaction is on.
Both are dim; blue is kept for the focus pointer and the speed while
a response generates. The branch is body text beside the muted directory.

Every cell composes exactly one physical row. Plugins own their complete text, markers and theme
styling. Dock selects a level, separates cells with a dim bar and highlights the selected
contribution. Cells that fit side by side keep their full text; only a crowded row shares out its
width. An idle contribution is left out until the dock has focus, and while one is running the row
redraws once a second. Focus places `❯` directly beside the selected module using
existing space, so module spacing and content widths stay the same. The highlight preserves plugin
status colors. In `ruled` and `boxed`, key hints ride the rule under the cells. Each key is body text
without a background, with its action in muted text beside it. With no contributions
the model and info rows still render.

Pi allows one custom footer: if another extension installs its own after the dock, that footer
replaces the dock's; choose the `classic` style or turn the dock off to avoid the clash. The
folder and branch icons are Nerd Font glyphs.

## Styles

Choose a style in `/dock`; the panel previews it, focused, before you commit.

| Style             | Rows                                             | Notes                                               |
| ----------------- | ------------------------------------------------ | --------------------------------------------------- |
| `boxed` (default) | Dock + model, directory + usage in a rounded box | Key hints ride the box's middle rule                |
| `ruled`           | The same rows between three rules                | Key hints ride the rule under the cells             |
| `compact`         | Dock + model, directory + usage                  | No frame; key hints replace the model while focused |
| `minimal`         | Cells + model + context use                      | One row, plus extension statuses when present       |
| `classic`         | Cells only                                       | Leaves Pi's own footer in place                     |

```text
╭──────────────────────────────────────────────────────────╮
│ ○ Shell │ ○ Ask                      │ model • max       │   boxed
├──────────────────────────────────────────────────────────┤
│  ~/proj  (main)        │ ↑28k  ↓5.6k │  27k/1.0M · 2.7%  │
╰──────────────────────────────────────────────────────────╯

 ○ Shell │ ○ Ask                       │ model • max         compact
  ~/proj  (main)         │ ↑28k  ↓5.6k │  27k/1.0M · 2.7%
```

Every style except `classic` takes over Pi's footer. Three switches trim what those styles
show: model, directory (with branch) and usage. `minimal` ignores the directory and keeps only
context use from the usage counters.

## Installation

Lune Dock and its contributor extensions use the Dock protocol from
`@lune_99/pi-lune-extensions-core/dock`; Core also supplies the shared settings infrastructure.

```sh
pi install npm:@lune_99/pi-dock
```

Reload extensions in an existing Pi session with `/reload`, or start a new session.
The host is optional: removing it from Pi's active packages restores each contributor's
independent dock.

## Settings

Run `/dock` to open the **Dock** section.
Enter or Space cycles a value, Ctrl+G switches between the global and project scope,
and Ctrl+R removes the selected override. Changes apply immediately, including turning Dock
off, which removes the block and its keyboard listener and restores Pi's footer and each plugin's
independent status bar; plugin panels and commands stay usable.

| Setting                                   | Values                                                    | Default            |
| ----------------------------------------- | --------------------------------------------------------- | ------------------ |
| `enabled`                                 | on / off                                                  | on                 |
| `style`                                   | `ruled`, `boxed`, `compact`, `minimal`, `classic`         | `boxed`            |
| `displayMode`                             | `base`, `detail`, `full`                                  | `detail`           |
| `showModel`, `showWorkspace`, `showUsage` | on / off                                                  | on                 |
| `hidden`                                  | plugin ids left out of the dock                           | none               |
| `order`                                   | plugin id → position, smaller first (missing counts as 0) | registration order |

Values live in `~/.pi/agent/lune-settings/pi-dock.json` (`PI_CODING_AGENT_DIR` moves the agent
directory; project overrides are in `<project>/.pi/lune-settings/pi-dock.json`), and only
overrides are stored. Core writes the file owner-only. A project value beats a global one, which
beats the default, and untrusted projects are ignored. Invalid files and failed writes report
errors instead of silently resetting settings.

```json
{
    "style": "boxed",
    "hidden": ["ask-question"],
    "order": { "shell-inspector": 10 }
}
```

## Keyboard interaction

| Context                                           | Key                                      | Result                                                     |
| ------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------- |
| Main editor, empty and no autocomplete or overlay | Down                                     | Focus the dock                                             |
| Main editor, no autocomplete or overlay           | Super+Down                               | Focus without clearing the text                            |
| Dock                                              | Left / Right                             | Select previous / next module, wrapping at the ends        |
| Dock                                              | Home / End                               | Select the first / last module                             |
| Dock                                              | Enter                                    | Open the selected module directly                          |
| Dock                                              | Up / Esc                                 | Return to the editor without forwarding the navigation key |
| Dock                                              | Typing, paste or an application shortcut | Return to the editor and deliver the input                 |

`Super` is Command on macOS. Delivery depends on the terminal's keyboard protocol and its
own shortcuts. Terminal key-release events are ignored, so releasing a key never hands focus
back to the editor. Ordinary Down always leaves non-empty editor text and other panels alone.
Custom main editors should extend Pi's `CustomEditor`, as recommended by Pi's editor contract.

Closing a panel opened from the dock returns to dock focus. If that module disappears,
selection moves to its nearest remaining neighbor; if all modules disappear, the editor
gets focus. A session shutdown, reload or tree jump invalidates pending focus restoration.

## Plugin presentations

Every extension supplies its base identity, a detail summary, and a full summary that adds the least
urgent part.

- **Shell Inspector** counts its running, completed and failed jobs. A single running job shows its
  name and clock instead of the count. Full adds the latest command.
- **Subagent** counts its runs by status in the same way. Full adds the run that changed last.
- **Goal** shows how the goal stands: the time since you set it, the time it waits for, or that it
  needs you. A wakeup without a goal shows its time. Full adds the number of automatic runs.
- **Ask Question** counts the pending requests, rather than individual questions, and says when the
  agent waits for an answer. Full adds the next request's subject. Enter opens the existing
  `/question` panel, including draft persistence on Esc.

Work turns a moon in the warning color, and completed history is green. A failed job, or a failed or
blocked run, turns the marker red for ten seconds or until you open the panel; after that, history
with failures is grey. This is plugin-owned, ephemeral view state.

Every extension stays registered when it has nothing to tell, and the dock leaves its module out until
the dock has focus. Dock settings decide which modules the dock may show at all.

The Dock protocol in Core (`@lune_99/pi-lune-extensions-core/dock`, protocol version 1) exposes `LuneDockSnapshot` and
`LuneDockProvider`: `getSnapshot()`, `subscribe(listener)` and `activate()`. Every supplied
Component renders exactly one line. Optional level resolution is deterministic: detail uses
detail or base; full uses full, detail or base. There are no count or color fields. An optional
`state` tells the host when to leave the item out (`idle`) or to redraw it every second (`running`).
Snapshot updates atomically replace all levels and snapshots are never persisted.

Narrow terminals allocate bounded widths and keep a scrolling window around selection with
neutral counts of contributions outside each edge. Left/Right reaches every visible plugin.
This version uses manual display mode and per-Component clipping; automatic fit-based level
selection remains a future Dock implementation choice.

## Lifecycle and failures

The shared registry is part of the Core Host, `Symbol.for("@lune_99/pi-lune-extensions-core/host")`, and
is scoped by the stable `ctx.ui` object for a Pi runner. All installed copies of Core share it; separate
UI contexts do not share contributions. The contributor adapter owns registration and host-presence handling. Plugins call
`attach(ctx)` after restoring business state, `detach({ retired: true })` before replacing a
session, `refresh()` on state changes, and `detach()` at shutdown. Host infrastructure uses
Core's separate `/dock/host` entry. Duplicate contribution IDs or active hosts throw.

The host announces presence only after its widget and input listener are installed.
Contributors then clear their own keyed widget; normal detachment restores standalone display.
Contributor updates are coalesced in one microtask, and output-only shell changes do not redraw
the compact row. Invalid single-line output throws a protocol contract error; opening and lifecycle errors
are reported visibly and never trigger a silent switch to standalone mode. Failed initialization releases the ownership it could not finish.

## Validation

```sh
npm run typecheck
npm test
npm run tui:demo
```

The demo uses local fixtures and the real Pi TUI, with no paid model call. Automated tests
cover protocol lifecycle, rendering, keyboard ownership, focus restoration, contributor status,
and coexistence with the existing independent docks. A visual demo is an observation, not
a substitute for those tests.
