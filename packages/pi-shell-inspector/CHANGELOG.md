# Changelog

## [Unreleased]

### Added

- **The agent sees elapsed time for successful foreground commands lasting at least 30 seconds.** It can check a time budget without running the command again. The transcript, command output and Codemode data stay unchanged.

### Changed

- **Shell results keep both ends of long logs.** Final replies fold terminal redraws without deleting earlier log lines. Background batches share a preview budget and point to full logs when text is omitted; live updates and Codemode data are unchanged.

### Fixed

- **Misspelled shell options no longer silently change execution.** Use `mode: "background"`, `timeout` in seconds, and `jobs` for inspection. Errors show the expected arguments, and the agent now knows when a background job will stop and how to recover from a timeout.

## [2.0.0] - 2026-12-25

### Added

- **Move a foreground command to the background.** Press `Cmd+B` (`super+b`) while a foreground `bash` call runs and it becomes a background shell. The process keeps running, the call answers at once with the output printed so far, and the shell's completion reaches the agent like any background shell. After a few seconds the move hint appears in the active Lune tool row and the dock, and `/shell` lists the running foreground commands at the top so `b` moves one. A `bash` call that a codemode script makes is never moved. The key and the delay are set in `~/.pi/agent/lune-settings/pi-shell-inspector.json` (`moveToBackgroundKey`, `moveHintDelaySeconds`). `Cmd+B` needs a terminal that sends it with the Kitty keyboard protocol.

### Changed

- **BREAKING:** **Pi 1.11.0 or newer.** The package accepted any Pi 1 before and is tested with this
  version. Update Pi first, or stay on Shell Inspector 1.4.0.
- **The Dock names the shell at work.** With one running shell, the shared Dock shows its label or
  command and its clock, such as `◓ Shell · npm test · 12s`, instead of `1 running`. Several still
  show as a count. The mark turns through the moon's phases, and the item leaves the Dock while
  there is nothing to show.
- **Aligned `/shell` inspector and Dock styling.** The inspector frame now uses rounded `╭─╮` /
  `╰─╯` corners with `borderMuted` inner dividers, neutral `userMessageBg` selection rows with
  ANSI-safe scrollbars, uppercase `OUTPUT` headers and tiered body-text/muted key hints. Running
  states render in `warning` with `◐` and killed states in `dim` with `○` across the inspector and
  standalone row, keeping active jobs visually distinct from killed ones and aligned with the Dock.
- **Background shells as Core Theme rows.** `bash` in background mode, `background_shell` and
  `kill_background_shell` register Lune tool presenters, so the theme draws them as staged tool rows
  with job metadata and screen output behind `[+] more`. Foreground `bash` keeps Pi's own
  `$ <command>` row, labels are stripped of terminal control sequences, and a failed background call
  keeps the theme's red error summary. Without the theme nothing changes. In the theme's
  `narrative` tool display, a shell's start, checks and settled notice share one row under its
  label, such as `● Ran 1 shell   npm test   exit 0 · 1m 1s`.

### Fixed

- **Results reach the agent after an interruption.** When a background shell ended while the agent worked, its result was lost if you then pressed Esc or edited queued messages. It now goes to the agent at the end of the current turn. After Esc it appears in the transcript without starting the agent, which reads it with your next message.

- **A result cannot take the place of what you type.** A result that started a run while Pi was still preparing your message made Pi reject that message, and its text was gone. The result now waits.

- **Characters split between two pieces of output.** Chinese, Japanese and Korean text and emoji could show as `�` in the output of a background shell, in the saved file and in what the agent reads. The output is now decoded as one stream.

- **A theme that fails to draw a result cannot end Pi.** The result keeps its plain look instead.

- **`/tree` keeps the shells of the branch it moves to.** Each background shell now records the assistant message that started it. After `/tree`, the shells that started on the new branch keep running and stay listed, and only the others are stopped. Nothing stops before the move is done, so cancelling the summary no longer kills every shell. Completion notices wait until the move ends and are dropped for stopped shells, so a shell that ends during the summary cannot start a turn on the branch being left.

- **Restored shells show their last known state.** Returning to a branch shows each listed shell with its newest record from the whole session, so a shell that finished on another branch shows as finished. A shell whose last record still says running, for example after a crash, now shows as killed instead of running with no process.

- **Agent kills no longer repeat in a notice.** A shell the agent stops with `kill_background_shell` now sends no settled-shell notice, because the tool result already reports the kill. The notice usually arrived while the next model request ran, so a final reply cost one more request only to read it. Kills from the `/shell` kill key, session shutdown and `/tree` still notify the agent.

## [1.4.0] - 2026-11-28

### Changed

- **Running shells first in `/shell`.** The job list puts running shells above settled ones, each in start order, so active work stays at the top. The selection now stays on its shell when a shell starts or settles, and reopening the inspector returns to the same shell instead of the same row.

- **Core 0.2 dependency.** Require `@lune_99/pi-lune-extensions-core@^0.2.1`. The earlier `^0.1.0` range excluded Core 0.2, so an installation kept Core 0.1.0 beside the newer Core that other Lune packages load.

## [1.3.0] - 2026-11-05

### Changed

- **Quieter idle Dock item.** All display levels show only `○ Shell` when no jobs are tracked, matching Agents without the `· idle` suffix. Job summaries, status markers and inspector behavior are unchanged.

- **Dock lines drop whole parts instead of cutting them.** A short Lune Dock cell leaves out the runtime, then the latest command, then the counts, with failures kept longest, then `Shell`, down to the marker alone, as the Agents item does. The row below the editor no longer cuts the running command at 20 columns: it shows the whole command or leaves it out, after the `/shell to open` hint.

- **The Dock failure marker clears by itself.** A failed or killed job turns the Lune Dock marker into a red `✕` for 10 seconds, or until you open the inspector. After that, a gray `●` shows while failed jobs are listed and nothing runs, so an item that holds only failures no longer stays red after you have seen it.

### Fixed

- **Package and changelog versions agree.** Resume the existing 1.x version sequence after the scoped npm package's 0.1.0 release. Pi can now record a version newer than the retained history, so old changelog entries stop appearing on every new session after upgrading.

- **Each session owns its background shells.** A Lune Subagents run that selected `background_shell` killed the main session's jobs and cleared its shell view, because Pi reuses the loaded module for sessions in the same working directory and the job table lived in that module. Each extension load now has its own shell manager, so a run or a second session cannot see, kill or clear another session's jobs.

## [0.1.0] - 2026-10-16

### Added

- **Optional Lune Dock integration.** When Lune Dock is active, shell state joins its single status row and Enter opens the existing inspector. Viewing the inspector acknowledges current failure reminders without changing job outcomes; without the host, the standalone dock remains available.
- **Notifications follow the Lune theme.** While Lune Core Theme is on, settled background shells render as its call tree, with killed jobs marked as cancelled. With the theme off or not installed, the existing band remains, and notifications already on screen switch with the theme.
- **Clickable themed notifications.** With the Lune theme on, a settled background-shell card opens
  from its `click to show more` hint or its hidden-output row and closes with another click, like
  a tool card. This needs a theme version that accepts the card key; older themes keep the
  `ctrl+o` toggle. When a job's output was too long to keep and went to a log file, its
  `click to view full output` row opens that complete log instead of the retained tail.

### Changed

- **Published Core dependency.** Require `@lune_99/pi-lune-extensions-core@^0.1.0` from npm instead of a sibling checkout. Core remains a mandatory runtime dependency for shared infrastructure and settings.

- **Dock protocol from Core.** Use `createDockContribution` and its types from
  `@lune_99/pi-lune-extensions-core/dock` to join the optional shared Dock. Core supplies the
  scoped registry and contributor lifecycle.

- **BREAKING: Lune Protocol v1 Draft 3 snapshots.** Publish plugin-styled, single-line base/detail/full Components instead of business summary fields. Idle providers stay registered; Dock owns density, visibility and order, while Enter opens the existing plugin UI. Update the host and both plugins together.

- **Simplified Dock integration.** The shared contributor adapter owns registration,
  session UI cleanup, and host-presence switching. The existing independent status bar is
  restored immediately when Lune Dock is disabled through `/dock` or is absent.

## [1.2.0] - 2026-10-05

### Added

- **Auto-hiding scrollbars in `/shell`.** Overflowing output and shell lists now show themed
  scrollbars during scrolling or shell selection, hiding independently after one second of inactivity.
  The bars reflect each viewport without covering text or changing the pause-and-follow behavior.
- **The `/shell` inspector remembers the selected shell.** Closing the overlay and reopening `/shell`
  resumes on the shell that was selected last instead of jumping back to the first entry. The
  position is memory-only view state: it is not written to the session snapshot, and clearing the
  shell list (new session, shutdown, tree navigation) resets it to the first shell.

### Changed

- **Background shell notifications now appear in the transcript.** A settled shell - or one batch of
  them - draws a tool-result band under the command that started it: a status header, one row per
  job with its command, outcome and runtime, and the tail of its output, which `ctrl+o` expands to
  the full text. The agent-facing message is unchanged, and the box reads the output from that same
  message instead of storing a second copy; job ids stay in the message, not in the row, because
  only the agent needs them.

### Fixed

- **Inspector output wraps instead of truncating long lines.** The detail pane reflows output to its
  width, preserving long lines and wide characters without ellipses. Scrolling moves through the
  wrapped rows, so content taller than the pane remains readable with the existing controls.
- **`/shell` no longer lags while scrolling.** Every repaint re-read and re-wrapped the whole
  scrollback, so a wheel tick over a 2000-line output cost ~18ms and a one-second refresh or
  streaming burst ~9–11ms. Wrapped rows are now cached per screen revision and width, and a pane
  that follows the newest output wraps only its last rows, which brings those frames to ~0.2–1.2ms.
  `ShellManager` gains `getScreenRevision(id)` for readers that cache what they derive from a screen.

- **A flooding background shell no longer crashes the host.** Output that arrived faster than the
  screen emulator parsed it (`yes`, a verbose build) piled up until xterm threw
  `write data discarded` from the stream handler, which exited pi. Output is now fed to the
  emulator with flow control that drops the oldest unparsed output, so the screen still ends with
  the newest; the retained text and the spill file are unaffected.

### Refactored

- **Split `shell-inspector.ts` into `src/shell/inspector/`.** The 830-line component is now a
  ~440-line orchestrator for input, selection and timers, with layout, frame, panes, scrollbars,
  footer notice, output rows and the output viewport in their own modules. Rendering and key
  behavior are unchanged.

## [1.1.0] - 2026-10-02

### Added

- **Agent kill tool.** `kill_background_shell` stops one managed background shell by its job ID,
  aborting the shell's process tree through the same manager primitive as `/shell`'s `x` key so the
  agent never needs a pid. A killed shell stays listed as `killed`, with its output still readable
  through `background_shell` and `/shell`, until it is explicitly cleared.
- **Shell labels.** Background `bash` calls accept an optional `label`: a short human-readable
  name that `/shell` shows in the job list instead of the command, since the left pane is too
  narrow to show most commands. Labels are trimmed, blank ones are ignored, and they survive
  session restore.
- **Inspector clear key.** Pressing `c` in `/shell` removes the selected shell when it has settled
  (`completed`, `failed` or `killed`) and refuses a running one without touching its process. The
  footer answers either outcome with a short-lived notice that replaces the key hints, and the
  persistent hints now advertise `c to clear`.
- **Mouse support in `/shell`.** In pi's fullscreen mode, the wheel scrolls the output pane (with the
  same pause-and-follow behavior as the scroll keys) or moves the selection over the job list, and a
  left click selects a job. Presses elsewhere are left to pi's text selection, and regular mode keeps
  the keyboard-only controls.
- **Back-to-bottom label.** While the output is paused, the separator under the panes shows a
  clickable `[ ↓ Back to bottom · End ]` label that resumes following the newest output.

### Changed

- **BREAKING:** **Background `bash` results are structured in codemode.** A background call now
  resolves to `{ background, command, shell_job_id }` instead of a string, so a script reads the job
  id as a field instead of parsing the text; scripts that treated the background result as text must
  switch to `shell_job_id`. Foreground results keep the built-in
  `{ output, truncated, exit_code, wall_time_seconds }` shape.
- **BREAKING:** **The pi peer requirements are explicit.** `@earendil-works/pi-coding-agent` and
  `@earendil-works/pi-tui` are declared as `>=1.0.0` instead of `*`, so a pre-1.0 pi installation
  fails the install instead of loading against an unsupported API; upgrade pi to 1.0.0 or newer.
- **`/shell` opens on an empty job list.** The inspector renders an empty frame instead of doing
  nothing when there are no shell jobs, and clearing the last entry keeps that frame on screen
  rather than closing the overlay.
- **Background shell notifications are batched and failure-tolerant.** Terminal job events now
  accumulate into one steering message per batch, with `details.jobs[]` replacing the single
  `shellJobId`, and a failed delivery keeps a per-notification budget of two retries through the
  normal batching scheduler instead of crashing Pi with an unhandled rejection. Exhausted
  notifications are reported through the session UI (stderr when headless) and dropped without
  blocking later ones.

## [1.0.3] - 2026-09-28

### Fixed

- **Command previews are normalized in `/shell` too.** The inspector renders job commands through the same
  formatter as the dock (`src/shell/shell-command.ts`), so terminal sequences, carriage returns, newlines,
  tabs and repeated spaces can no longer break the job list or the selected-job header.

## [1.0.2] - 2026-09-26

### Added

- **Inspector kill key.** Pressing `x` in `/shell` stops the selected running shell: its process
  tree is aborted and the agent receives exactly one steering notification carrying the shell id,
  command, kill reason and the output collected so far.

### Changed

- **Display-width command truncation.** The dock measures the command in terminal columns instead
  of UTF-16 code units, so CJK and emoji commands are cut at a text-element boundary and the `…`
  marker stays inside the 20-column budget.
- **Status-colored dock summary.** Running, completed, failed and killed segments now carry their
  own colors with dim separators, and mixed job lists render per-status counts.

### Fixed

- **Lifecycle kills no longer notify.** Leaving a branch (`session_before_tree`) stops running
  shells and persists them as `killed` without sending a background-shell notification or
  triggering an agent turn; `session_tree` restores that state.
- **Listener failures are isolated.** A throwing `ShellManager` subscriber no longer prevents later
  subscribers from receiving the event, nor makes `startJob()` / `appendOutput()` / `settleJob()`
  fail after the mutation was applied.
- **Control bytes can no longer break the dock.** Commands are stripped of terminal sequences and
  have carriage returns, newlines and tabs collapsed before truncation, so the dock stays one line.
- **Notification delivery matches pi's API.** The notifier calls `pi.sendMessage()` synchronously
  (it returns `void`, and pi owns delivery errors), so a synchronous throw from a stale extension
  API can no longer roll back the settled job state or escape as an unhandled rejection.

## [1.0.1] - 2026-09-25

### Changed

- README leads with npm installation and badges, and the preview image uses an absolute URL.

## [1.0.0] - 2026-09-25

### Added

- Initial release: background `bash` mode with a shared shell manager, the one-line shell dock, the
  `/shell` inspector with output scrolling, the `background_shell` status/output tool, bounded
  output retention with full-output spill files, terminal-screen rendering of streamed output, and
  persistence/restore of shell state across session lifecycle events.

[Unreleased]: https://github.com/Nouvelle-Lune/lune-pi/compare/pi-shell-inspector/v2.0.0...HEAD
[2.0.0]: https://github.com/Nouvelle-Lune/lune-pi/releases/tag/pi-shell-inspector/v2.0.0
[1.4.0]: https://github.com/Nouvelle-Lune/lune-pi/releases/tag/pi-shell-inspector/v1.4.0
[1.3.0]: https://github.com/Nouvelle-Lune/lune-pi/releases/tag/pi-shell-inspector/v1.3.0
[0.1.0]: https://www.npmjs.com/package/@lune_99/pi-shell-inspector/v/0.1.0
[1.1.0]: https://github.com/Nouvelle-Lune/lune-shell-inspector/compare/v1.0.3...v1.1.0
[1.0.3]: https://github.com/Nouvelle-Lune/lune-shell-inspector/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/Nouvelle-Lune/lune-shell-inspector/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/Nouvelle-Lune/lune-shell-inspector/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Nouvelle-Lune/lune-shell-inspector/releases/tag/v1.0.0
