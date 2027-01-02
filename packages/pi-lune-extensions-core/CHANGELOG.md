# Changelog

All notable changes are documented here using
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Added

- **Compacted messages can stay in the chat.** Pi takes the messages that a compaction replaced off
  the screen. Turn on **Show compacted messages** in `/lune-core-settings` under **Core** to keep
  them, with each summary at the point of its compaction. The model still gets only the summary. It
  is off by default. See [the guide](README.md#compacted-messages).
- **`Cmd+Enter` or `Alt+M` sends a message now.** While the agent works, Pi only queues what you send.
  The new keys send it with the messages you queued before, without waiting for tools: a running tool is
  stopped, and a reply is completed first but its tools are skipped, so no thinking is wasted. Press
  again to stop the reply too. Choose other keys with **Send now keys** in `/lune-core-settings` under
  **Core**. See [the guide](README.md#send-now).
- **Extensions can show work before a compaction on the input box.** `publishCompactionProgress` from
  `/theme` takes a label, a count and a remark, which Core Theme draws on the top edge of the input
  box. A theme that does so sets `drawsCompaction` on its frame, and reads the progress with
  `compactionProgress` from `/theme/host`. See
  [the guide](docs/theme.md#work-before-a-compaction).

### Changed

- **Pi loads Core from its sources.** The compiled modules stay for Node, type checks and tests. In a
  checkout, Pi no longer needs a build, nor loads a second copy of itself and TypeBox at every start,
  which took about 200 ms and 60 MB. Installs from npm did not have that copy.
- **The Core README lists the Lune packages built on Core.** Core Theme, Dock, Ask Question, Shell
  Inspector, Subagent, Goal, Recap and Compaction appear with what each adds and how to install them.
  The mentions example now uses an English session title instead of Chinese text. See
  [Lune packages built on Core](README.md#lune-packages-built-on-core).

## [0.3.0] - 2026-12-25

### Added

- **Antigravity sessions in `@` and `@@`.** Core now lists conversations of the Antigravity CLI
  (`agy`) and the Antigravity IDE next to Pi, Codex and Claude Code sessions, tagged `[agy]`.
  Picking one inserts `@agy:<id>`, which becomes a filtered reference copy on send, like the
  other sources. Titles and projects come from the `conversation_summaries.db` in
  `~/.gemini/antigravity-cli` and `~/.gemini/antigravity`; subagent conversations and steps
  replaced by a rewind are left out.
- **Dock items tell their state.** `LuneDockSnapshot` has an optional `state`: a host may leave an
  `idle` item out, and redraws a `running` one every `DOCK_TICK_MS`. `dockMoon()` gives running
  items one shared mark that turns with each redraw.
- **Messages to the agent that do not get lost.** The new `/delivery` entry has `MessageDelivery`,
  which hands an extension's message to Pi only when Pi can store it in the session. With
  `pi.sendMessage()` alone, a message to a working agent is gone when you press Esc or edit queued
  messages. `StartGate` finds the moment to start a run without losing what you just typed. See
  [the guide](docs/delivery.md).
- **The look of the Lune theme for other extensions.** With the new `/theme` entry, an extension's
  messages, notices, tool rows and input-box labels follow Lune Core Theme while you have it on, and
  keep their own look otherwise, also when the theme fails to draw them. A theme uses `/theme/host`. The
  global names behind it are the ones that Core Theme and the other packages used before, so older
  versions of them still take part. See [the guide](docs/theme.md).

- **Settings turn like a wheel.** While Lune Core Theme uses its `narrative` tool display, the
  selected setting in `/lune-core-settings` keeps its place and the others turn past it, quieter the
  further away they are. Choices turn the same way beside the name of their setting, `•` marks what
  you changed, and the preview and description stand beside the wheel. Keys are the same, and other
  displays keep the plain look. See [the guide](docs/panel.md#the-wheel).
- **Color swatches for choices.** A choice can carry `swatch`, the colors that tell it best, and the
  wheel shows them beside its label.
- **Records can report on subjects.** `LuneRecord` accepts the same `subjects` as tool headings, so
  a non-tool message such as an answered question can settle the call that named the same subject.

### Changed

- **BREAKING:** **Pi 1.11.0 or newer.** The optional Pi peers now ask for `^1.11.0`, the version that
  Core is tested with, instead of `^1.0.4`. Update Pi first, or stay on Core 0.2.1.
- **`@@` searches by keywords.** Type keywords after `@@`, separated by spaces, to find the
  sessions that hold all of them in their title, project, source or message text. Matches are
  ranked with BM25 instead of newest first: a whole word counts more than a longer word that a
  keyword starts, and sessions with the keywords in their title, project or source come first.
  A keyword now matches from the start of a word, so `@@cap` no longer finds `recap`. Camel-case
  words are also found by their parts, and Chinese and Japanese text by pairs of characters. A
  space continues the keywords while the list is open. When no session has every keyword, `@@`
  lists those with the most, if that is at least half, so one misremembered word no longer empties
  the list.
- **`@` and `@@` rows tell sessions apart.** After the title, a row shows your newest request, or
  the matching text when an `@@` keyword is only in the messages. Unnamed sessions are titled by
  what you wrote, not by the image path, reference copy or skill text in front of it.
- **All sessions are searched in full.** The session index moved from a JSON file to the SQLite
  database `<agentDir>/lune-cache/session-index.db`. Pi no longer loads and rewrites the whole
  index, so the old limits of 4 MB and 8,000 characters per session, which hid older sessions and
  the later part of long ones, are gone. The first start after the update reads every session file
  again, which can take several seconds, and removes the old file. Pi must run on Node.js.
- **BREAKING:** **Session cache size** now bounds the message text that `@@` can search (default
  256 MB, up to 4096), and **Session text limit** is gone. Beyond the size, the oldest sessions
  stay listed and are found by title, project and source. A size you saved before is reset to the
  default, because it was chosen for the old file; set it again under **Core › Mention** if you
  want another one.
- **Neutral styling in `/lune-core-settings`.** Panel rules and split dividers use `borderMuted`,
  titles, active tabs and selected labels use bold body text while keeping `accent` on the focus
  prefix, and preview headers use uppercase muted labels (`PREVIEW` / `PREVIEW · UNSAVED`). Footer
  key hints pair body-text keys with muted actions and drop to shorter tiers on narrow terminals.

### Fixed

- **Malformed session files no longer break shutdown on Node.js 24.** Reading a Pi session now
  closes its file before returning, so stopping Pi right after discarding one no longer raises an
  uncaught abort error.
- **Stopping Pi during a session scan no longer risks a crash if a file disappears.** The scan
  waits for each file to close and reports file errors through the session list while Pi is running.
- **`@@` finds what was said before a compaction.** Claude Code, Codex and Antigravity sessions
  were searchable only from their last compaction on; now the whole conversation is. The reference
  copy that a mention sends still holds the compacted conversation.
- **Session references open correctly in Pi 1.11.** Core now sends the transcript’s absolute
  path without a leading `@`, which Pi’s file tools treat as part of the filename. The
  `@` and `@@` completion shortcuts are unchanged.
- **File completion continues inside folders starting with `@`.** After choosing a folder such
  as `@types/`, keep typing to complete its files. Typing `@@feat/x` still searches sessions.

## [0.2.1] - 2026-11-28

### Changed

- **Session mentions use configurable cache limits.** Core keeps the newest Pi, Codex and
  Claude Code sessions that fit in its shared, owner-only index at
  `<agentDir>/lune-cache/session-index.json`, defaulting to 4 MB. Each session keeps the
  first 8,000 characters of its first message and searchable text by default; sessions beyond
  the size budget are neither listed nor accepted as references. Configure **Session cache size**
  (1 to 64 MB) and **Session text limit** (a positive integer) under `/lune-core-settings` ›
  **Core › Mention**; both are global and apply at the next list load. Existing cache-size
  overrides are preserved; changing the text limit rereads the source files to restore or trim
  searchable text.
- **Faster session lists.** Core reads Pi, Codex and Claude Code sessions through its
  index and reads a session file again only when its inode, size or modification time
  changed, so a later session start loads the list in tens of milliseconds instead of
  reading every session file.

### Fixed

- **`@@` lists sessions on the first try.** Typing `@@` before the session list had loaded
  showed nothing until you typed it again. `@@` now waits for the first load, and the next
  keystroke ends the wait; a plain `@` still shows file matches at once.

## [0.2.0] - 2026-10-28

### Added

- **Codex and Claude Code session mentions.** Both tools' local main sessions now appear
  alongside Pi sessions in the same `@` and `@@` lists, with `[pi]`, `[codex]` and `[claude]`
  source labels padded to one width, and source-specific reference tokens. References preserve
  an exact JSONL copy and filter the active conversation into Markdown; Codex archives and
  both tools' subagents are excluded. Existing catalog, search and reference caches are
  reused, with unchanged external files parsed only once.
  External parser errors are skipped silently so valid sessions and prompt submission remain
  usable; Core Log integration is marked for follow-up.
- **Secondary menus in the Panel.** `defineSettingsPanel({ menus })` adds rows that open a
  nested page of fields, listed after the declared fields; custom hosts build such rows with
  `createSettingsMenuField`. Menus nest, Esc goes back one level and the title shows the path.
  A menu is built again on every refresh, so its fields can read and write data outside
  Settings, such as files. A declared field with `inMenu` moves onto a menu page instead; see
  the [Panel guide](docs/panel.md#secondary-menus).
- **Arrow keys switch settings tabs.** In the main list, Right and Left move to the next
  and previous section, like Tab and Shift+Tab. Text inputs, choice lists and custom
  editors still receive the arrows while they are open.
- **`@` session mentions.** The `@` list in the editor starts with up to three local
  sessions from every project (`[pi]` rows with age, project and title); files whose
  name contains the query stay above them, and file matches are Pi's own. `@@` lists only
  sessions, searching every local session by title, project, id and message text. When you
  send, each `@session:<id>` becomes an `@` reference to a filtered copy under
  `<os.tmpdir()>/pi-lune-session-refs/`, so the agent reads it only when it needs it. The copy
  comes from Pi's `SessionManager.inMemory()` and `buildSessionProjection()` (active branch,
  compaction summary, context edits) and keeps only user prompts, assistant text and the
  compaction summary. The list comes from `SessionManager.listAll()`, reloads in the
  background at most once a minute, and typing never waits for it. An unknown or ambiguous id
  stops the prompt and puts your text back in the editor.

### Changed

- **Release metadata and README badges.** Prepare version 0.2.0 for consumers of the new Panel menu API, including Lune Subagent. Add npm version, weekly download and license badges to match the other package READMEs.
- **Session mention copies use the system temporary directory.** Store filtered transcripts
  under `<os.tmpdir()>/pi-lune-session-refs/` so the operating system can reclaim them according
  to its temporary-file policy. Existing copies under `<agentDir>/tmp/session-refs/` can be
  removed manually once their old references are no longer needed.

### Fixed

- **Session mentions expose copies only.** The Markdown reference now points to a complete
  JSONL copy beside it in the system temporary directory, so editing that file cannot modify
  the original session. Projection runs in memory, preserving both files even when Pi upgrades
  an older session format; missing copies are recreated on the next mention.
- **Session scans cannot notify a retired context.** Late scan failures after reload, session
  replacement or shutdown no longer crash Pi by accessing the previous session's UI.
  Errors from the active session remain visible.

## [0.1.0] - 2026-10-16

> **⚠️ Breaking:** Replace managed extension wrappers with native Pi factories,
> `bindSettings` and `registerSettingsPanel`. Split Panel metadata out of
> `defineSettings`; import model controls from `/panel`, explicit leases from
> `/settings/advanced`, custom section adapters from `/panel/host`, and
> `openSettingsPanel` from `/panel/tui`.
> Runtime, Models and `/tui/settings` entries are removed without compatibility aliases.
> Load business extensions separately.
> Update related dependencies together and restart Pi to replace the old shared registries.
>
> **⚠️ Breaking: API changes.** `acquireSettings` and custom backend factories require
> `projectTrusted`. `SettingsSection` and `SettingsPanelField` implementations for
> custom hosts must declare `scopes`. The Core Host protocol is now 2, so every Core copy
> loaded in one Pi process must be updated together.

### Added

- **Grouped, conditional and custom-edited Panel fields.** `group` lists fields under a
  heading, `visible` hides a field (keeping its stored value), and `disabled` returns the
  reason a field cannot be changed right now. `customEditor` renders your own pi-tui
  component in the panel and saves through `submit`, validated at the scope fixed when it
  opened. Custom section hosts gain the matching optional `SettingsPanelField` members;
  see the [Panel guide](docs/panel.md) and [recipes](docs/recipes.md).
- **Independent Settings and Panel definitions.** Immutable declarations separate
  persistence from presentation. Typed nested paths, dynamic/multiple choices and
  previews remain available without forcing Settings consumers to load a Panel.
- **Settings lifetime binding.** `bindSettings` owns configuration readiness and
  native session retirement; business callbacks still use Pi directly. Views expose
  lifetime signals, and late acquisition is cleaned rather than published.
- **Local resource ownership.** `ResourceScope` provides reverse-order, idempotent
  cleanup and aggregates failures without depending on Settings, UI or Pi.
- **Core settings placeholder.** Core's Pi entry registers an empty `Core` section
  declared in `src/core/`, giving its own configuration a reserved first tab and a
  namespace bound through the same Settings and Panel APIs as any consumer. Empty
  sections report that no settings are available instead of rendering an empty list.
- **Per-namespace settings files.** Each settings id owns its own JSON file per scope
  (`<agentDir>/lune-settings/<id>.json` and `<project>/.pi/lune-settings/<id>.json`), so
  a damaged file only affects its own namespace. Files hold the overrides plus an
  optional `"$version"` marker and are written owner-only (`0600`) because settings may
  hold secrets such as API keys.
- **Schema evolution.** `defineSettings({ migrations })` upgrades stored files in order on
  load and writes them back; the version is `migrations.length + 1`. A file from a newer
  version is rejected with an error naming it. Ids must match
  `/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/`, `$`-prefixed schema keys are reserved, and
  migrations cannot be combined with a custom backend.
- **Project trust and global-only settings.** `bindSettings` captures
  `ctx.isProjectTrusted()`; untrusted projects' settings files are ignored and project
  writes are rejected. `view.scopes` and `field.scopes` list the writable scopes, and
  `globalOnly` keys (API keys, machine-wide choices) are never stored per project.
- **`readGlobalSettings`.** One-shot read of global values for code that runs before
  `session_start`, when trust is not yet known.
- **`scopedExtension`.** Wraps a native Pi factory with a `ResourceScope` that is disposed
  on `session_shutdown`, or immediately if setup fails.
- **Panel editors.** A number editor is inferred for `number`/`integer` schemas, and
  `secret: true` masks string fields (editing starts empty; an empty Enter keeps the
  value). Untrusted projects show a banner and refuse project edits, and global-only rows
  are marked "global only".
- **`@lune_99/pi-lune-core/testing`.** `createSettingsSandbox()` gives tests a temporary
  agent directory and project folder with `writeStored`, `readStored`, `settingsFile`,
  `acquire` and `dispose`.
- **Recipes and CI.** `docs/recipes.md` collects copy-pasteable examples, and a GitHub
  Actions workflow runs typecheck, tests and a package dry run.

### Changed

- **Deterministic settings tabs.** The renderer pins Core first and orders the other
  sections by label using JavaScript string comparison, with section ID breaking ties,
  so tab order no longer follows registration timing. Registration and removal reapply
  that order without replacing the active section or its pending edit.
- **BREAKING: Panel observes Settings readiness.** Call
  `registerSettingsPanel(panel, binding)` without `pi`; no old overload remains.
  SettingsBinding alone owns session lifecycle hooks and unmounts dependent Panels
  before releasing a view. Registration after startup immediately projects the ready view.
- **One compatible Core Host.** Settings namespaces, file queues, Panel and Dock
  discovery share one lazy process-local Host. Compatible package versions reuse
  it; incompatible protocol versions or shapes fail without creating separate state.
- **Model controls belong to Panel.** `modelChoices` consumes Pi registries directly,
  preserves provider/id identities and supports scoped/all ranges, explicit refresh
  and cancellation. Special callbacks receive filtered Pi models; business lookup
  and thinking policy use Pi's native APIs.
- **Deliberate public entries.** The root contains the frequent APIs (`defineSettings`,
  `bindSettings`, `readGlobalSettings`, the Panel pair, `ResourceScope`, `scopedExtension`,
  `createDockContribution`); subsystem
  contracts and advanced lease/storage/host interfaces have separate paths.
  README and topic guides describe native composition instead of a second framework.
- **Configuration semantics preserved.** Global/project precedence, whole-object
  inheritance, atomic nested edits, snapshots, subscriptions and reload keep their
  existing behavior.
- **Dock protocol in Core.** Import `createDockContribution` and the Dock types from
  `@lune_99/pi-lune-core/dock`, and `getDockRegistry` / `createDockRegistry` from
  `/dock/host`. `LUNE_DOCK_PROTOCOL_VERSION` identifies the Dock contract, and the
  shared registry is discovered lazily on `attach`.
- **BREAKING: required project trust and scopes.** `acquireSettings(definition, { cwd,
  projectTrusted })` and custom backend factories (`{ cwd, projectTrusted }`) now take the
  trust decision explicitly. Custom hosts must set `scopes` on `SettingsSection` and
  `SettingsPanelField`; sections may also set `unavailable` to show a load error.
- **Release no longer rethrows write errors.** Releasing a view waits only for writes in
  flight; their errors go to the caller that started them.
- **Compatibility ranges.** Core Host protocol is 2; peer ranges are pi-ai `^1.0.4`,
  pi-coding-agent `^1.0.4`, pi-tui `^1.0.0` and typebox `^1.3.27`.
- **Source-level developer guidance.** Public entries, API contracts and core implementations
  now explain ownership, lifecycle ordering, persistence/compatibility boundaries and
  asynchronous UI constraints in English JSDoc and focused comments. The annotations
  are included in generated declarations; runtime behavior and exports are unchanged.
- **Repository development workflow.** The English README and topic guides explain
  environment setup, module boundaries, validation, isolated TUI checks and package
  inspection. The public README no longer links to the Chinese reference, which now
  lives in the ignored local `.docs/` directory.

### Removed

- **Managed extension framework.** `defineExtension`, `installExtension`,
  managed-event mirrors and session-framework types are removed.
- **Independent model catalogue.** Core no longer exports catalogue wrappers or
  keeps a Models subsystem; model discovery remains Pi-owned.
- **Built-in Recap feature.** Source, configuration declarations, business tests,
  design documentation and PTY fixtures move to independent `lune-recap`.
  Core's Pi entry owns no Recap configuration or runtime.
- **Obsolete refactor task log.** Remove historical progress records that no longer
  describe the implemented lifecycle. Current contracts and development guidance remain
  in the README and topic guides.
- **Shared settings file and its rewrite helper.** `lune-extensions-settings.json` and
  `/settings/migration` (`transformSettingsOverride`) are gone. Core has never been
  released, so no import of the old file is provided.

### Fixed

- **Native source entry.** Pi now loads a TypeScript source entry and implementation,
  so `/reload` replaces Core's handlers; SDK consumers keep compiled exports.
- **Optional runtime peer boundaries.** Root and `/panel` imports no longer load
  terminal renderers or the Pi SDK; the default file backend loads Pi at acquisition.
  `openSettingsPanel` moves to `/panel/tui`, and type-only Pi AI is an optional peer.
- **Independent Dock compatibility.** The shared Dock registry advertises and checks
  its own protocol version before reuse. A missing or mismatched Dock version fails
  without replacing shared state or blocking compatible Settings/Panel services.
- **Reproducible documentation.** Public topic guides are tracked in Git instead of
  depending on ignored local files, so README links and packaged docs survive clean checkout.
- **Owned lifetime cleanup.** Panel removal never releases borrowed Settings,
  stale acquisition/choice results cannot update retired consumers, and shutdown
  preserves cleanup failures while attempting every owned disposer.
- **Committed-write diagnostics and choice validation.** Notification failures
  retain committed-state semantics, and dynamic values are validated before saving.
- **Stable panel layout and search.** Main/editor framing, reserved descriptions,
  responsive previews and provider-qualified model identities remain consistent.
- **Panel registration rejects retired bindings.** Registering against a disposed
  SettingsBinding now throws AbortError instead of returning an inert handle. Binding
  handles are explicitly copy-local; import binding and Panel registration from the
  same Core copy, while compatible Host-backed services remain shared.
- **Failed bindings stay visible.** If a binding cannot load (for example a corrupt file),
  its Panel section shows the error and Ctrl+S retries, instead of the section vanishing.
- **Incompatible Dock no longer breaks contributors.** `attach` keeps the standalone view
  and warns through `ctx.ui.notify` instead of throwing when the shared Dock is incompatible.
