# Lune Core Theme

[![npm version](https://img.shields.io/npm/v/@lune_99/pi-core-theme.svg)](https://www.npmjs.com/package/@lune_99/pi-core-theme) [![npm downloads](https://img.shields.io/npm/dw/@lune_99/pi-core-theme.svg)](https://www.npmjs.com/package/@lune_99/pi-core-theme) [![license](https://img.shields.io/npm/l/@lune_99/pi-core-theme.svg)](LICENSE)

![Lune Core Theme preview](docs/theme-overview.png)

**A moonlit workspace for [Pi](https://pi.dev), with compact tool cards, rich diffs and a pixel-moon header.**

Lune Core Theme makes a busy session easier to read. Scan tool activity in a few rows, open the output you need, and see file changes side by side. Ten palettes, dark and light, carry one set of colors from the header through the whole conversation: seven moonlit ones and three in the style of Claude Code, Cursor and Codex.

## Quick start

Install from npm:

```bash
pi install npm:@lune_99/pi-core-theme
```

Then start Pi normally:

```bash
pi
```

Open `/lune-core-settings core-theme` and turn **Core theme** on in the **Theme** tab. The theme defaults to off.

## What it does

- **Starts with a little moonlight.** A pixel crescent sits beside the Lune wordmark, versions and configured shortcuts. The header reflows for narrow terminals, and Pi's tool-output toggle reveals the longer help.
- **Keeps tool activity readable.** Individual cards, call trees and compact tool rounds share the same status marks. Collapsed cards take one heading row; expanded cards show arguments and output.
- **Shows the actual change.** Edit and write results use rich diffs with syntax highlighting and inline changes. Automatic layout switches between split and unified views with the terminal width.
- **Follows work as it happens.** Tool groups show their latest calls, expanded cards follow the newest output lines, and thinking updates without keeping everything expanded.
- **Opens longer output when you need it.** Fullscreen interactions let you expand cards and open hidden output in a separate browser with scrolling and copy controls.
- **Adds detail to the conversation.** Markdown gains additional Mermaid dialects, GitHub admonitions and clickable bare URLs. `/context` browses the prompt, memory, skills, tools and messages behind the session.
- **Opens explicit file references with Cmd+click.** Markdown file links, inline-code paths and path-tool headings open existing files and directories in their default app. Bare paths in prose and tool output stay plain text; URLs remain clickable, including a URL written as inline code. A link is underlined only while the pointer is on it. Terminals without OSC 8 link support show the same text as before.

## Rich diffs

![Lune Core Theme split diff](docs/theme-diff.png)

Choose automatic, split or unified diffs in the Theme tab. Tune indicators, wrapping and preview limits, or leave selected tools with their native renderers.

## Palettes

| Dark                                                                      | Light                                                                        | Aurora                                                                          |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [![Dark](docs/palettes/pi-core-dark.png)](docs/palettes/pi-core-dark.png) | [![Light](docs/palettes/pi-core-light.png)](docs/palettes/pi-core-light.png) | [![Aurora](docs/palettes/pi-core-aurora.png)](docs/palettes/pi-core-aurora.png) |

| Eclipse                                                                            | Nebula                                                                          | Dawn                                                                      |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [![Eclipse](docs/palettes/pi-core-eclipse.png)](docs/palettes/pi-core-eclipse.png) | [![Nebula](docs/palettes/pi-core-nebula.png)](docs/palettes/pi-core-nebula.png) | [![Dawn](docs/palettes/pi-core-dawn.png)](docs/palettes/pi-core-dawn.png) |

| Mist                                                                      |
| ------------------------------------------------------------------------- |
| [![Mist](docs/palettes/pi-core-mist.png)](docs/palettes/pi-core-mist.png) |

These screenshots show actual Pi sessions in Ghostty, with each palette enabled from startup and **Palette background** on. The Claude Code, Cursor and Codex styles are not pictured yet.

Choose a palette in the Theme tab, or **Inherit Pi theme** to keep your current one:

| Palette                   | Mood                                            |
| ------------------------- | ----------------------------------------------- |
| **Lune Core Night**       | Moon-white and native blue on a black night sky |
| **Lune Core Day**         | Native blue on cool moon-white daylight         |
| **Lune Core Aurora**      | Teal aurora over polar night                    |
| **Lune Core Eclipse**     | Golden corona on black                          |
| **Lune Core Nebula**      | Violet and magenta clouds                       |
| **Lune Core Dawn**        | Terracotta sunrise on parchment                 |
| **Lune Core Mist**        | Pine teal on sage mist                          |
| **Lune Core Claude Code** | Claude Code-style clay orange on warm charcoal  |
| **Lune Core Cursor**      | Cursor-style pastel syntax on graphite          |
| **Lune Core Codex**       | Codex-style cyan and magenta on black           |

Each palette tints the crescent and thinking levels along its own gradient and keeps distinct success, error and warning tones. Night and Day follow the Lune design: a black or moon-white canvas, neutral surfaces and a neutral prompt border, with blue kept for the crescent, focus and links. Tool names take a stage color for the kind of action: read, search, edit, run or agent.

The interface follows the same design language in every palette. User prompts open the turn as `╭─ YOU ❯` with the time they were sent, and stay at the top of the fullscreen view while their turn is on screen. Each assistant turn connects thinking, tools, groups and diffs along a vertical Lunar Spine (`◐` → `│` → `╰─`) into indented replies. Open cards sit on the raised surface inside the spine, and a hovered row or hint on the active surface, in body text. Cards right-align their metadata and `[+] more` / `[-] less` disclosure hints. The `Thinking` header animates with the active theme's accent color while streaming and uses that color when thinking ends. Individual call rows signal status through their leading mark alone while group headers summarize `N failed` and `N waiting`, input and output sections are uppercase labels with a hairline rule, and the rounded composer frame (`╭─╮` / `│ ❯ │`) joins seamlessly with Lune Dock when active. Turn **Palette background** on to paint the terminal background and default text in the palette's colors, so a light palette stays light on a dark terminal profile and the other way around; left off, the palette keeps your terminal's colors.

![Lune Core Theme light palette](docs/theme-light.png)

Turning **Core theme** off restores Pi's native header, tool rendering, preceding palette and terminal colors.

## Theme settings

The Theme tab groups options under **Style**, **Diff** and **UI**. Choose individual cards, compact tool rounds, a narrative row per kind of action or native tools; adjust preview sizes and diff layouts; and select the palette you want.

`Ctrl+G` switches global/project scope and `Ctrl+R` removes the selected override. The startup header reads global settings; the rest of the theme also follows trusted-project overrides.

See the [reference guide](docs/reference.md) for interaction details and configuration options.

## Development

```bash
npm install
COLORTERM=truecolor npm test
npm run typecheck
npm run dev
npm run docs:images # regenerate docs/*.svg + docs/*.png (needs rsvg-convert)
```

## License

MIT.
