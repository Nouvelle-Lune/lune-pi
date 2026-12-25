# Lune Dock

[![npm version](https://img.shields.io/npm/v/@lune_99/pi-dock.svg)](https://www.npmjs.com/package/@lune_99/pi-dock) [![npm downloads](https://img.shields.io/npm/dw/@lune_99/pi-dock.svg)](https://www.npmjs.com/package/@lune_99/pi-dock) [![license](https://img.shields.io/npm/l/@lune_99/pi-dock.svg)](LICENSE)

![The Dock in focus under the editor: Ask, Shell and Agents are at work or waiting, Goal is idle, and the model, directory and usage stand beside them](docs/dock-overview.png)

**The lamp on the table: one calm line under the [Pi](https://pi.dev) editor that tells you what is going on.**

Dock keeps running shells, subagents, your goal, pending questions and the session's numbers in one place. A small moon turns while something works, and an item with nothing to tell steps aside. Press Down in an empty editor, choose an item and press Enter to open its panel; close it, and you are back at the Dock.

## Quick start

Install from npm:

```bash
pi install npm:@lune_99/pi-dock
```

Then start Pi normally:

```bash
pi
```

Dock starts enabled with the `boxed` style (unifying seamlessly with Lune Core Theme's rounded composer frame). Lune Shell Inspector, Subagent, Goal and Ask Question add their modules when installed.

## What it does

- **Brings Lune's signals together.** Shell Inspector shows its jobs, Subagent its runs, Goal how the goal stands, and Ask Question the pending requests. Each module opens its existing panel directly.
- **Gets you there from the keyboard.** Press Down in an empty editor, choose a module with Left/Right, and press Enter. Closing the panel returns focus to the dock.
- **Stays quiet.** A module with nothing to tell is left out until something happens or you focus the dock. A module at work turns its moon and counts the seconds.
- **Keeps the session in view.** The model, thinking level and response decode speed sit right-aligned beside the modules. Speed counts only the time after the first token, and errors, cancellations and burst-delivered responses are left out. It stays hidden until a reliable measurement exists, then keeps the last measured value after completion or cancellation. It is highlighted during generation and dim afterward. The next row carries the working directory, branch, tokens, cache, cost and context use. Like Pi's own footer, the totals include the runs of Lune Subagent.
- **Holds the numbers steady.** Usage statistics sit on a fixed grid, so new or changing values never move a bar or a label. The divider before the right-aligned model follows the same grid.
- **Fits the space you have.** Narrow terminals hide the whole speed segment before shortening the model, and shorten the directory to its project folder before they drop whole statistic slots. The git branch stays. A crowded module row scrolls around your selection.
- **Lets you choose the density.** Pick a style, adjust module detail, hide modules or change their order. Settings apply immediately and persist across sessions.

## Dock styles

The same moment in all five styles:

`boxed`

![The Dock in the boxed style](docs/dock-boxed.png)

`ruled`

![The Dock in the ruled style](docs/dock-ruled.png)

`compact`

![The Dock in the compact style](docs/dock-compact.png)

`minimal`

![The Dock in the minimal style](docs/dock-minimal.png)

`classic`

![The Dock in the classic style](docs/dock-classic.png)

| Style             |                                                                     |
| ----------------- | ------------------------------------------------------------------- |
| `boxed` · default | Rounded frame (unifies with Lune Core Theme's composer when active) |
| `ruled`           | Open rows separated by horizontal rules                             |
| `compact`         | Two rows with no frame                                              |
| `minimal`         | One row with modules, model and context use                         |
| `classic`         | Modules only, with Pi's existing footer                             |

Run `/dock` to preview and choose a style. Every style except `classic` replaces Pi's built-in footer; choose `classic` when another extension uses that footer. Folder and branch icons use Nerd Font glyphs.

## Keyboard controls

| Where        | Key            | Action                                     |
| ------------ | -------------- | ------------------------------------------ |
| Empty editor | `↓`            | Focus Dock                                 |
| Editor       | `Super+↓`      | Focus Dock while preserving your text      |
| Dock         | `←` / `→`      | Select a module                            |
| Dock         | `Home` / `End` | Jump to the first / last module            |
| Dock         | `Enter`        | Open its panel                             |
| Dock         | `↑` / `Esc`    | Return to the editor                       |
| Dock         | Type or paste  | Return to the editor and deliver the input |

`Super` is Command on macOS. Editor shortcuts leave autocomplete and other open panels alone; ordinary Down also leaves non-empty editor text alone.

## Dock settings

`/dock` controls the style, module detail, model/workspace/usage rows, hidden modules and module order. `Ctrl+G` switches global/project scope; `Ctrl+R` removes the selected override.

Turning Dock off restores Pi's footer and each contributor's independent status bar. Their commands and panels stay available.

See the [reference guide](docs/reference.md) for settings details and extension integration.

## Development

```bash
npm install
npm test
npm run typecheck
npm run tui:demo
```

## License

MIT
