# Changelog

## [Unreleased]

### Changed

- **Less work per frame.** The info row, the model and the extension statuses are drawn again only
  when something they show changes. Modules are still drawn on every frame.

## [0.3.0] - 2026-12-25

### Added

- **Radius billing beside the session cost.** The dock shows `(sub)` for membership credits
  or `(payg)` for pay-as-you-go credits when the latest successful response reports the
  selected model's credit pool.

### Changed

- **BREAKING:** **Pi 1.11.0 or newer.** The dock is tested with this version. Update Pi first, or stay on
  Dock 0.2.0.
- **Idle modules step aside.** A module with nothing to tell, such as Ask without a question, stays
  out of the row until something happens or you press Down to focus the dock. Focus starts on a
  module that has something to show.
- **Running modules keep moving.** The dock redraws once a second while a module works, so its moon
  turns and its clock counts. It rests again when the work ends.
- **Modules keep their full text while it fits.** The width is shared out evenly only when the
  modules do not fit side by side, so a short neighbor no longer cuts a longer one.
- **Token speed measures decoding only.** `tok/s` now counts the output tokens after the first one
  over the time from the first streamed content to the end of the response, so the wait for the
  first token no longer lowers it. Reasoning a provider never streams is left out with that wait.
  Responses that end in an error or are aborted, responses without streamed content, and decode
  windows under 100 ms no longer produce a rate; the last measured value stays instead.
- **Unified Lunar Console deck with Core Theme.** When Lune Core Theme's rounded composer frame is
  active and Dock uses the `ruled` or `boxed` style, Dock attaches directly below the editor as one
  continuous rounded frame (`├...┤`, `│...│`, `╰...╯`) with workspace and compact usage telemetry
  embedded into the closing border, removing duplicate horizontal rules. Standalone styles and
  `compact`/`minimal`/`classic` keep their existing layouts unchanged.
- **The Lune design language in the dock.** Key hints show their keys in body text without
  a background, with the action in muted text. The provider and `(auto)` are dim and the branch is
  body text, so blue stays on the focus pointer and the live token speed. Selected modules highlight
  on the neutral `userMessageBg` surface, cell and info-row dividers use `borderMuted`, and inline
  separators use `·` consistently across the model, speed and workspace segments.
- **Extension statuses drop whole.** A status that does not fit is dropped from the end of the
  status row, and a dim `+N` counts the hidden ones, instead of a status cut off with `…`.
- **Telemetry tray on the palette's raised surface.** The attached deck's tray now paints with Lune
  Core Theme's `surfaceRaised` token when the theme is loaded, so it follows every palette, and keeps
  Pi's `userMessageBg` otherwise. The focus pill and the status markers are unchanged.
- **Faster redraws in long sessions.** The dock reuses usage totals and context estimates
  while the session, branch, entry count and selected model stay the same.

### Fixed

- **`(auto)` follows the setting.** The dock looked only once per session whether auto-compaction is on,
  so the mark stayed wrong after a change in `/settings`.

## [0.2.0] - 2026-11-28

### Added

- **Response token speed beside the model.** A `tok/s` segment shows the latest measured response's output tokens divided by Pi's measured response duration, dimmed after completion. Only positive, finite measurements are used; no live rate is estimated. Narrow terminals hide the entire segment before truncating the model, without changing the statistics row.

### Changed

- **The info row keeps every statistic in place.** Each statistic keeps its own columns whether or
  not it has data, so bars and labels no longer move when tokens, cache or cost first arrive, and
  the divider before the dock row's model follows the info row's bars. Cache writes have their own
  slot on the far left, so providers that never report them leave only blank space there. All
  statistics now need 120 columns instead of 117.
- **The info row keeps the cache hit rate the longest.** Tokens and cost now give way before
  `CH`, so a shrinking row keeps the hit rate beside context use and `(auto)` once cost is gone.
  The drop order is cache writes, cache reads, tokens, cost, hit rate and `(auto)`; the hit-rate
  slot survives down to 80 columns instead of 104, and cost down to 90 instead of 79.
- **The speed segment uses the thinking level's bullet.** `model • max • 48.2 tok/s` replaces the
  mixed `·` and `•` separators in the model segment.
- **Clearer Dock selection.** The focus arrow sits beside the selected module, with a
  background that preserves plugin status colors. Modules keep their original spacing, content
  width and shortcut behavior.
- **The directory gives way before statistics.** A narrowing info row first shortens the
  working directory to its project folder (`…/project`) and keeps the git branch, then drops
  whole statistic slots; the session name and the project folder go before the branch. The row
  reserves at most 40 columns for the folder and branch, so at 97 columns it keeps cache reads,
  hit rate, tokens and cost instead of only context use and `(auto)`.
- **Core 0.2 dependency.** Require `@lune_99/pi-lune-extensions-core@^0.2.1`. The earlier
  `^0.1.0` range excluded Core 0.2, so an installation kept Core 0.1.0 beside the newer Core
  that other Lune packages load.

### Fixed

- **Right-aligned, persistent response speed.** The model and speed reach the dock's right edge without moving the statistics grid, with single spaces between thinking level, speed and unit. Hide the speed segment until a reliable measurement exists, then retain the last value through new responses, missing measurements and cancellation.

## [0.1.0] - 2026-10-16

### Added

- **Persistent Dock settings.** `/dock` controls on/off, base/detail/full density, plugin visibility
  and numeric order. Changes apply immediately, restore independent plugin status bars when off,
  and persist across Pi restarts.

- **Unified one-line Lune dock.** Shell Inspector and Ask Question share one below-editor
  row with plugin-owned presentations, keyboard selection and direct panel opening.
  Closing a panel restores dock focus, and disabling the host restores each independent dock.
- **Shared scoped Dock protocol.** Contributors share a registry across installed Core copies,
  with explicit registration and host ownership lifetimes for session changes and reloads.
- **Plugin-owned single-line presentations.** Base/detail/full Components provide increasing
  horizontal information density. Plugins own content, markers and theme styling.
- **Focus marks and key hints.** Focus marks the selected item with `❯` and draws
  `←→ select · enter open · esc back` on the rule under the cells, shortened as the terminal
  narrows, while Home and End jump to the first and last module. Selecting an item never moves
  its neighbors.
- **A steady scrolling window.** A row too wide for its terminal keeps its window and moves it
  only when the selection would leave it, counting the items outside each edge (`‹2` before,
  `3›` after). The window lives on the controller, so it survives Pi recreating the widget component.
- **Model, directory and usage rows.** The dock shows `(provider) model • thinking` beside the
  cells and the working directory, git branch and token, cache, cost and context statistics
  beneath them, all read through Pi's extension API. Each statistic has a fixed-width slot, so
  changing numbers never shift their neighbours, and a slot or counter with no data yet is not
  drawn. Narrow terminals drop whole slots by terminal width alone, then shorten the directory
  from the left.
- **Selectable dock styles.** `ruled`, `boxed`, `compact`, `minimal` and `classic` frame the same
  rows differently, and switches hide the model, directory or usage. The panel previews the
  candidate style, focused, before it is saved.
- **Settings through Pi Lune Core.** Dock settings are a typed Core namespace (`lune-dock`) with
  global and project scopes, and `/dock` opens its section of Core's settings panel.
- **Visual README.** Introduce the extension with feature highlights, npm installation steps and previews rendered from its real TUI components. Regenerate the SVG and PNG assets with `npm run docs:images`; Dock previews use Claude Opus 5.5 as their fixed model example.

### Fixed

- **Running shells use a yellow marker.** Shell Inspector owns its running, completed and
  failed presentation colors.
- **Returning to the editor with Up does not recall history.** The dock consumes Up after
  restoring editor focus, so the same key cannot also select the previous submitted input.
- **Releasing a key no longer abandons dock Focus.** A terminal key-release event is ignored
  instead of falling through to the editor handoff branch, which treated it as typing.

### Changed

- **Context use reads `used/window · share`.** The cell shows the tokens in use over the window, then
  the share (`209k/272k · 76.8%`), instead of the share over the window. It is 7 columns wider, so
  narrow terminals now drop the cache, hit-rate, token and cost slots a little earlier.

- **Published Core dependency.** Require `@lune_99/pi-lune-core@^0.1.0` from npm instead of a sibling checkout. Core remains a mandatory runtime dependency for shared infrastructure and settings.

- **BREAKING: settings moved to Pi Lune Core.** The `contributions` map and
  `lune-extensions-settings/lune-dock-settings.json` are replaced by `hidden` and `order` in
  `<agentDir>/lune-settings/lune-dock.json`. The old file is not imported: the Dock has never
  been released. The package now needs `@lune_99/pi-lune-core`, `typebox` and
  `@earendil-works/pi-coding-agent` / `pi-tui` 1.0.4 or newer.

- **The dock replaces Pi's built-in footer.** It carries the footer's model, directory and usage
  information itself, and extension statuses set with `ctx.ui.setStatus()` follow on their own row.
  The `classic` style or turning the dock off keeps or restores Pi's footer. Pi allows one custom
  footer, so another extension installing its own replaces the dock's.

- **Dock protocol from Core.** The host uses `@lune_99/pi-lune-core/dock` and
  `/dock/host` for shared contribution registration and host ownership.

- **BREAKING: Lune Protocol v1 Draft 3.** `LuneDockSnapshot` contains required base and optional
  detail/full Components, each rendering exactly one line. Providers expose getSnapshot,
  subscribe and activate; full remains separate from plugin interaction. Remove DockItem,
  status/color/count fields and plugin ordering. Migrate the host and both plugins together;
  the lifecycle adapter now accepts getSnapshot(ctx) and activate(ctx).
- **Snapshot lifecycle.** Complete updates atomically replace all levels, hidden providers keep
  publishing, and invalidation reaches every current Component. Settings persist placement only;
  presentation snapshots remain ephemeral.
- **Cells are separated by a dim vertical bar.** Contributions in one row are joined with ` │ `
  instead of blank padding, so module boundaries stay readable in a wide row.
- **Document dock rendering rules.** Explain how the 12-column estimate limits visible
  cells and how scrolling keeps the selected item in view.
