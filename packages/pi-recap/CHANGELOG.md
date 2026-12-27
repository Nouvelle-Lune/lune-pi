# Changelog

All notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Changed

- **Pi loads Recap from its sources.** Like the other packages, it needs no build in a checkout
  before Pi picks up a change.

## [0.3.0] - 2026-12-25

### Added

- **Maximum recap lines.** A new Recap setting limits the rows the recap uses above the editor, from
  1 to 10 (default 3), in the composer banner and the standalone row. A longer recap ends with `…`.
  Changing it redraws the shown recap without a new request.

### Changed

- **BREAKING:** **Pi 1.11.0 or newer.** The package is tested with this version. Update Pi first, or stay
  on Recap 0.2.0.
- **Shorter recaps.** The recap limit drops from 400 to 200 characters, so a full recap fits the
  default three rows at 80 columns.

- **Readable `RECAP` widget styling.** The above-editor reminder now renders its moon marker and
  separator in `dim` with an uppercase `RECAP` label and summary body in `muted`, improving
  readability without competing with active transcript content.
- **Recap as the composer banner.** With Lune Core Theme's composer frame active, the recap renders
  as its raised `☾ RECAP` strip above the editor instead of a standalone text row. Without the theme,
  or when the banner itself fails, the recap keeps its existing single-line form.

### Fixed

- **Recap loads when installed from npm.** Version 0.2.0 used a module that Pi does not provide to
  installed extensions, so Pi ended at startup with
  `Cannot find module '@earendil-works/pi-ai/api/simple-options'`.

## [0.2.0] - 2026-11-28

### Added

- **Configurable silent retries.** Maximum retries defaults to three retries after the initial request for temporary errors identified by Pi. Set it to zero to disable retries; intermediate failures stay silent, and only the final failure warns. Incomplete responses and other non-retryable failures still stop immediately.
- **Configurable automatic recap delay.** Set the wait after the agent settles in the Recap settings. It defaults to 180 seconds.

### Changed

- **Core 0.2 dependency.** Require `@lune_99/pi-lune-extensions-core@^0.2.1`. The earlier `^0.1.0` range excluded Core 0.2, so an installation kept Core 0.1.0 beside the newer Core that other Lune packages load.

### Fixed

- **Recap after reload.** A saved recap that matches the restored session shows
  again as soon as `/reload` or a session restart finishes, instead of waiting
  for the terminal to lose and regain focus. With automatic recap off, only a
  recap that was already shown returns. Showing a recap again no longer
  appends another session entry.
- **Pi package discovery.** Add the `pi-package`, `pi`, and `pi-coding-agent` npm keywords. The discovery keyword makes the package eligible for the official Pi package gallery once published.
- **Final failure diagnostics.** Save the actual attempt count, failure time and bounded protocol metadata only after generation ends. Raw provider errors and response content are not persisted, and cancelled or stale requests neither warn nor write failure records.
- **Automatic recap timing after session restore.** If the latest round has no settle marker, start the delay from its final assistant reply. This prevents an older round from triggering a recap early.
- **Cut-off recaps with reasoning models.** When thinking is on, the output limit now adds Pi's thinking budget for that level to the 1024-token answer room, capped by the model's own limit. Before, reasoning could use the whole 1024 tokens on OpenAI-compatible providers and fail with "Recap length: generation did not complete". This also affects models that cannot turn thinking off, where Recap's "off" becomes the lowest supported level.

## [0.1.0] - 2026-10-16

### Added

- **Independent Recap package.** Native Pi lifecycle, commands, business runtime,
  Settings/Panel definitions, tests and offline PTY fixtures move from Core.
  Load this extension explicitly to retain `/recap`.
- **Public Core composition.** Configuration uses `bindSettings`, the Panel uses
  `registerSettingsPanel` and `modelChoices`, and local resources use
  `ResourceScope`; no managed framework or private Core import is required.
- **Visual README.** Introduce the extension with feature highlights, npm installation steps and previews rendered from its real TUI components. Regenerate the SVG and PNG assets with `npm run docs:images`.

### Changed

- **Published Core dependency.** Require `@lune_99/pi-lune-core@^0.1.0` from npm instead of a sibling checkout. Core remains a mandatory runtime dependency for shared infrastructure and settings.

- **Tighter recap prompt.** Recap leads with the active goal, concrete progress
  and the current blocker or limitation, adds at most one supported next step,
  follows the latest correction, and treats a tool-status entry as that
  operation's reported outcome rather than task completion.
- **Stable existing data.** The Settings namespace remains `lune-core.recap`,
  Panel ID remains `recap`, and session metadata remains `lune-core.recap.v1`.
  Package extraction requires no configuration or session-data migration.
- **Substantial-work eligibility.** Automatic recap is measured on the latest
  completed round instead of three completed rounds and requires real work:
  five tool results or sixty seconds from the prompt to the final reply. A
  trivial completed round waits for a substantial one, and an aborted round is
  skipped so the preceding completed round decides.

### Fixed

- **Cached recap redisplay.** Track the mounted widget per runtime instead of
  using persisted display history to suppress it. Cached recaps can reappear
  after reload, branch restoration, or equivalent effective settings changes
  without another model request; active prompts still defer display.
- **Delay re-arming.** The idle-delay timer re-evaluates its conditions when it
  fires, so a timer that fires a moment before the wall clock reaches the
  deadline re-arms instead of dropping the recap.
