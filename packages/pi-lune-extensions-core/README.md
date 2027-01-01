# Pi Lune Core

[![npm version](https://img.shields.io/npm/v/@lune_99/pi-lune-extensions-core.svg)](https://www.npmjs.com/package/@lune_99/pi-lune-extensions-core) [![npm downloads](https://img.shields.io/npm/dw/@lune_99/pi-lune-extensions-core.svg)](https://www.npmjs.com/package/@lune_99/pi-lune-extensions-core) [![license](https://img.shields.io/npm/l/@lune_99/pi-lune-extensions-core.svg)](LICENSE)

**The one behind the scenes: it keeps the settings drawer, passes the messages on, and finds your earlier sessions.**

![Typing @ in the editor offers sessions of Pi, Claude Code and Codex beside the files of the project](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/docs/previews/mentions.png)

You rarely notice Core, and that is its job. For users it adds the `/lune-core-settings` panel and `@` session mentions. For authors it is a set of shared building blocks for [Pi](https://github.com/earendil-works/pi) extensions:

- **Settings** — typed options stored as JSON files, with defaults, a global and a
  per-project level, and upgrades when your options change shape.
- **Settings Panel** — an optional terminal screen (`/lune-core-settings`) where users edit
  those options.
- **Dock** — a one-line status area that several extensions can share.
- **Message delivery** — tells the agent what happened outside its run, such as the end of a
  background job, exactly once and also after an interruption.
- **Theme** — makes your messages, tool rows and panels look like
  [Pi Core Theme](https://www.npmjs.com/package/@lune_99/pi-core-theme) while the user has it on.
- **Resource cleanup** — `scopedExtension` and `ResourceScope` undo whatever your extension
  set up when Pi shuts the session down.

Your features stay in your own extension. Core does not replace Pi's factories, events,
commands, model registry or error handling. Core's own Pi entry adds three small features:
[`@` session mentions](#mentions), a chat that [keeps compacted messages](#compacted-messages) and
keys that [send a message now](#send-now).

## Lune packages built on Core

These Lune for Pi extensions use Core and share its settings, panel, Dock, delivery and theme
contracts. Install any of them with `pi install npm:<package>`, keeping Core installed beside them.

| Package                                                                                    | What it adds                                                                                                             |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| [`@lune_99/pi-core-theme`](https://www.npmjs.com/package/@lune_99/pi-core-theme)           | Opt-in Lune appearance for Pi: compact tool rows, highlighted diffs, the pixel-moon header, `/context` and ten palettes. |
| [`@lune_99/pi-dock`](https://www.npmjs.com/package/@lune_99/pi-dock)                       | A keyboard-operated Dock for the Lune extensions, the model, the working directory and session statistics.               |
| [`@lune_99/pi-ask-question`](https://www.npmjs.com/package/@lune_99/pi-ask-question)       | Structured questions with options, previews, written answers and a review step before submitting.                        |
| [`@lune_99/pi-shell-inspector`](https://www.npmjs.com/package/@lune_99/pi-shell-inspector) | Background shell jobs with live output, job controls and results delivered back to the agent.                            |
| [`@lune_99/pi-file-tools`](https://www.npmjs.com/package/@lune_99/pi-file-tools)           | Checks for file tool options, and receipts with write sizes and changed lines. Works without Core.                       |
| [`@lune_99/pi-subagent`](https://www.npmjs.com/package/@lune_99/pi-subagent)               | Delegated tasks in separate Pi sessions, optional worktrees, reports and the `/agents` inspector.                        |
| [`@lune_99/pi-goal`](https://www.npmjs.com/package/@lune_99/pi-goal)                       | Goals the agent keeps working on until met or needing you, and one-shot wakeups.                                         |
| [`@lune_99/pi-recap`](https://www.npmjs.com/package/@lune_99/pi-recap)                     | A short reminder above the editor with the goal, progress, blocker and next step.                                        |
| [`@lune_99/pi-compaction`](https://www.npmjs.com/package/@lune_99/pi-compaction)           | Your choice of summary model and thinking level for `/compact`, with optional tool-history review.                       |

## Quick start

```ts
import { Type } from "typebox";
import {
    bindSettings,
    defineSettings,
    defineSettingsPanel,
    registerSettingsPanel,
    scopedExtension,
} from "@lune_99/pi-lune-extensions-core";

// 1. What can be configured. The id names the storage file.
const settings = defineSettings({
    id: "example",
    schema: Type.Object({ enabled: Type.Boolean({ default: true }) }),
});

// 2. How it looks in the settings screen (optional).
const panel = defineSettingsPanel(settings, {
    label: "Example",
    fields: [{ path: "enabled", label: "Enabled" }],
});

// 3. Wire both into Pi. Everything acquired here is cleaned up on session shutdown.
export default scopedExtension((pi, resources) => {
    const binding = resources.use(bindSettings(pi, settings));
    resources.use(registerSettingsPanel(panel, binding));

    resources.defer(
        pi.on("agent_start", async (_event, ctx) => {
            const view = await binding.view(ctx);
            if (view.get("enabled")) pi.appendEntry("example.started", {});
        }),
    );
});
```

What each piece does:

- `defineSettings` and `defineSettingsPanel` only describe things. They read no files and
  can live at module level.
- `bindSettings(pi, settings)` loads the values when a Pi session starts. The returned
  _binding_ hands you a _view_ with `await binding.view(ctx)`; call it inside your Pi event
  handlers. A view is the session's current values: `view.get(key)`, `view.set(key, value)`,
  `view.snapshot()` and `view.subscribe(listener)`.
- `registerSettingsPanel(panel, binding)` adds the section to the settings screen. It works
  with or without a panel; Settings runs the same in TUI, RPC and print modes, and the panel
  appears only in the TUI.
- `scopedExtension` is a normal Pi factory with one addition: whatever you pass to
  `resources.use(...)` or `resources.defer(...)` is cleaned up in reverse order on
  `session_shutdown`, or immediately if your setup throws. Business events and cancellation
  remain plain Pi.

More copy-pasteable examples (model picker, API keys, migrations, tests, Dock) are in the
[recipes](docs/recipes.md).

### Where settings are stored

Each settings `id` gets its own small JSON file per level, holding only the values a user
changed:

| Level   | File                                                                                      |
| ------- | ----------------------------------------------------------------------------------------- |
| Global  | `<agentDir>/lune-settings/<id>.json` — `~/.pi/agent` by default, or `PI_CODING_AGENT_DIR` |
| Project | `<project>/.pi/lune-settings/<id>.json`                                                   |

Project values override global values, which override the defaults in your schema.
A damaged file only affects its own `id`. Because settings may hold secrets such as API
keys, Core writes these files with owner-only permissions (`0600` on POSIX systems); the
values are not encrypted.

**Project trust.** Pi decides per folder whether a project is trusted. In an untrusted
project Core ignores the project file and rejects project writes; `view.scopes` lists the
levels you can actually use (`["global"]` or `["global", "project"]`). Mark a setting
`globalOnly` when a project must never override it — API keys and machine-wide choices
belong there. `$`-prefixed schema keys are reserved and ids must match
`/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/`.

**Changing the schema.** Add a function to `migrations` to rewrite stored data when you
rename or reshape a setting. Files are upgraded on load and written back; a file written by
a newer version is rejected with an error naming it. See
[the migration recipe](docs/recipes.md#rename-or-reshape-a-setting-with-a-migration).

**Reading at factory time.** Code that runs before `session_start` does not know yet whether
the project is trusted, so it can only use global values:
`await readGlobalSettings(settings)`.

## Lifecycle in short

```text
Pi session start → binding loads settings → views and panel sections become available
Pi session shutdown → panel section removed → settings released
```

`bindSettings` alone owns the Settings and Panel session hooks. On replacement or shutdown
it takes its view away first, so the panel section disappears before the underlying storage
is released. A panel registered after startup shows up immediately; one registered against
a binding that failed to load shows the error and offers Ctrl+S to retry. If loading is
still pending, `binding.view(ctx)` waits, and it rejects for contexts from another session.

Import `bindSettings` and `registerSettingsPanel` from the same Core copy: a binding belongs
to the copy that created it, even though compatible copies share storage, panel and Dock
services in one process. Registering a foreign binding throws `TypeError`; registering a
disposed binding throws `AbortError`. Do not keep contexts or views across a reload or
session replacement.

## The settings screen

Importing Core as a dependency provides building blocks; it does not register commands.
Load Core's Pi extension entry to add `/lune-core-settings [section-id]` and the `Core`
section with Core's own settings, or register your own command that calls
`openSettingsPanel(ctx, { section })` from `/panel/tui`.
The screen lists Core first, then sections by label (JavaScript string comparison, section
ID breaking ties). The renderer entry needs `@earendil-works/pi-tui`; declarations and
registration in `/panel` never import it.

Fields pick an editor from the schema: toggles for booleans, cycling for literal unions,
text for strings, a number editor for `number`/`integer`, JSON otherwise. Strings can be
masked with `secret: true`; `globalOnly` rows are marked "global only" in the project view;
untrusted projects show a banner and refuse project edits. Fields can be listed under
group headings, shown or disabled conditionally, and edited with your own pi-tui component
via `customEditor`. Secondary menus open a nested page of fields from one row, for entries
kept outside Settings; see the [recipes](docs/recipes.md) and [Panel guide](docs/panel.md).

Core registers no appearance changes. The Lune header, palettes and tool cards live in the
independent `@lune_99/pi-core-theme` extension, which adds its own `Theme` section.

To develop a consumer against a local checkout, use Node.js **22.19.0 or newer** and npm.
The Pi CLI must be available on `PATH`. Build Core first, as type checks and tests resolve `dist`:

```sh
cd /path/to/pi-lune-extensions-core
npm ci
npm run build
cd /path/to/your-extension
npm install /path/to/pi-lune-extensions-core typebox
pi --extension /path/to/pi-lune-extensions-core/extension.ts --extension ./src/extension.ts
```

A Pi package can list its own entry in `pi.extensions`. Core's manifest lists
`extension.ts`; the root SDK is not a Pi factory. Pi loads Core from its sources, for this entry
and for every extension that imports the SDK, so `/reload` picks up changes; Node and TypeScript
resolve `dist`. Loading the command entry does not initialize business features or perform model
requests.

## Model choices

```ts
import { defineSettingsPanel, modelChoices } from "@lune_99/pi-lune-extensions-core/panel";

const panel = defineSettingsPanel(modelSettings, {
    label: "Model settings",
    fields: [
        {
            path: "model",
            choiceSource: modelChoices({
                specialChoices: [{ value: null, label: "Follow session model" }],
            }),
        },
    ],
});
```

The field schema must accept every choice, including special values. Pi supplies
models, availability, credentials and routing. The helper only builds Panel choices:
searchable provider-qualified identities, scoped/all ranges, refresh, and cancellation.
Business code resolves references directly with `ctx.modelRegistry.find(provider, id)`.
Thinking policy and special-value meanings belong to the consumer. A full example is in
the [recipes](docs/recipes.md#let-users-pick-a-model).

## Dock contributions

The Dock protocol is part of Core. Import
`createDockContribution` and the types from `@lune_99/pi-lune-extensions-core/dock`, and
`getDockRegistry` / `createDockRegistry` for hosts from `@lune_99/pi-lune-extensions-core/dock/host`.

```ts
import { createDockContribution, type DockDefinition } from "@lune_99/pi-lune-extensions-core/dock";
```

A contribution provides a complete one-line `base`, optional `detail` and optional `full`
snapshot. Attach it with the current session context, call `refresh()` after your state
changes, and `detach({ retired: true })` on shutdown. The shared Dock is discovered when you
attach. Without a Dock host, or when the loaded Dock is incompatible, your standalone
renderer stays active; in the incompatible case `attach` also warns through
`ctx.ui.notify` instead of throwing. Core never invents business status or starts a Dock UI.
See [Dock](docs/dock.md).

## Mentions

Core's Pi entry adds local Pi, Codex, Claude Code and Antigravity sessions to the same `@`
completion list.

The list after `@` starts with up to three local sessions from every project, newest first.
Each row shows its source (`[pi]`, `[codex]`, `[claude]` or `[agy]`), age, project and title, then
`›` and your newest request in that session. A session without a name is titled by your first
request. Both show your own words: attached images, reference copies, expanded skills and tagged
blocks are left out, and other absolute paths are cut to their last part. A short newest request
such as `commit to dev` gives way to the newest longer one.
Type after `@` to filter by source, title, project or id. Files whose name contains what you typed come before
the sessions, so Tab still picks the file you typed. File matches are Pi's own.

Type `@@` to list only sessions from all four tools together, newest first. Type keywords after
it to search the source, title, project and message text of every session; up to
50 matches show, best first (BM25). Separate keywords with spaces. The list holds the sessions
with every keyword; when there are none, it holds those with the most, if that is at least half.
A keyword also matches the longer words it starts, so the list narrows as you type. When a keyword
is only in the messages, the row shows that place instead of your newest request. A keyword
that starts a session id puts that session first. Sessions with the keywords in their title,
project or source come before sessions with them only in their messages, so `@@codex` lists
Codex sessions first. A camel-case word is also found by its parts, and Chinese and Japanese
text is matched by pairs of characters. A space continues the keywords while the list is open;
after the list closes, Tab opens it again. A later word with a `/`, a quote or another `@` is
not a keyword, so it completes as usual.

```text
continue this @@recap
→ [pi]      3d  lune-pi          how recap timing works › make the idle delay configurable in settings
  [claude]  6d  lune-dock        Dock item order › …move the recap item behind the shell item
```

Picking a row inserts `@session:<id>` for Pi, `@codex:<id>` for Codex, `@claude:<id>` for
Claude Code or `@agy:<id>` for Antigravity. The prefixes identify references; both completion
lists combine all four sources. Codex reads `<CODEX_HOME>/sessions/` (default
`~/.codex/sessions/`) and Claude Code reads `<CLAUDE_CONFIG_DIR>/projects/` (default
`~/.claude/projects/`). Antigravity reads the CLI's `~/.gemini/antigravity-cli/` and the
IDE's `~/.gemini/antigravity/`. Each folder lists its conversations in
`conversation_summaries.db` and keeps each transcript in
`brain/<id>/.system_generated/logs/transcript_full.jsonl`. A listed conversation without a
transcript in the same folder is skipped; this also skips the CLI conversations that the IDE's
list repeats. Codex archived sessions and the subagent sessions of all three
tools are excluded. Codex titles come from its optional `session_index.jsonl`; Claude Code uses
its custom or generated session title. Antigravity takes the title and the project (the first
local workspace) from its conversation list.

When you send the prompt, Core saves an exact JSONL copy in the system temporary directory.
Pi rebuilds its active branch with `SessionManager.inMemory()` and `buildSessionProjection()`,
including compaction and context edits. Codex applies compaction replacement history and turn
rollbacks; Claude Code follows the active parent chain and reconnects messages preserved by
compaction. Antigravity drops the steps that a rewind replaced and keeps the last compaction
summary with the messages after it. The filtered copy keeps your prompts, assistant text and readable compaction
summaries. Thinking, images, tool calls and output, system context and encrypted compaction
payloads are left out. The result is written to
`<os.tmpdir()>/pi-lune-session-refs/<source>.<session id>.<snapshot hash>.md` (at most 40 KB).
Core replaces the token with the file’s absolute path, quoting paths that contain whitespace.
The agent reads the file only when it needs the earlier conversation.
The Markdown links to the complete `<source>.<session id>.<snapshot hash>.jsonl` copy in the same
directory for details it leaves out; it does not expose the original session file path.
Copies remain available across Pi restarts until the operating system reclaims them; cleanup
timing depends on its temporary-file policy. Mentioning a session again recreates a missing
Markdown or JSONL copy. Changed session contents or titles produce a new pair of copies, preserving
earlier references. Existing copies under `<agentDir>/tmp/session-refs/` can be removed manually when their
old references are no longer needed.

Core leaves both the original session file and the complete JSONL copy unchanged, including
when Pi upgrades an older session format in memory. If an id matches no session or more than one, the
prompt is not sent and your text returns to the editor.

Core loads all four sources into its `SessionCatalog` when a session starts. It stores what it
read from each session file in the SQLite database `<agentDir>/lune-cache/session-index.db`, which
all Pi processes share, and reads a file again only when its inode, size or modification time
changed. The database and its log files are owner-only, because they hold the message text. Only
the list is held in memory; `@@` searches the database. The first start reads every session file,
which can take several seconds with large session stores.

The searchable text is the whole conversation, including what a compaction later replaced with a
summary, but no tool output. The database mirrors the session files, so it grows only with them: a
changed session replaces its entry, and a deleted session file takes its entry along. Its size is
bounded as well: `@@` searches the message text of the newest sessions, up to 256 MB in total by
default, and the database takes about 1.5 times as much disk space. Older sessions stay listed and
are found by title, project and source; only their message text is left out. Open
`/lune-core-settings`, then **Core › Mention**, to change **Session cache size** (1 to 4096 MB). It
is global and applies at the next load of the list; other running Pi processes read it when their
next session starts.

A damaged database is reported and rebuilt from the session files, and it can be deleted at any
time while Pi is not running. If it cannot be written, that is reported and the list still works,
but each Pi process then reads every session file. The database needs `node:sqlite`, so the session
lists work when Pi runs on Node.js, and not in a Pi build that lacks this module.

Lookups use the list and reload it in the background when it is older than one minute, so a new
session can take up to a minute to appear. A plain `@` never waits for the list. `@@` lists only
sessions, so it waits for the first load, and your next keystroke ends that wait.
Unchanged reference snapshots reuse `TranscriptCache`. A typed reference that is not in the
list makes Core reload it before sending the prompt. Invalid or unsupported Codex and Claude
Code files are silently excluded, and failed parses are cached until their files change.
An invalid Codex title index leaves titles derived from the session messages. If an external
session becomes invalid after selection, its reference stays as typed while the rest of the
prompt is sent normally. Parser failures will be recorded in Core Log once it is available.

Mentions are part of Core's Pi entry only; importing the SDK does not activate them.

## Compacted messages

After a compaction, Pi shows only the summary and the messages that the model still gets. The
earlier ones stay in the session file, but leave the screen until you open `/tree`. To keep them in
the chat, open `/lune-core-settings`, then **Core**, and turn on **Show compacted messages**. It is
off by default.

Every message then stays where it was, with each summary at the point of its compaction, also after
`/reload` and when you resume a session. Only the screen changes: the model still gets the summary in
place of those messages. The setting applies at once, or when the agent has finished its current run.

Pi has no public API for this, so Core wraps the methods of Pi's interactive mode that draw the chat.
If a Pi version does not have them, Core tells you and the chat stays as Pi draws it.

## Send now

While the agent works, Pi only queues what you send: `Enter` delivers it after the current reply and
its tool calls, `Alt+Enter` when the agent has finished. `Super+Enter` (`Cmd+Enter` on a Mac) or `Alt+M`
(`Option+M`) sends it now.

What that means depends on what the agent is doing:

- **The model thinks or writes.** Your message goes in as soon as the reply is complete. The tools that the
  reply asks for are skipped, and the model is told so. A model reads nothing new during a reply, and Pi
  forgets a reply that is cut off, so stopping it would waste all its thinking. To stop it anyway, press the
  key again with an empty editor. If you typed something else, that joins the message that waits.
- **A tool runs, or anything else.** The agent is stopped, like with `Esc`, and your message is sent at once.
  The tool is cut off, a goal of Lune Goal is paused, and a running `/compact` is cancelled. The reply that
  called the tool is kept.

Messages that you queued before go along, ahead of the new one. With an empty editor, the keys send just
those. While the agent is idle, they work like `Enter`, and so do commands while the model replies.

Many terminals use `Cmd+Enter` themselves, such as for full screen. It reaches Pi only when the terminal
leaves it alone and supports the Kitty keyboard protocol. If `Option+M` types `µ`, let your terminal send
Option as Alt.

To use other keys, open `/lune-core-settings`, then **Core**, and edit **Send now keys**. Separate several
keys with spaces and write them in [Pi's key syntax](https://pi.dev/docs/latest/keybindings), such as
`super+enter alt+m`. Each needs a modifier, except `f1` to `f12`, and `shift` alone is not enough for a key that
types a character. An empty value turns the feature off. The setting is global and applies after `/reload`.

Pi has no public API for this, so Core uses the submit handler of Pi's interactive mode. If a Pi version
does not have it, the keys tell you and your text stays in the editor.

## API and guides

The root exports `defineSettings`, `bindSettings`, `readGlobalSettings`,
`defineSettingsPanel`, `registerSettingsPanel`, `ResourceScope`, `scopedExtension` and
`createDockContribution`, plus their central types. Importing the root or `/panel` does not
load terminal renderers or the Pi SDK. TypeBox is the required runtime peer; Pi packages are
optional peers needed by the capabilities you use. Core supports Pi **1.11.0 or newer**. The
default file backend loads Pi's path API when settings are first acquired.

| Entry        | Purpose                                                                                 |
| ------------ | --------------------------------------------------------------------------------------- |
| `/settings`  | Definitions, bindings, `readGlobalSettings`, typed views, paths and notification errors |
| `/panel`     | Panel definitions, registrations, choice/preview types and `modelChoices`               |
| `/panel/tui` | `openSettingsPanel` and its terminal renderer                                           |
| `/dock`      | `createDockContribution`, Dock snapshot types and `LUNE_DOCK_PROTOCOL_VERSION`          |
| `/delivery`  | `MessageDelivery` for messages to the agent, and `StartGate` for starting runs          |
| `/theme`     | `ThemedCard`, tool presenters and colors for looking like Pi Core Theme                 |
| `/resources` | `ResourceScope`, `scopedExtension` and the disposable contract                          |
| `/testing`   | `createSettingsSandbox` for tests; never import it from production code                 |

Guides:

- [Recipes](docs/recipes.md) — short, copy-pasteable examples
- [Settings and persistence](docs/settings.md)
- [Panels, choices and previews](docs/panel.md)
- [Dock contributions and hosts](docs/dock.md)
- [Message delivery](docs/delivery.md)
- [The look of the Lune theme](docs/theme.md)
- [Custom backend and explicit acquisition](docs/custom-backend.md)
- [Host compatibility, ownership and migration](docs/public-api-design.md)
- [Changelog](CHANGELOG.md)

Advanced entries: `/settings/advanced` (manual acquisition), `/settings/backend`
(custom storage), `/panel/host` and `/dock/host` (custom hosts), and `/theme/host` (a theme of your
own). Internal files are not public import paths.

## Development

### Prepare the checkout

Run commands from the repository root with Node.js **22.19.0 or newer** and npm:

```sh
npm ci
npm run build
```

`npm ci` installs the locked development environment, including the Pi SDK/TUI peers.
A consumer's runtime requirements remain capability-specific: TypeBox is required, while
Pi peers are optional only when the imported APIs do not need them. The Pi CLI is also
required on `PATH` for `npm run dev` and the interactive demo.

### Find the right module

| Path                                        | Responsibility                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/settings/`                             | Definitions, session binding, leased views, per-namespace file storage and migrations    |
| `src/panel/`                                | Panel declarations, binding projection, choices and terminal rendering                   |
| `src/dock/`                                 | Dock contributions, UI-scoped registry and protocol checks                               |
| `src/delivery/`                             | Messages from an extension to the agent, and the moment to start a run                   |
| `src/theme/`                                | What Pi Core Theme and the other extensions tell each other, and the cards that use it   |
| `src/resources/`                            | Instance-local reverse-order cleanup and `scopedExtension`, independent of other domains |
| `src/history/`                              | The chat that keeps compacted messages, active only behind Core's Pi entry               |
| `src/input/`                                | The keys that send a message now, active only behind Core's Pi entry                     |
| `src/testing/`                              | `createSettingsSandbox`, the public test helper exported as `/testing`                   |
| `src/core/host.ts`                          | The single process-local discovery boundary for shared services                          |
| `src/core/settings.ts`, `src/core/panel.ts` | Core's own configuration, such as the Mention menu, and its panel declarations           |
| `extension.ts`, `src/extension.ts`          | Native Pi entry, the shared settings command and Core's Settings/Panel ownership         |
| `test/harness/`                             | Isolated Settings fixtures and temporary storage                                         |
| `test/tui/`                                 | The offline interactive demo and its mock provider                                       |

Keep business workflows in their own extensions. Use intentional package exports rather
than private source imports; do not turn binding readiness into a general session framework.
Before changing ownership or shared protocols, review the
[architecture and compatibility guide](docs/public-api-design.md).

### Format and validate

Run `npm run format` and `npm run lint` at the repository root, then the checks of this package here:

```sh
npm run typecheck
npm test
```

`npm test` performs a fresh build through `pretest`. `npm run typecheck` checks both source
and tests; `npm run build` produces JavaScript and declarations in `dist`. The build clears
`dist` first, so finish it before running consumers or checks that read built files. Do not
run those dependent checks concurrently with a rebuild.

For a focused Settings/Panel or package-boundary change:

```sh
npm run build
node --experimental-strip-types --test \
  test/settings/binding.test.ts \
  test/native-lifecycle.test.ts \
  test/core-host.test.ts \
  test/package-boundaries.test.ts
```

Run the full suite afterward. These checks cover native Pi reload/new/fork/resume, late
acquisition and disposal races, copy-local binding handles, compatible Host sharing,
optional runtime peers, and tracked documentation links. Keep fixtures isolated from
personal settings; a focused pass is not a substitute for the full suite.

### Inspect the terminal UI

```sh
npm run tui:demo -- --help
npm run tui:demo
```

The demo starts Pi offline with a mock provider and temporary agent/project/session files.
It loads only the explicit Core/demo extensions, does not change personal settings, and
removes its temporary workspace on exit. Run `/lune-core-settings`; check section tabs,
global/project edits, save/reset/cancel behavior, previews and narrow-terminal resizing.
See [Panel keyboard controls](docs/panel.md#opening-and-keyboard-controls). Quit with
`/quit` or Ctrl+C. This is a manual interaction check, not an automated smoke-test gate.

`npm run dev` instead loads `extension.ts` in your normal Pi environment. Core alone
registers the settings command and its empty, first-position `Core` section; load consumers
for editable settings, or use the isolated demo. Do not treat the normal development
session as a sandbox.

### Inspect package contents

```sh
npm run build
npm pack --dry-run --ignore-scripts
```

Inspect the package file list without publishing. Public artifacts are `dist`, the sources that
Pi loads, topic guides, README, changelog and license; declarations and explicit subpath entries
must stay in sync. Importing the root or `/panel` must not load terminal rendering or the Pi SDK;
`/panel/tui` is the deliberate renderer boundary. Do not expose private implementation
files, add a second Host discovery key, or treat npm version equality as protocol compatibility.
