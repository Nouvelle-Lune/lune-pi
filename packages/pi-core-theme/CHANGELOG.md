# Changelog

All notable changes are documented here using
[Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Added

- **Auto-expanded diffs.** **Transcript · Auto-expand diffs** shows the diff under every edit and
  write of the `narrative` display as soon as the change is done, with no click on `[+] more`. A
  click on `[-] less` closes a single one, which then stays closed. It is off by default.
- **Memory use stands out in the narrative display.** With Lune Memory loaded in Pi, a call that uses
  it reads `├─ MEMORY ❖ searched upload retry` on the spine, in the style of the skill rows, instead of
  passing for any other command or file read. Pages read and notes saved, updated or retracted get
  such rows too. A command that also does other work keeps its own row and shows `❖ memory` on the
  right. Without Lune Memory nothing changes.
- **`/context` per-tool and custom-message token breakdowns.** `/context` now shows per-tool token
  estimates across active declarations, assistant tool calls, and tool results, plus a per-type
  breakdown for custom messages (including `background-shell-notification`), in both the TUI browser
  and headless output. Sub-breakdowns are labeled as subsets of the six top-level categories to avoid
  double-counting, retain existing previews, and explain how local heuristic estimates relate to Pi's
  reported context usage.

### Changed

- **A shorter Theme settings page.** The 21 settings in one list are now up to ten rows under
  **Look** and **Transcript**, with the finer ones on the **Diffs** and **Cards** pages. Settings
  that do nothing in the chosen tool display are hidden, values carry their units, and **Native
  tools** is picked from a list of the loaded tools instead of typed as JSON.
- **One length for open diffs.** An open change in the `narrative` display now shows up to
  **Diffs · Open length** (`expandedPreviewMaxLines`, 40 lines) for edits and writes alike. Before,
  it borrowed the closed-card lengths of the legacy display, which now apply only there. A stored
  `editDiffCollapsedLines` carries over as the open length.
- **Summary width shows its real default.** `toolLabelClip` is 80 instead of a 0 that meant 80.
  Stored settings are upgraded on first load, after which Pi sessions still running an older version
  of the theme cannot read them until they restart.
- **Compactions stay on the timeline.** In the `narrative` display a compaction is now one row of the
  turn, `◇ Compacted 241k tokens`, and the turn runs on through it under one `Thought` heading, to
  one closing row with the totals of all its work. Before, Pi's `[compaction]` box cut the turn in
  two. `[+] more` opens the summary. Records that extensions leave in the transcript, such as
  `Tool review` and `Soft compact`, sit on the spine as rows too.
- **Compactions light up the input box.** While Pi compacts, the whole top edge of the input box
  shows it, as `◇ Compacting… 241k tokens · 8.1s · Esc cancel`, with light running into the `◇` from
  both corners. Compaction's Tool Review shows there too, in place of its banner above the box: the
  edge fills as the requests are answered. In the `narrative` display the new `◇ Compacted` row
  glows for a moment. This needs Core 0.3.1, and Tool Review needs the Compaction release that
  comes with it.
- **Extension messages stay on the timeline.** In the `narrative` display a message that an extension
  draws as a Lune record, such as `Questions answered`, is now a row of the turn; before, it stood
  beside the line. A message from an extension that brings no look of its own is a row with the
  extension's name and its text, in place of Pi's box. It is shown in full like a message of yours,
  and folds to its first 8 lines only past 12. One that draws itself keeps its look and gets a grey
  mark on the line.
- **Less work per frame in long sessions.** Rows that are done are drawn again only when something
  they show changes. With 1,900 entries, Pi now runs about a quarter of the processor instructions
  while the agent works, and about an eighth for each key you type.

### Fixed

- **The first `◐ Thinking` turns its moon.** In the `narrative` display the moon of a turn's first
  thought now turns while the thought streams, like the mark of a running call, and rests at `◐` once
  it is done. Before, it stood still. An opened thought keeps its moon still.
- **Stopped turns show their totals.** In the `narrative` display a turn you stop now ends in the
  same closing row as a finished one, such as `36 calls · 2 files changed · 3m 28s`. It stands above
  `Operation aborted`, or below the last row when the stop cut off a call. Before, the row was left
  out.
- **Long sessions redraw without a freeze.** Pi draws the whole chat again when you resume a session,
  and after a compaction with **Show compacted messages** on. With 9,700 entries that took over half
  a minute, and now takes under half a second.

### Removed

- **Activity refresh.** `animationIntervalMs` is gone, and running rows refresh every 300 ms as they
  did by default. Values below 300 never had an effect; a stored value is dropped.

## [0.3.0] - 2026-12-25

### Added

- **Narrative tool display.** **Style · Tool display** has a new `narrative` choice. The work
  between two pieces of prose shows as one row per kind of action, such as
  `● Read 3 files   greet.ts, app.ts ×2` or `● Ran 6 commands   git log, rg ×3, npm test, ls`,
  however the calls took turns. Each row sits on the spine: its mark takes the rail's place and
  the color of its stage, and turns into a red `✕` only when everything in the row failed. The
  names start in one column down the transcript, outcomes line up on the right, and where only
  some calls failed, those names turn red beside a count such as `1 failed`. A running row turns
  the moon and shows the elapsed time. A background shell or a subagent is told once: its
  start, checks and closing notice share one row that goes by its label, such as
  `● Ran 3 shells   build, watch tests, +1   1 running`. `[+] more` on the first row lists every
  call and notice in the order it came. Calls inside `codemode` and parallel tool uses count
  like any other, even when their arguments were cut short. Edit and write calls get their
  own heading, `● Update(path)` or `● Write(path)`, with `⎿ Added 2 lines, removed 1 line` or
  `⎿ Wrote 85 lines to path` under it, and no blank rows around them. Edits in a row to the same
  file share one heading, with one `⎿` row each. Opening one shows its diff right under that
  row, even when **Diff · Edit preview** or **Diff · Write preview** is 0. A failed edit's
  error leaves out the file path the heading already names. Calls in a row to the same change
  tool across several files also share one heading, such as `● Write(4 files)` or
  `● Update(3 files)`, and each `⎿` row names its own file, such as
  `⎿ Added 3 lines, removed 1 line in src/a.ts`, with its own `[+] more`; a running one reads
  `⎿ Writing src/b.ts…`. A notice from a Lune extension that
  no call came before, such as a subagent's reply that starts a turn, shows as its own row, and
  `[+] more` opens the full notice there or in the opened list. One spine runs without a gap from
  your message to the last thing the agent did after it: a result that wakes the agent after its
  reply, an error before another try, a status line, and a card of another extension all stand
  beside it. Its closing row counts all of the work but not the wait. A notice that wakes the
  agent with no message above it starts a spine of its own: `╭─● Finished 1 shell`. A
  background-shell card shows only its job line. The row that closes a turn's spine tells the
  whole turn: one `━` per call in the color of its stage, then its totals, such as
  `╰─━━━━━━──── 22 calls · 3 files changed +13 -4 · 2 failed · 1m 12s`. Each turn has one
  `Thought for 12.4s` heading for all of its thinking, which takes the turn's opening `◐` as its
  mark, or `✻` later in a turn. Beside it stands the first line of the turn's first thought, cut
  to fit. Opening it shows every thought, and the time is their total. While the turn's first
  thought streams, the heading reads `Thinking`. The live `✶ Thinking` row at the foot of the
  turn names the thought streaming now. The running turn's animated verb and its total time sit
  on the input box's top
  border, in Pi's working status, so they stay in view however long the turn grows:
  `✶ Pondering… for 6.6s`, with no subject, since the rows above already name the thoughts. It
  draws verbs at random each turn from Claude Code's spinner verbs and a few Lune ones, such as
  `Moongazing` or `Connecting dots`; every few seconds the word decodes, letter by letter, into
  the next one, trailing ellipsis included, and a wave of the stage colors moves through it.
  Pi's spinner steps aside for it and returns when the turn ends. Times past a minute read
  `6m 44s`. Thinking that is still streaming shows as the last row, so rows above it do not
  move. Prose followed by more tool calls gets the same blank spine row as tool calls followed
  by prose, and an open turn keeps its rail beside the prose until it closes. Reopened sessions
  show `Thought` without a time, since Pi does not save it.
  Pi's tool-output toggle still opens every card.
- **Skills stand out in the narrative display.** A skill the agent loads reads
  `├─ SKILL ✦ commit, test-writer` on the spine, lit from the accent color up to moonlight, instead
  of hiding among the files read; blank rows above and below give it room, with their rail halfway
  between the accent and the grey spine. `[+] more` says what each one is for, and one that could
  not load reads `SKILL ✕`. A skill you call with `/skill:name` heads your message as
  `╭─ YOU ❯ ✦ commit` with your words right below it, in place of Pi's `[skill]` box. Clicking the
  name, or Pi's tool-output toggle, opens the skill's text.
- **Your message stays at the top of the screen.** In fullscreen, a user message that scrolls off
  the top keeps its place there, with a thin line under it that is lit below `YOU ❯`, for as long
  as its turn is on screen. Scrolling back into an older turn shows that turn's message, the next message pushes it out on
  its way up, and nothing is pinned when no message is above the screen. It takes up to three rows
  of its own, so it covers no text; a longer message ends in a count such as `+23 lines`. Screens
  under 16 rows and regular mode, where the terminal does the scrolling, pin nothing.
- **Long user messages fold.** A message of more than 12 lines shows its first 8 and `+18 lines`
  beside a dotted rail. `[+] more`, or Pi's tool-output toggle, opens the rest.
- **Prompt frame and `❯` gutter in the input box.** The input box renders inside a rounded composer
  frame (`╭─╮` / `│ ❯ │` / `╰─╯`) that preserves Pi's embedded working spinner, scroll indicators
  and autocomplete list, degrading to a compact `❯` gutter on narrow terminals. When Lune Dock is
  active in `ruled` or `boxed` style, the bottom border connects seamlessly into the Dock deck
  without duplicate horizontal rules. It is skipped when another extension already provides the
  editor.
- **Image placeholders.** An image shows as `[Image #1]`, `[Image #2]` and so on, not as its long
  file path. In the input box this works for images pasted with Ctrl+V or with the terminal's own
  paste, image files dragged into the terminal, and image files copied in Finder. The sent message
  and the tool rows that read the image use the same number, also after a session reopens. In a
  sent message, any absolute image path outside code gets a number, links to its file, and
  images on lines below each other share one line. Other files keep their paths, and so do bash
  commands (`!`). The model still gets the paths. Turn **UI · Image placeholders**
  (`imagePlaceholders`) off to see the paths; placeholders already in the input box still send
  theirs.
- **Structured tool presenters.** Extensions can register headings and structured bodies with
  `registerToolPresenters` from the `/theme` entry of Lune Core. An expanded tool card shows its body
  once as partial and final results arrive.
- **Extensions can speak on the spine.** In the `narrative` tool display, another extension can
  open or close a turn, or speak up in between, with a name of its own beside `YOU` and `SKILL`.
  Lune Goal uses it for rows such as `├─ GOAL ✧ waiting until 14:32`. A message takes part as
  a `ThemedCard` with `renderVoice`, and a tool call through `voice` in its presenter's heading.
  With `told`, a presenter can also name its calls, such as `Set 1 wakeup`.
- **Record cards and theme tokens.** Extensions can show collapsible records as a `ThemedCard` with
  `renderRecord`, and use the theme's stage colors, ink, borders and surfaces in their own panels with
  `luneThemeTokens`.
- **Floating composer banners.** A `ComposerBanner` of another extension stands above the input box
  as part of its frame. The raised strip lines up with the editor and shows right-aligned status
  when space allows.
- **Labels on the input box.** Another extension can keep a short label at the right end of the
  input box's bottom edge, so its state needs no row of its own. Lune Goal shows
  `GOAL ✧ waiting until 14:32` there while no Dock is on. The label is registered with
  `registerComposerLabel`.

### Changed

- **BREAKING:** **Pi 1.11.0 or newer.** The theme changes parts of Pi that differ from version to
  version, and it is tested with this one. Update Pi first, or stay on Core Theme 0.2.0.
- **Live presenter execution ids.** Tool presenters receive the current execution id when the host
  has one, so an extension can update a live tool row for that exact call without replacing Core
  Theme's own status, summary or layout.
- **Narrative tool display by default.** With Core theme enabled, **Style · Tool display** now
  starts in `narrative` mode when no choice has been saved. A saved `on` or `off` is kept.
- **The `on` tool display is now legacy.** It still works, but new display features only come to
  `narrative`, and a later release removes `on`.
- **Lune Core Night and Day.** Lune Core Dark and Light are now Lune Core Night and Lune Core
  Day: a black or cool moon-white canvas, neutral surfaces and a neutral prompt border, with
  blue kept for the crescent, focus and links. Header keys and the tagline are neutral too.
  The theme names `pi-core-dark` and `pi-core-light` stay the same, so saved settings keep
  working.
- **Stage colors in tool rows.** Tool names show the kind of action across six stages (`thinking`,
  `search`, `read`, `edit`, `run` and `agent`), covering built-in, shell, subagent, question,
  search and memory tools in both individual cards and grouped call-list headers. Running marks
  and the running count stay neutral instead of blue, while waiting states render `?` and
  `N waiting` in warning color. Individual call rows rely on their leading status mark without
  duplicating `[X] failed` / `[?] waiting` / `cancelled` tags. All ten bundled palettes define
  explicit stage, surface and control-border tokens; external Pi themes fall back to syntax and
  theme roles.
- **Lunar Spine transcript layout and `YOU ❯` messages.** A user message opens its turn's spine as
  `╭─ YOU ❯`, on the terminal's own background and with the time it was sent on the right, and
  keeps Pi's OSC 133 prompt zones and Markdown links. Its `YOU ❯` mark rises from the accent color
  to moonlight like the skill label. The rail starts in the accent color, so your
  message stands out while you scroll, and fades to grey on its way down into the reply.
  In the `narrative` tool display, a message sent while the agent works joins the turn as
  `├─ YOU ❯`, with the rail above it brightening toward the accent color, so the turn keeps one
  thought heading and one closing total. Assistant turns connect thinking, tool rows, tool groups
  and diffs along a continuous vertical spine (`◐` → `│` → `╰─`) into indented replies, with
  right-aligned tool metadata and `[+] more` / `[-] less` disclosure hints.
- **Lune design language across the interface.** Open cards and expanded tool groups sit on the
  raised surface in one continuous frame; hovered rows and disclosure hints use body text on the
  active surface instead of blue. Cards open with `[+] more` and `[+] more output · open full output`
  / `[+] more diff · open full diff`, show `[-] less` while open, and open long call lists with
  `[+] N more calls`. Active thinking animates its `✻ Thinking` header at 30fps. Group attention
  counts render clean `N failed` / `N waiting` labels without duplicate bracket prefixes.
  Input/output and diff headers use uppercase muted labels with `borderMuted` hairlines, GitHub
  admonitions use `[i]`/`[+]`/`[!]`/`[X]` markers, header
  shortcuts show their keys in body text, and the `/context` browser uses high-emphasis ink
  headings, rounded borders, six stage category colors and Dock-matching usage meter thresholds.
- **Thinking follows the active theme's accent color.** The animation blends into the accent
  color, and the completed title uses the same color. This also applies when inheriting the Pi
  theme.
- **Tool heading colors and weight.** Tool groups and composite calls inherit a shared stage
  color. Mixed stages use the theme's tool title color. Standalone tool names are bold, and
  nested call rows stay regular weight.
- **Activity and record headings.** Activity headings inherit a stage shared by their entries.
  Extensions can set the stage on an activity or an individual entry. Record headings display
  stage colors in bold.
- **Long conversations reuse finished rows.** Streaming responses leave unchanged Markdown
  and message timestamps in place. The theme also skips Markdown transformations until the
  response finishes.

- **Theme settings in groups.** Style, Diff and UI are now headings in `/lune-core-settings`
  instead of a prefix on every label. In the `narrative` tool display the panel turns like a wheel,
  with Core 0.3.0.
- **Pick a palette from a list.** Enter on **Color palette** now opens the list of palettes, with a
  preview of the highlighted one, instead of switching to the next one right away. Enter in the list
  saves, and Escape keeps the palette you have.

### Removed

- **Compact tool display.** **Style · Tool display** no longer offers `compact`, since `narrative`
  sums up each round of tool calls better. A saved `compact` becomes `narrative` on the next
  start. This upgrades every saved Theme settings file, and Core Theme 0.2.0 rejects upgraded
  files: to go back to it, remove `lune-settings/pi-core-theme.json` first.
- **Unused parts of the diff view.** Its code for formats and options that neither Pi nor a Lune
  package uses is gone, which leaves about a third. Diffs look the same, except that `⋮` marks
  left-out lines on terminals under 18 columns. The undocumented environment variable `DIFF_THEME`
  has no effect anymore.

### Fixed

- **Split diffs of long replacements show the new text.** When most of a long file was overwritten, the
  new side of its diff could show line numbers without their text.
- **Diffs keep emoji and rare characters whole.** An edit that replaced one emoji by a similar one,
  such as 😀 by 😁, showed `��`.
- **Long pasted commands no longer crash Pi.** Pasting a text of more than about 255 characters that starts with `/` or `~/`, such as a long slash command, made Pi exit. The paste is now ordinary text.
- **`/context` counts lune-memory recall as Memory.** The `lune-memory-context` prompt section
  was counted and shown under System prompt. It now appears under Memory, after the project
  instruction files.
- **Leaving narrative keeps each call by its thinking.** Switching **Style · Tool display**
  from `narrative` to another choice left the earlier tool calls stacked together, with
  their thinking blocks and messages all below them. Each call now returns to its place
  after the thinking or message it followed.
- **Links in regular mode lose their permanent underline.** Starting with Pi 1.10, Markdown
  links stayed underlined even when the pointer was elsewhere. Links remain clickable, and
  fullscreen mode still underlines only the hovered link.
- **Fullscreen starts with Pi 1.11.** Pinned messages now measure nested transcript rows
  without joining the whole conversation. Scrolling still pins the nearest earlier question.
- **Pi handles bare URLs and Markdown file links.** On Pi 1.11, link targets stay as written
  for session-relative paths and Show link URLs. Lune still links inline code and tool output.
- **Answered questions stop waiting in the transcript.** A pending tool row whose subject a later
  record settles now shows the settled state and verb instead of keeping its waiting detail.

## [0.2.0] - 2026-11-28

### Added

- **Claude Code, Cursor and Codex palettes.** Three dark palettes follow the look of these
  tools: clay orange on warm charcoal, pastel syntax on graphite, and cyan and magenta on
  black. Each is a standalone Pi theme (`pi-core-claude-code`, `pi-core-cursor`,
  `pi-core-codex`) and appears under **Style · Color palette**.
- **Cmd+click paths and links.** When the terminal supports OSC 8 links, explicit Markdown
  file links, inline-code paths and path-tool headings open existing files and directories.
  URLs in messages and tool output also become links. Links have no underline until the
  pointer is on them. Terminals without OSC 8 support show the same text as before.
- **Loaded agents at startup.** With Lune Subagent loaded, an `[Agents]` section below
  Pi's loaded-resource lists names the reusable agents available to the session. It follows
  the active theme, startup visibility and expansion controls, and stays hidden when empty.

### Changed

- **Palette background off by default.** A Lune palette now leaves the terminal's own
  background and text colors in place unless **Style · Palette background**
  (`paletteBackground`) is turned on, so enabling the theme no longer repaints the
  terminal. Turn it on when a palette's page colors matter, such as a light palette on a
  dark terminal profile.
- **Context presentation.** The centered browser is capped at 100 columns and 24 rows,
  with a Pi usage header and category values that follow the active theme. The solid
  composition bar includes remaining capacity calculated from the category estimates;
  adjustment rows, repeated totals and explanatory footer text are removed.
- **Context browser controls.** `/context` follows Shell Inspector's pane controls:
  Up/Down or the left-pane wheel selects a category, while the right-pane wheel,
  Shift+Up/Down and Page Up/Down scroll its content. Context and full-output text wrap
  to the pane width; horizontal scrolling and Tab navigation are removed, and context
  content is no longer truncated.
- **Header shows `@ files and sessions`.** The second hint row advertises `@` completion,
  which Core extends with earlier sessions, in place of the model picker
  key. That key moves to the expanded shortcut list as `select model`.
- **Explicit file references.** Bare paths in prose and tool output now stay plain text,
  avoiding filesystem checks for arbitrary logs and code. Use an inline-code path or a
  Markdown file link for a clickable reference; path-tool headings and URLs remain linked.
- **Core 0.2 dependency.** Require `@lune_99/pi-lune-extensions-core@^0.2.1`. The earlier
  `^0.1.0` range excluded Core 0.2, so an installation kept Core 0.1.0 beside the newer Core
  that other Lune packages load.

### Fixed

- **Context accounting.** `/context` uses Pi's context usage API for the same total and
  percentage as Dock, preserving zero and unknown values. Categories use Pi's token
  estimator, merged system sections and complete current tool declarations, so replaced
  sections and removed tools are no longer counted from history.
- **Codemode code flash while streaming.** A collapsed codemode card showed the streamed
  script as raw code, then replaced it with the call tree when the first nested call
  started, so the card flashed and jumped. The collapsed card now keeps its heading and
  adds one row per call; expand the card to read the script.
- **Codemode cards counting themselves as a call.** A codemode script that called no
  tools, for example one that only used `ALL_TOOLS`, `searchTools()` or `text()`, showed
  `1 call` with no call row under it, because the heading counted the codemode call
  itself. The heading now counts only nested calls and shows `0 calls` for such a script.
- **Screen jumps while tools run.** Collapsed cards and tool groups showed live output under
  running calls, then removed it when the calls finished, so in fullscreen the whole
  transcript moved up and back down. Collapsed call lists with more than five calls also
  jumped from their newest calls back to the first ones when they finished, and a failed
  card added an error row. Collapsed cards now keep one row per call, show a failure on the
  heading, and call lists keep their newest calls; expand a card to follow its output.
- **Underline on every copy of a path.** Pointing at a link underlined every link with the
  same target, so the same path in a tool call or a user message was underlined too. Now only
  the link under the pointer is underlined, with all rows of a link that wraps.
- **Slow frames outside fullscreen.** Outside fullscreen, Pi passes the whole transcript to
  every frame, and removing link underlines re-parsed every row each time, so frames in long
  sessions took about four times as long, including 30 times a second while thinking. Rows
  without a hovered link now reuse the previous frame's result.
- **URLs in inline code were not clickable.** A URL written as inline code, such as
  `https://example.com/path`, stayed plain code text. A span that holds exactly one complete
  `http(s)` URL is now a link and keeps its code style. Commands that contain a URL, code
  blocks and domains without `http(s)://` stay unchanged.

## [0.1.0] - 2026-10-16

### Added

- **Independent Lune appearance.** The theme ships as its own Pi extension, so
  `@lune_99/pi-lune-core` and its consumers no longer install appearance code. A
  default-off `Core theme` switch (`lune-core-theme.enabled`) heads the `Theme`
  section of `/lune-core-settings` and controls every change below.
- **Lune header.** The ice-blue pixel moon, `L U N E` wordmark, theme/Pi versions and
  configured shortcuts fit in five lines and reflow in narrow terminals. Expanded
  startup help follows Pi's tool-output toggle.
- **Moonlight palettes.** `pi-core-dark` and `pi-core-light` are built from the
  header's moon gradient, with sea-glass, rose and pale-gold status tones; thinking
  levels and diff tints follow the same palette. Disabling the theme restores the
  preceding palette, including after `/reload`.
- **Lune tool cards.** `on`/`compact`/`off` display modes render cards, call trees,
  groups and live thinking with one row vocabulary: a moon-phase mark while running,
  `●` when done or failed and `○` when cancelled. Collapsed cards take one row ending in
  `click to show more`; rich edit/write diffs and a full-output browser cover the rest.
- **Markdown and `/context`.** Additional Mermaid dialects, GitHub admonitions and bare
  URLs render while the theme is on, and `/context` browses context usage by category.
- **Theme renderer protocol.** While the theme renders tools, it publishes an
  activity-card renderer under `Symbol.for("nouvelle-lune.lune-theme-renderer.v1")` for
  surfaces Pi's tool-renderer chain does not reach, such as custom messages.
  Consumers keep their own renderer for when it is absent. Passing a stable `key` makes the
  card clickable: its heading and hidden-output rows open it, and clicking an open card closes
  it, like a tool card. An open card shows the last `expandedOutputMaxLines` of each entry's
  output, then `… more output · click to view full output`, which opens the full-output browser.
  An entry whose `output` is only a retained tail can name its complete log in `fullOutputPath`;
  the browser then reads that file.
- **Five more palettes.** Aurora, Eclipse and Nebula (dark) and Dawn and Mist (light) join
  Lune Core Dark and Light under **Style · Color palette**. Each has its own crescent
  gradient, which also tints the header moon and thinking levels, and is a standalone Pi
  theme (`pi-core-aurora`, `pi-core-eclipse`, `pi-core-nebula`, `pi-core-dawn`, `pi-core-mist`).
- **Visual README.** Introduce the extension with feature highlights, npm installation steps and previews rendered from its real TUI components. Regenerate the SVG and PNG assets with `npm run docs:images`.

### Changed

- **Published Core dependency.** Require `@lune_99/pi-lune-core@^0.1.0` from npm instead of a sibling checkout. Core remains a mandatory runtime dependency for shared infrastructure and settings.

- **Command-chain summaries.** Tool cards render a pipeline as one command, skip `cd` and
  bare `echo` labels, and stop reading heredoc bodies as further commands, so a long inline
  script no longer hides the commands after it or exhausts the scan limit. Whole commands
  are shown while they fit the 80-column budget, which keeps the hidden-command count from
  being clipped, and `+N args` now agrees in number.
- **Summary caching.** Command summaries are cached per command string so cards stop
  re-summarizing multi-KB scripts on every frame; the cache clears at 64 entries.
- **Startup header reads global settings.** The header decision runs before Pi resolves
  project trust, so `enabled` and `showStartupHeader` come from the global value
  (`readGlobalSettings`) and ignore project overrides for that first frame. The rest of the
  theme still follows project overrides in trusted projects. Settings now live in
  `<agentDir>/lune-settings/lune-core-theme.json`.

### Fixed

- **Expanded panels closing on their own.** A panel stays open when the next assistant round,
  its thinking or its text starts; it closes only when clicked or when another card is opened,
  and Pi's own expand toggle is never undone. A card you opened stays open when the next call
  merges it into a group, and when Pi rebuilds the transcript after compaction or tree
  navigation.
- **Native header flash at startup.** Pi renders its own header before any extension
  receives `session_start`, so the Lune header used to appear one frame late. It now
  replaces the native header as Pi adds it, so the first frame is already Lune's. Pi's
  header stays whenever the theme or `showStartupHeader` is off, or the Pi internals it
  relies on are missing. `/reload` and the palette still apply at `session_start`; set
  Pi's own theme to `pi-core-dark` to avoid a palette flash at startup.
- **Native flash on reload.** Pi resets extension UI and re-applies its saved theme
  between the outgoing and incoming instances, so the native header and palette covered
  the whole rebuild after `/reload` or a session replacement. The outgoing instance now
  leaves its appearance in place, the reset and theme re-apply are countered before a
  frame renders, and the incoming instance adopts it instead of rebuilding it.
- **Dark and light palettes looking swapped.** Pi themes leave the page background to the
  terminal, so `pi-core-light` on a dark profile showed dark text on black, and
  `pi-core-dark` washed out on a light one. While a Lune palette is applied, the theme now
  sets the terminal's default background and text to the palette's (OSC 11/10) and restores
  the profile's colors when the palette is turned off or Pi exits. Turn
  **Style · Palette background** (`paletteBackground`) off to keep the terminal's colors.
- **Style resets in clipped summaries.** Summaries clip plain text instead of
  `truncateToWidth`, whose trailing ANSI reset ended the card's own styling early.
- **Lag in long sessions.** Moving the pointer in fullscreen no longer re-renders every
  collapsed tool group, and `edit`/`write` `+N -M` summaries are computed once per result
  instead of on every re-render, so hovering, startup and theme changes stay fast as history
  grows. The thinking animation now runs at 30 fps through Pi's render throttle instead of
  forcing 120 full-transcript renders per second.
