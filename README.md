<div align="center">

# Lune for Pi

### Light tools. Deeper work.

A set of extensions for the [Pi](https://pi.dev) coding agent.<br>
Pi does the work. Lune for Pi keeps the session easy to read, tracks long-running commands, and helps you pick up where you stopped.

[Quick start](#quick-start) · [Walkthrough](#an-evening-walkthrough) · [Packages](#packages) · [Palettes](#palettes) · [Develop](#develop)

[![License: MIT](https://img.shields.io/badge/license-MIT-7aa2f7.svg)](LICENSE)
[![Node.js 22.19+](https://img.shields.io/badge/node-%E2%89%A522.19-7aa2f7.svg)](package.json)
[![Pi extensions](https://img.shields.io/badge/pi-10_extensions-7aa2f7.svg)](#packages)

</div>

<br>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="packages/pi-core-theme/docs/palettes/pi-core-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="packages/pi-core-theme/docs/palettes/pi-core-dark.png">
  <img alt="A Pi session with Lune for Pi: the crescent moon and the words Light tools, Deeper work; then one turn on a thin line, with rows for a thought, three files read, a search, commands, two edits and a background shell; then the answer, the editor and the Dock" src="packages/pi-core-theme/docs/palettes/pi-core-dark.png">
</picture>

<p align="center"><sub>One question, one turn. The thin line on the left holds everything that belongs to it, and the last row counts it: 11 calls, 2 files changed.</sub></p>

<br>

## Overview

Lune for Pi is not another agent. Pi's agent loop, models and commands stay as they are, with eleven small extensions around them. Install the full set or only the ones you like.

A few principles run through all of them:

- **Activity stays compact.** Between two replies, each kind of action takes one row, such as `Read 3 files`. Open the row to see every call, its output and the diff.
- **Questions do not have to block the work.** A question from the agent appears as a panel with options and previews. Meanwhile, the agent carries on with the work that does not need your answer.
- **Long tasks run in the background.** Commands and subagents keep working on their own, and the agent is notified when one ends.
- **The interface stays quiet when there is nothing to report.** A Dock item without news leaves the row.
- **Some features wait for your approval.** The theme, automatic recaps and the review of tool history stay off until you turn them on.

<br>

## An evening walkthrough

The scenes below follow one working session. `tidewatch` is a small program that prints the next high tides of a harbor. Late in the evening, its table is empty.

### Finding and fixing the bug

<p align="center">
  <img alt="Animation: the user types that the tide table is empty late in the evening. Rows appear for a thought, three files read, a search and a command. Two edits follow, the tests run, the answer comes, and a click opens the edit to its diff" src="docs/previews/walkthrough.gif">
</p>

The session starts with a request to find the cause and fix it. Core Theme draws a line under the prompt and places the whole turn on it. A thought, three files, a search, a command: each gets one row, and each kind of work has its own color. Edits keep their own heading, because they are what you are most likely to check. Press `ctrl+o`, or click an edit in fullscreen mode, and the diff opens in place.

<sub>Provided by [Core Theme](packages/pi-core-theme/README.md). It is off until you [turn it on](#quick-start).</sub>

### Settling a matter of taste

<p align="center">
  <img alt="Animation: a panel asks how the table should mark a tide after midnight. Moving between the three options changes the preview beside them. The panel is closed and opened again, two questions are answered, reviewed and submitted, and the agent makes the change" src="docs/previews/ask-question.gif">
</p>

Should 00:12 read as "tomorrow" or as "+1"? That is a matter of taste, so the agent asks instead of guessing. Ask Question opens a panel, and the preview changes with every option. If none of them fits, type your own answer.

There is no hurry. Press `Esc` to set the question aside; `/question` brings it back with everything you had chosen. When nothing can go on without you, the agent can also ask and wait.

<sub>Provided by [Ask Question](packages/pi-ask-question/README.md).</sub>

### Moving a check to the background

<p align="center">
  <img alt="Animation: a command runs for a few seconds and a hint offers Cmd+B. After the key press it becomes a background shell with a clock in the Dock, the agent reads a file in the meantime, and the finished check comes back as a row" src="docs/previews/move-to-background.gif">
</p>

Some commands take longer than expected. Press `Cmd+B` to hand one over to Shell Inspector: the command keeps running without a restart, and the agent can go on. `/shell` shows every job with its live output. If your terminal reserves `Cmd+B` for itself, [choose another key](packages/pi-shell-inspector/README.md#moving-a-foreground-command-to-the-background).

Background jobs belong to the Pi session. When the session ends, any jobs still running stop too.

<img alt="Shell Inspector with two running jobs on the left and the live output of the first one on the right: one line for every evening, with its next tide" src="packages/pi-shell-inspector/assets/preview.png">

<sub>Provided by [Shell Inspector](packages/pi-shell-inspector/README.md).</sub>

### Delegating to a reviewer and a scout

The change could use a second look, so Subagent starts a reviewer and a scout. Each one works in a session of its own, in a separate Git worktree if you wish, and comes back with a report. Meanwhile, the agent adds the new behavior to the README.

Use `/agents` to follow their progress, send them messages, or call them back.

<img alt="The agents inspector: a scout is still running, and the reviewer is done. On the right are its task, the files it read, the tests it ran, and its report: no problem found, one suggestion" src="packages/pi-subagent/docs/subagent-inspector.png">

<sub>Provided by [Subagent](packages/pi-subagent/README.md).</sub>

### Waiting for the official heights

<img alt="A goal on the line: use tomorrow's official heights, and every test must pass. The harbor office has no heights yet, so the goal waits until 21:33. A wakeup arrives, the heights are there, and the goal is met with two lines of evidence" src="docs/previews/goal-rail.png">

Goal is for work that takes persistence. Give `/goal` a sentence that says what must be true at the end. From then on, the agent needs a reason to stop: the goal is met, it needs you, or it is waiting for something.

On this evening, the harbor office had no data yet. The agent set itself a wakeup and waited, which uses no model calls. One minute later it asked again and finished. `Esc` pauses a goal at any time. The agent reports its own evidence and nothing checks it, so read the two lines under `met` yourself.

<sub>Provided by [Goal](packages/pi-goal/README.md).</sub>

### Keeping an eye on everything

<img alt="The Dock in focus under the editor: Ask, Shell with five seconds, Agents with four seconds, and Goal; on the right the model and its speed, and below them the directory, the branch, tokens, cost and context use" src="packages/pi-dock/docs/dock-overview.png">

The Dock sits below the editor and gathers all of this in one place. A small moon turns while something is working, and the numbers keep their positions. Press Down in an empty editor to reach it, Left and Right to choose an item, and Enter to open it.

<sub>Provided by [Dock](packages/pi-dock/README.md), which has five styles.</sub>

### Picking up where you left off

<img alt="A recap above the editor: the tide table works late in the evening again, and 3 tests pass. Next: choose how it marks a tide after midnight" src="packages/pi-recap/docs/recap-widget.png">

After a break for tea, Recap brings you up to date: what is done, what is in the way, and what comes next, in 200 characters at most. Ask for one with `/recap`, or have it prepared while you are away. That automatic mode is off by default and needs a terminal that reports focus. Each recap is a separate request to a model, so your provider can charge for it.

<sub>Provided by [Recap](packages/pi-recap/README.md).</sub>

### Making room in a long session

<img alt="After a compaction: the messages before this point became a summary, and the opened Tool review row tells that three calls were left out and the size went from 21k to 10k" src="packages/pi-compaction/docs/compaction-review.png">

As a session grows, its earlier messages can be condensed into a summary. With Compaction, you choose the model that writes it. If you turn on the review of tool history, a classifier first looks for output that is no longer useful. Compaction leaves that output out of the summary and tells you what it left out.

<sub>Provided by [Compaction](packages/pi-compaction/README.md).</sub>

<details>
<summary><b>More to explore</b>: other sessions, the context, and the settings</summary>
<br>

**Find earlier sessions.** Type `@` to see up to three recent sessions next to your files. Type `@@` and a word to search your Pi, Claude Code, Codex and Antigravity sessions.

<img alt="Typing @@midnight in the editor lists a Codex session about a night bus and an Antigravity session about the layout of the tide table" src="docs/previews/mentions-search.png">

**See what the model sees.** `/context` shows everything currently in the context: the system prompt, memory, skills, tools, results and messages, with the size of each.

<img alt="The context browser: 12.8k of 128k tokens, divided into system prompt, memory, skills, tool definitions, tool results and messages" src="docs/previews/context.png">

**Change settings in one place.** `/lune-core-settings` holds the settings of all the extensions. Only the two for Shell Inspector live in [a JSON file](packages/pi-shell-inspector/README.md#settings).

<img alt="The Theme tab of the Lune settings, with the Core theme switch, the tool display, the palette and a small preview of the moon" src="packages/pi-core-theme/docs/theme-settings.png">

</details>

<sub>Every picture shows a real Pi session with these packages. `tidewatch` is invented, and the model's words come from a script, so that the evening can be repeated. [How the pictures are made](docs/previews/README.md).</sub>

<br>

## Quick start

You need [Pi](https://pi.dev) 1.11.0 or newer and Node.js 22.19.0 or newer.

**1. Install the packages.** Leave out the ones you do not want, but keep Core, because it adds the `/lune-core-settings` panel.

```bash
pi install npm:@lune_99/pi-lune-extensions-core
pi install npm:@lune_99/pi-core-theme
pi install npm:@lune_99/pi-dock
pi install npm:@lune_99/pi-ask-question
pi install npm:@lune_99/pi-shell-inspector
pi install npm:@lune_99/pi-file-tools
pi install npm:@lune_99/pi-compaction
pi install npm:@lune_99/pi-recap
pi install npm:@lune_99/pi-subagent
pi install npm:@lune_99/pi-goal
```

Lune Memory has its own repository and is not on npm. See the [Lune Memory README](https://github.com/Nouvelle-Lune/lune-memory#readme) for installation instructions.

**2. Start Pi and turn on the theme.**

```bash
pi
```

Core Theme is off by default. Run `/lune-core-settings core-theme`, enable **Core theme** in the **Theme** tab, and pick a palette in **Color palette**. Until you pick one, the palette follows your Pi theme.

To run the packages from a checkout instead, see [Develop](#develop).

### Everyday controls

| To do this                     | Use                                                |
| ------------------------------ | -------------------------------------------------- |
| Open the Lune settings         | `/lune-core-settings`                              |
| Expand or collapse tool output | `ctrl+o`                                           |
| Look at what is in the context | `/context`                                         |
| Open a pending question again  | `/question`                                        |
| Inspect background shell jobs  | `/shell`                                           |
| Change Dock style and modules  | `/dock`                                            |
| Focus the Dock                 | Down in an empty editor, then Left/Right and Enter |
| Compact the conversation       | `/compact`                                         |
| Get a session recap            | `/recap`                                           |
| Move a command to background   | `Cmd+B`                                            |
| Inspect subagent runs          | `/agents`                                          |
| Set or show a goal             | `/goal`                                            |
| Mention a file or a session    | `@`, or `@@` to search sessions only               |

Compaction is on by default. Tool-history review and automatic recaps are off until you turn them on. A recap is a separate model request, so your provider can charge for it. Background jobs stop when their Pi session ends.

<br>

## Packages

Each package does one thing. Its README covers every setting and the exact behavior.

| Package                                                                                                  | Role               | What it does                                                                                                                                                                                   |
| -------------------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **[Core Theme](packages/pi-core-theme/README.md)**<br><sub>`@lune_99/pi-core-theme`</sub>                | Display and themes | One row for each kind of action, highlighted split and unified diffs, the pixel-moon header, `/context`, and ten palettes.                                                                     |
| **[Dock](packages/pi-dock/README.md)**<br><sub>`@lune_99/pi-dock`</sub>                                  | Status row         | A keyboard-operated row for the other extensions, the model, the working directory and session statistics. Five styles.                                                                        |
| **[Ask Question](packages/pi-ask-question/README.md)**<br><sub>`@lune_99/pi-ask-question`</sub>          | User questions     | Structured questions with options, Markdown previews, written answers, and a review step before you submit.                                                                                    |
| **[Shell Inspector](packages/pi-shell-inspector/README.md)**<br><sub>`@lune_99/pi-shell-inspector`</sub> | Background jobs    | Background shell jobs, a live output inspector with job controls, and results sent back to the agent.                                                                                          |
| **[File Tools](packages/pi-file-tools/README.md)**<br><sub>`@lune_99/pi-file-tools`</sub>                | File operations    | Reject unknown file options before execution and tell the agent how much it wrote and which lines changed.                                                                                     |
| **[Subagent](packages/pi-subagent/README.md)**<br><sub>`@lune_99/pi-subagent`</sub>                      | Delegation         | Delegated tasks in separate Pi sessions with a fresh context, optional Git worktrees, reports, and the `/agents` inspector.                                                                    |
| **[Goal](packages/pi-goal/README.md)**<br><sub>`@lune_99/pi-goal`</sub>                                  | Goals and wakeups  | A goal the agent works on until it is met or needs you, and one-shot wakeups to wait without model calls.                                                                                      |
| **[Recap](packages/pi-recap/README.md)**<br><sub>`@lune_99/pi-recap`</sub>                               | Session reminders  | A short reminder above the editor with the goal, progress, blocker and next step.                                                                                                              |
| **[Compaction](packages/pi-compaction/README.md)**<br><sub>`@lune_99/pi-compaction`</sub>                | Context compaction | Your choice of summary model and thinking level for `/compact`, with optional review of tool history.                                                                                          |
| **[Core](packages/pi-lune-extensions-core/README.md)**<br><sub>`@lune_99/pi-lune-extensions-core`</sub>  | Shared foundation  | Shared settings and panels, message delivery, the Dock and theme contracts, and `@` session mentions. Other extension authors can use it too.                                                  |
| **[Memory](https://github.com/Nouvelle-Lune/lune-memory#readme)**<br><sub>`@lune_99/lune-memory`</sub>   | Long-term memory   | One project memory for Pi, Claude Code, Codex and Antigravity: session search over MCP, a session summary at start, and background Dreaming. It lives in its own repository and is not on npm. |

<br>

## Palettes

Core Theme includes ten palettes: seven original designs, and three that follow the look of Claude Code, Cursor and Codex. The pictures were taken with **Palette background** on. Click one to see it at full size, or read about them in the [Core Theme README](packages/pi-core-theme/README.md#palettes).

|                                                              Night                                                               |                                                               Day                                                                |                                                                Aurora                                                                 |                                                                 Eclipse                                                                  |                                                                Nebula                                                                 |
| :------------------------------------------------------------------------------------------------------------------------------: | :------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------: |
| [![Night palette](packages/pi-core-theme/docs/palettes/pi-core-dark.png)](packages/pi-core-theme/docs/palettes/pi-core-dark.png) | [![Day palette](packages/pi-core-theme/docs/palettes/pi-core-light.png)](packages/pi-core-theme/docs/palettes/pi-core-light.png) | [![Aurora palette](packages/pi-core-theme/docs/palettes/pi-core-aurora.png)](packages/pi-core-theme/docs/palettes/pi-core-aurora.png) | [![Eclipse palette](packages/pi-core-theme/docs/palettes/pi-core-eclipse.png)](packages/pi-core-theme/docs/palettes/pi-core-eclipse.png) | [![Nebula palette](packages/pi-core-theme/docs/palettes/pi-core-nebula.png)](packages/pi-core-theme/docs/palettes/pi-core-nebula.png) |

|                                                              Dawn                                                               |                                                              Mist                                                               |                                                                     Claude Code                                                                      |                                                                Cursor                                                                 |                                                               Codex                                                                |
| :-----------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------------------------------------------------------: |
| [![Dawn palette](packages/pi-core-theme/docs/palettes/pi-core-dawn.png)](packages/pi-core-theme/docs/palettes/pi-core-dawn.png) | [![Mist palette](packages/pi-core-theme/docs/palettes/pi-core-mist.png)](packages/pi-core-theme/docs/palettes/pi-core-mist.png) | [![Claude Code palette](packages/pi-core-theme/docs/palettes/pi-core-claude-code.png)](packages/pi-core-theme/docs/palettes/pi-core-claude-code.png) | [![Cursor palette](packages/pi-core-theme/docs/palettes/pi-core-cursor.png)](packages/pi-core-theme/docs/palettes/pi-core-cursor.png) | [![Codex palette](packages/pi-core-theme/docs/palettes/pi-core-codex.png)](packages/pi-core-theme/docs/palettes/pi-core-codex.png) |

<br>

## Develop

To work on the packages, or to run them before a release, load them from a checkout. This needs npm 11.

```bash
git clone https://github.com/Nouvelle-Lune/lune-pi.git
cd lune-pi
npm ci
npm run build
pi install ./packages/pi-lune-extensions-core
pi install ./packages/pi-core-theme
```

Repeat the last line for each package you want. Pi loads the packages from the checkout, so do not move or delete it.

Daily development targets the default `dev` branch. Create a topic branch from `origin/dev`, validate it, then merge locally into `dev` and push directly; CI runs after the push. PRs into `dev` are optional. Validated work reaches the stable `main` branch through a promotion PR, and every PR requires explicit prior user consent. See [CONTRIBUTING.md](CONTRIBUTING.md#branch-workflow) for merge methods, hotfixes and release synchronization.

The ten packages in this repository share one npm workspace and lockfile, and each has its own version. Run the full check before you submit a change:

```bash
npm run check
```

<details>
<summary><b>All workspace commands</b></summary>
<br>

| Command                | What it does                                                 |
| ---------------------- | ------------------------------------------------------------ |
| `npm run build`        | Build Core and Recap                                         |
| `npm run format`       | Format source, configuration and documentation with Prettier |
| `npm run format:check` | Check formatting without changing files                      |
| `npm run lint`         | Lint TypeScript and JavaScript with ESLint                   |
| `npm run typecheck`    | Build dependencies and typecheck every package               |
| `npm test`             | Build dependencies and run every package's tests             |
| `npm run pack:check`   | Inspect all ten npm tarballs without publishing              |
| `npm run core:check`   | Compile every package against the lowest Core it accepts     |
| `npm run check`        | Run all of the checks above                                  |

To run a command for one package, give its workspace name or path:

```bash
npm test --workspace=@lune_99/pi-ask-question
npm run tui:demo --workspace=packages/pi-dock
```

</details>

- [CONTRIBUTING.md](CONTRIBUTING.md): architecture, validation and release conventions.
- [Core](packages/pi-lune-extensions-core/README.md): the shared SDK for building your own extensions.
- [Pictures](docs/previews/README.md): how the pictures and animations are made.
- [Root changelog](CHANGELOG.md): repository tooling. Each package keeps its own changelog.

<br>

## License

[MIT](LICENSE)

<div align="center">
<br>
<sub>Made for people who like to see what their agent is doing.</sub>
</div>
