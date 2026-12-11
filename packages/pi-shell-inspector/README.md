# Lune Shell Inspector

[![npm version](https://img.shields.io/npm/v/@lune_99/pi-shell-inspector.svg)](https://www.npmjs.com/package/@lune_99/pi-shell-inspector) [![npm downloads](https://img.shields.io/npm/dw/@lune_99/pi-shell-inspector.svg)](https://www.npmjs.com/package/@lune_99/pi-shell-inspector) [![license](https://img.shields.io/npm/l/@lune_99/pi-shell-inspector.svg)](https://github.com/Nouvelle-Lune/lune-pi/blob/main/packages/pi-shell-inspector/LICENSE)

![Lune Shell Inspector preview](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/packages/pi-shell-inspector/assets/preview.png)

**Managed background shells for [Pi](https://pi.dev), with a live dock and an interactive `/shell` inspector.**

Lune Shell Inspector lets Pi keep long-running commands visible and manageable without changing the normal foreground `bash` experience. Commands that need an immediate result stay in the foreground; independent work can run in the background while the agent continues.

## Quick start

Install from npm:

```bash
pi install npm:@lune_99/pi-shell-inspector
```

Then start Pi normally:

```bash
pi
```

There is no separate shell mode to enter. The extension augments Pi's existing `bash` tool with foreground and background execution.

For example:

```text
Start the dev server in the background, then keep working on the feature.
```

or:

```text
Run this command in the foreground because I need the result before continuing.
```

## What it does

- **Keeps foreground bash native.** Normal commands continue to use Pi's standard foreground behavior and transcript rendering.
- **Runs independent work in the background.** Background shell jobs return immediately so the agent can continue with other work.
- **Shows live shell status below the editor.** The dock summarizes running and settled jobs without taking over the transcript.
- **Adds an interactive `/shell` inspector.** Browse jobs, inspect status and metadata, follow or scroll their terminal output, stop a running job, and clear settled ones from the list.
- **Makes terminal output readable.** Progress bars, redraws, spinners, and other terminal-style output are rendered as a screen instead of raw escape sequences.
- **Lets the agent inspect background jobs.** The `background_shell` tool can query job status and, when needed, current output.
- **Lets the agent stop a job it no longer needs.** A running background shell can be cancelled on request, and it stays in the list with its output, so nothing has to be read before the job is stopped.
- **Returns completion to the agent.** When a background job finishes, fails, or is killed, the result is delivered back to the agent so it can react without constant polling, and the same batch appears in the transcript as a status band with the command, outcome and output tail (`ctrl+o` expands it; with the Lune theme on, a click does too). A shell the agent kills with `kill_background_shell` sends no notice, because the tool result already reports the kill.
- **Follows the Pi session.** Shell state is restored with the active session branch, and running jobs are stopped when their owning Pi session shuts down.

## Shell dock

Background jobs appear in a compact status dock below the editor.

Examples:

```text
1 running shell · npm test · 12s · /shell to open
```

```text
5 shells · 3 running · 1 completed · 1 failed · /shell to open
```

The dock updates while jobs are running and disappears when there are no shell jobs to show. It never cuts a part: on a narrow terminal it leaves out the hint, the runtime and the command first.

With the optional **Lune Dock** host active, this independent row is replaced by a shared one-line dock. Press Down in an empty main editor, select a module with Left/Right, and press Enter to open its panel directly. Closing the panel returns to dock focus. The plugin publishes its own single-line `base`, `detail`, and `full` Components through the Dock protocol in `@lune_99/pi-lune-extensions-core/dock`; `/dock` controls density, visibility and order. Idle state remains available in the shared Dock, and hiding the plugin keeps its snapshots current. Removing the host restores the independent row.

The shared dock's marker shows the jobs' state: `◐` muted while a job runs, `●` green when all jobs completed, `●` gray when some failed or were killed, and `○` without jobs. A new failure shows a red `✕` for 10 seconds, or until you open the inspector.

## `/shell` inspector

Run:

```text
/shell
```

to open the shell inspector.

The job list stays on the left, showing a job's label when it has one and its command otherwise; the selected shell's command, status, working directory, duration, exit information, and terminal output appear on the right. Running shells come first, then settled ones, each in start order. The selection stays on its shell when the order changes.

Keyboard controls:

| Action                | Keys                                           |
| --------------------- | ---------------------------------------------- |
| Select shell          | `↑` / `↓` or `k` / `j`                         |
| Scroll output         | `Shift+↑` / `Shift+↓` or `Shift+k` / `Shift+j` |
| Jump to oldest output | `Home`                                         |
| Follow newest output  | `End`                                          |
| Kill selected shell   | `x`                                            |
| Clear selected shell  | `c`                                            |
| Close inspector       | `Esc`                                          |

Killing a running shell stops its process tree but keeps it in the list, with its output still readable. Clearing a completed, failed, or killed shell removes it from the list once you are done with it.

The inspector remembers which shell you were viewing: close it and reopen `/shell` and the same shell is selected, also when the list order changed. The selection lives in memory only, so a reloaded or resumed session opens on the first shell again.

In pi's fullscreen mode (the default since pi 1.0.0), the mouse works too: the wheel scrolls the output pane or moves the selection over the job list, and clicking a job selects it. Regular mode leaves the mouse to the terminal, so every action keeps its key.

Each pane has an automatically hidden scrollbar on its right edge when its content exceeds the viewport. Scrolling output reveals the output scrollbar; selecting a shell in an overflowing list reveals the list scrollbar. Each hides independently after one second without further interaction. The bars show the current position and visible proportion without covering text or changing wrapping.

Output follows the newest lines by default. Scrolling upward pauses that follow behavior so new output does not pull the viewport away from what you are reading. While paused, a `[ ↓ Back to bottom · End ]` label appears on the separator below the output; click it or press `End` to follow the newest lines again.

## Agent-facing tools

### `bash`

Foreground is the default. Background execution is intended for commands that can safely continue independently while the agent does other work. A background call may carry an optional `label`, which the `/shell` job list shows in place of the command.

### `background_shell`

The companion tool lets the agent:

- list managed background shells;
- query selected shell IDs;
- inspect status without loading output;
- request current output when it is actually needed.

### `kill_background_shell`

Cancels a running background shell when its work is no longer wanted: a dev server you are done with, a watcher left behind by a re-run, a test run that is clearly redundant. The agent stops the job it already knows about, so only that one shell goes away.

Cancelling is not deleting. The shell stays in `/shell` with its output, so you can still read what it printed before it stopped.

## Development

```bash
npm install
npm test
npm run typecheck
npm run tui:demo
```

`@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, and `typebox` are supplied by the Pi host at runtime, so the package declares them as `peerDependencies` with a `"*"` range and never bundles them. They are repeated in `devDependencies` so local typecheck and tests resolve the same modules Pi injects.

The Dock contribution comes from `@lune_99/pi-lune-extensions-core/dock`. Core is a required runtime dependency (`@lune_99/pi-lune-extensions-core@^0.2.1` from npm); no sibling checkout or local build is needed. The optional Dock host is separate: without a compatible host, the plugin keeps its independent status bar.

## License

MIT

Lune Dock can be toggled with `/dock`. Turning it off immediately restores this plugin's
independent status bar. The choice belongs to Lune Dock and is saved in
`~/.pi/agent/lune-settings/pi-dock.json` (following `PI_CODING_AGENT_DIR`; a project can
override it in `<project>/.pi/lune-settings/pi-dock.json`).
