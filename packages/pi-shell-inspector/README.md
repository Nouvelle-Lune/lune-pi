# Lune Shell Inspector

[![npm version](https://img.shields.io/npm/v/@lune_99/pi-shell-inspector.svg)](https://www.npmjs.com/package/@lune_99/pi-shell-inspector) [![npm downloads](https://img.shields.io/npm/dw/@lune_99/pi-shell-inspector.svg)](https://www.npmjs.com/package/@lune_99/pi-shell-inspector) [![license](https://img.shields.io/npm/l/@lune_99/pi-shell-inspector.svg)](https://github.com/Nouvelle-Lune/lune-pi/blob/main/packages/pi-shell-inspector/LICENSE)

![The Shell Inspector over a session: two running jobs on the left, and the live output of the selected one on the right](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/packages/pi-shell-inspector/assets/preview.png)

**The night watch for long commands in [Pi](https://pi.dev).**

Builds, checks and servers can take their time. Shell Inspector stays awake for them: they run in the background while the agent continues, `/shell` shows their live output, and the agent is told when one ends. Commands that need an immediate result stay in the foreground, with Pi's normal `bash` behavior.

The watch ends with the session: when the Pi session shuts down, its running jobs are stopped.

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

- **Uses Pi's foreground shell.** Pi still runs the command, streams updates, and handles cancellation. The final reply gives the agent a readable log.
- **Runs independent work in the background.** Background shell jobs return immediately so the agent can continue with other work.
- **Moves a foreground command to the background on request.** When a foreground command runs longer than expected, `Cmd+B` turns it into a background shell without restarting it. The agent gets what the command printed so far and continues, and the shell's completion reaches it like any other.
- **Shows live shell status below the editor.** The dock summarizes running and settled jobs without taking over the transcript.
- **Adds an interactive `/shell` inspector.** Browse jobs, inspect status and metadata, follow or scroll their terminal output, stop a running job, and clear settled ones from the list.
- **Makes terminal output readable.** Progress bars, redraws, spinners, and other terminal-style output are rendered as a screen instead of raw escape sequences.
- **Lets the agent inspect background jobs.** The `background_shell` tool can query job status and, when needed, current output.
- **Lets the agent stop a job it no longer needs.** A running background shell can be cancelled on request, and it stays in the list with its output, so nothing has to be read before the job is stopped.
- **Returns completion to the agent.** When a background job finishes, fails, or is killed, the result is delivered back to the agent so it can react without constant polling, and the same batch appears in the transcript as a status band with the command, outcome and output preview (`ctrl+o` expands it; with the Lune theme on, a click does too). A shell the agent kills with `kill_background_shell` sends no notice, because the tool result already reports the kill.
- **Follows the Pi session.** Shell state is restored with the active session branch, and running jobs are stopped when their owning Pi session shuts down.

## Moving a foreground command to the background

![Animation: a command runs, the hint for Cmd+B appears, the command becomes a background shell, the agent goes on, and the result comes back](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/docs/previews/move-to-background.gif)

A foreground `bash` call keeps the agent waiting until the command ends. Once a command has run for a few seconds, the dock shows `cmd+b to move to background`. Press `Cmd+B` and every running foreground command moves into a background shell:

- the process keeps running, so nothing restarts or loses its state;
- the tool call ends at once with the output printed so far, and the agent continues;
- the shell appears in the dock and `/shell` under the call's ID, with that output, and its completion is reported to the agent like any background shell.

`/shell` lists those commands too, at the top of the list, so you can move a single one with `b`.

A command a script runs, such as a `bash` call inside codemode, answers that script instead of the transcript and is never moved.

`Cmd+B` reaches Pi only when the terminal sends it with the Kitty keyboard protocol and does not use it itself. If your terminal keeps it, choose another key in the settings below.

### Settings

The settings live in `~/.pi/agent/lune-settings/pi-shell-inspector.json` (following `PI_CODING_AGENT_DIR`). They are read when Pi loads the extension, so a change applies after a restart or `/reload`.

| Key                    | Default     | Meaning                                                                                       |
| ---------------------- | ----------- | --------------------------------------------------------------------------------------------- |
| `moveToBackgroundKey`  | `"super+b"` | Key that moves every running foreground command, in Pi key syntax (`super` is `Cmd` on macOS) |
| `moveHintDelaySeconds` | `3`         | Seconds a foreground command runs before the dock and `/shell` offer the move                 |

```json
{
    "moveToBackgroundKey": "ctrl+shift+b"
}
```

## Shell dock

Background jobs appear in a compact status dock below the editor.

Examples:

```text
1 running shell · npm test · 12s · /shell to open
```

```text
5 shells · 3 running · 1 completed · 1 failed · /shell to open
```

```text
cmd+b to move to background
```

The dock updates while jobs are running and disappears when there are no shell jobs or long-running foreground commands to show. It never cuts a part: on a narrow terminal it leaves out the `/shell` hint, the runtime and the command first, and keeps the move hint longest.

With the optional **Lune Dock** host active, this independent row is replaced by a shared one-line dock. Press Down in an empty main editor, select a module with Left/Right, and press Enter to open its panel directly. Closing the panel returns to dock focus. The plugin publishes its own single-line `base`, `detail`, and `full` Components through the Dock protocol in `@lune_99/pi-lune-extensions-core/dock`; `/dock` controls density, visibility and order. Without jobs, the module shows only while the shared Dock has focus, and hiding the plugin keeps its snapshots current. Removing the host restores the independent row.

The shared dock's marker shows the jobs' state: a turning moon (`◐`) while a job runs, with the name and clock of a single one, `●` green when all jobs completed, `●` gray when some failed or were killed, and `○` without jobs. A new failure shows a red `✕` for 10 seconds, or until you open the inspector.

## `/shell` inspector

Run:

```text
/shell
```

to open the shell inspector.

The job list stays on the left, showing a job's label when it has one and its command otherwise; the selected shell's command, status, working directory, duration, exit information, and terminal output appear on the right. Long-running foreground commands come first, marked `foreground`, then running shells, then settled ones, each in start order. The selection stays on its shell when the order changes, also when a foreground command moves to the background.

A foreground command's output streams in the transcript, so its pane shows only the command, where it runs and for how long. Press `b` to move it to a background shell.

Keyboard controls:

| Action                                | Keys                                           |
| ------------------------------------- | ---------------------------------------------- |
| Select shell                          | `↑` / `↓` or `k` / `j`                         |
| Scroll output                         | `Shift+↑` / `Shift+↓` or `Shift+k` / `Shift+j` |
| Jump to oldest output                 | `Home`                                         |
| Follow newest output                  | `End`                                          |
| Kill selected shell                   | `x`                                            |
| Clear selected shell                  | `c`                                            |
| Move foreground command to background | `b`                                            |
| Close inspector                       | `Esc`                                          |

Killing a running shell stops its process tree but keeps it in the list, with its output still readable. Clearing a completed, failed, or killed shell removes it from the list once you are done with it.

The inspector remembers which shell you were viewing: close it and reopen `/shell` and the same shell is selected, also when the list order changed. The selection lives in memory only, so a reloaded or resumed session opens on the first shell again.

In pi's fullscreen mode (the default since pi 1.0.0), the mouse works too: the wheel scrolls the output pane or moves the selection over the job list, and clicking a job selects it. Regular mode leaves the mouse to the terminal, so every action keeps its key.

Each pane has an automatically hidden scrollbar on its right edge when its content exceeds the viewport. Scrolling output reveals the output scrollbar; selecting a shell in an overflowing list reveals the list scrollbar. Each hides independently after one second without further interaction. The bars show the current position and visible proportion without covering text or changing wrapping.

Output follows the newest lines by default. Scrolling upward pauses that follow behavior so new output does not pull the viewport away from what you are reading. While paused, a `[ ↓ Back to bottom · End ]` label appears on the separator below the output; click it or press `End` to follow the newest lines again.

## Agent-facing tools

### `bash`

Foreground is the default. Use `{"command":"npm test","mode":"background","timeout":120,"label":"Tests"}` for independent work. The optional `timeout` is in seconds; the optional `label` identifies a background job in `/shell`. Unknown fields are errors, not aliases.

The foreground result and background completion notice preserve completed log lines, strip terminal escapes, and fold carriage-return redraws of the current line. They don't guess whether ordinary lines are progress, or replay cursor movement across earlier lines. Long logs keep the beginning and end and link to the raw log. A batch shares 2,000 lines and 50 KiB of output, separate from job status and log paths. Live updates and Codemode's structured results keep Pi's original data.

For successful foreground calls lasting at least 30 seconds, the model also sees Pi’s elapsed wall time in seconds. This is a timing note, not part of the command output or a deadline.

Jobs belong to the session. Closing it stops them, and `/tree` stops jobs outside the destination branch. An interactive agent can yield for a completion notice; an active goal requires an explicit wait. Use foreground for required work in one-shot runs, which can exit before a notice arrives.

When you move a foreground call to the background, its result tells the agent the shell ID and includes the output printed before the move. With the Lune theme on, the row reads `↗ moved to background · /shell`, and `[+] more` shows that output.

### `background_shell`

Use `{}` to list jobs or `{"jobs":[{"jobID":"call-123","includeOutput":true}]}` for a current terminal view. The companion tool lets the agent:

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

`@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, and `typebox` are supplied by the Pi host at runtime, so the package declares them as `peerDependencies` and never bundles them. They are repeated in `devDependencies` so local typecheck and tests resolve the same modules Pi injects.

The Dock contribution comes from `@lune_99/pi-lune-extensions-core/dock`. Core is a required runtime dependency, which npm installs with the package; no sibling checkout or local build is needed. The optional Dock host is separate: without a compatible host, the plugin keeps its independent status bar.

## License

MIT

Lune Dock can be toggled with `/dock`. Turning it off immediately restores this plugin's
independent status bar. The choice belongs to Lune Dock and is saved in
`~/.pi/agent/lune-settings/pi-dock.json` (following `PI_CODING_AGENT_DIR`; a project can
override it in `<project>/.pi/lune-settings/pi-dock.json`).
