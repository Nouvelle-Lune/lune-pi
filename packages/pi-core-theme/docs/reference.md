[Back to the README](../README.md)

# Pi Lune Core Theme

Opt-in Lune appearance for Pi: the ice-blue pixel-moon header, ten palettes, Lune
tool cards and call trees, rich edit/write diffs, Markdown enhancements and a `/context`
inspector. It is an independent extension built on
`@lune_99/pi-lune-extensions-core`'s Settings and Panel infrastructure, so Core and its
other consumers never install appearance code they do not use.

## Install

```sh
pi install npm:@lune_99/pi-core-theme
```

## Enable the theme

`Core theme` defaults to **off**, so installing the package changes nothing until you
turn it on. Open `/lune-core-settings core-theme` (the **Theme** tab) and enable its
first field to use the Lune pixel-moon header, theme/Pi versions and shortcuts, compact
tool cards, rich edit/write diffs, Markdown enhancements and fullscreen interactions.
Changes apply immediately; turning it off restores Pi's native header, tool renderers
and preceding color palette. The switch uses the usual global/project scopes
(`pi-core-theme.enabled`) and controls every appearance change below. The header uses
Pi's native Theme styling and configured keybindings; expanding tool output also expands
startup help. Its brand pixels keep their ice-blue palette unless a Lune palette tints them.
When Lune Subagent is loaded, `[Agents]` below Pi's loaded-resource lists shows the
session's reusable agent names. It uses the same styling, wrapping and expand toggle
as those lists, respects quiet startup, and is hidden when no agents are loaded.

## Appearance options

The same **Theme** tab lists the palette and the header under **Look**, and how the work is told
under **Transcript**, whose **Diffs** and **Cards** pages hold the finer settings:

| Page       | Setting            | Key                       | Default         | What it does                                                        |
| ---------- | ------------------ | ------------------------- | --------------- | ------------------------------------------------------------------- |
| Look       | Color palette      | `palette`                 | `inherit`       | See the palettes below                                              |
| Look       | Palette background | `paletteBackground`       | `false`         | Paints the terminal in the palette's colors; needs a Lune palette   |
| Look       | Lune header        | `showStartupHeader`       | `true`          | The moon and the main keyboard hints                                |
| Transcript | Tool display       | `mode`                    | `narrative`     | `narrative`, `on` (legacy cards) or `off` (native Pi tools)         |
| Transcript | Auto-expand diffs  | `autoExpandDiffs`         | `false`         | `narrative` only: shows the diff under every settled edit and write |
| Transcript | Image placeholders | `imagePlaceholders`       | `true`          | Shows image files as `[Image #n]`                                   |
| Transcript | Mouse interactions | `fullscreenMouse`         | `true`          | Clicks open and close rows in fullscreen                            |
| Diffs      | Open length        | `expandedPreviewMaxLines` | `40`            | The most lines an open diff shows                                   |
| Diffs      | Closed edits       | `editDiffCollapsedLines`  | `24`            | `on` only: diff lines on a closed edit card; 0 shows only counts    |
| Diffs      | Closed writes      | `writeDiffCollapsedLines` | `0`             | `on` only: diff lines on a closed write card                        |
| Diffs      | Layout             | `diffViewMode`            | `auto`          | `split`, `unified`, or `auto` by width                              |
| Diffs      | Split from         | `diffSplitMinWidth`       | `120`           | The width from which `auto` splits                                  |
| Diffs      | Indicators         | `diffIndicatorMode`       | `bars`          | `bars`, `classic` plus and minus, or `none`                         |
| Diffs      | Wrap lines         | `diffWordWrap`            | `true`          | Wraps long lines instead of cutting them                            |
| Cards      | Input              | `expandedInputMaxLines`   | `5`             | The most input lines of an open card                                |
| Cards      | Output             | `expandedOutputMaxLines`  | `10`            | The most output lines of an open card                               |
| Cards      | Preview            | `previewLines`            | `5`             | Lines of a closed card, and of each call inside an open one         |
| Cards      | Summary width      | `toolLabelClip`           | `80`            | The most columns of a command, path or other call summary           |
| Cards      | Surface            | `expandedCardBackground`  | `userMessageBg` | The palette color behind open cards                                 |
| Cards      | Native tools       | `excludeRenderers`        | `[]`            | Tools that keep Pi's own look                                       |

The tab hides settings that do nothing in the display you chose; their stored values stay. A later
release removes the legacy `on` display and its two settings.

- **Narrative display:** one row per kind of action between the replies. A narrative row sits on the
  spine and reads like `● Read 3 files   greet.ts, app.ts ×2, +1`: its mark takes the color of its stage, the
  names of failed calls turn red, and failed, waiting or running counts stand on the right.
  Everything about a background shell or a subagent, from its start to its closing notice, shares
  one row under its label. A read that loads a skill is told apart from the files read, as
  `├─ SKILL ✦ commit, test-writer`: the lead stays grey while the skill loads, then rises from the
  accent color to moonlight, and `SKILL ✕` marks one that failed. Blank rows set it off above and
  below, their rail halfway between the accent and the grey spine. Reading any `SKILL.md` counts, as
  in Pi's own cards; a skill Pi has loaded goes by its own name, any other by its folder.
  With [Lune Memory](https://github.com/Nouvelle-Lune/lune-memory#readme) loaded in Pi, calls that use
  it get rows of the same kind: `├─ MEMORY ❖ searched upload retry`, `read` for the pages it opened,
  and `saved`, `updated` or `retracted` for its notes. A command that also does other work keeps its
  own row, with `❖ memory` on the right. Without Lune Memory these calls read as any other.
  `[+] more` on the first row lists each call and notice in the order it
  came, with what each loaded skill is for. The last row shows what the turn is doing now, with the elapsed time. Edit and write calls
  keep their own heading, and `[+] more` opens the diff under it. With **Auto-expand diffs** on, a
  diff opens by itself once its change is done; `[-] less` closes that one, and it stays closed.
  Failed changes and those without a recorded diff have none to open. A settled thought shows only its `Thought for 12.4s` heading. The row
  that closes a turn shows a colored cell for each call and the turn's totals, such as
  `╰─━━━━━━──── 22 calls · 3 files changed +13 -4 · 2 failed · 1m 12s`; a narrow terminal keeps
  only the totals. Pi's tool-output toggle still opens every card. A compaction is a row of the turn
  it falls in, `◇ Compacted 241k tokens`, and `[+] more` opens its summary; a branch summary keeps
  Pi's box and ends the turn.
- **Diffs:** automatic/split/unified layouts, inline changes, syntax highlighting,
  indicators and wrapping.
- **Transcript:** bounded input/output previews, compact call trees, Lunar Spine turn framing and fullscreen mouse
  interactions. A user message opens its turn as `╭─ YOU ❯` (`❯` on narrow terminals), with the time
  it was sent on the right, and keeps Pi's OSC 133 prompt zones and Markdown links. Its `YOU ❯` mark
  rises from the accent color to moonlight like the skill label, and its rail starts in the accent
  color and fades into the grey rail of the reply. Absolute image paths outside code
  show as `[Image #n]`, by the same number as in the input box and the tool rows, unless
  **Transcript · Image placeholders** is off. One sent while
  the agent works joins the turn as `├─ YOU ❯` in the `narrative` tool display, and the rail above
  it brightens toward the accent color. There a skill called
  with `/skill:name` heads the message as `╭─ YOU ❯ ✦ name`, with your words below it; a click on
  the name or Pi's tool-output toggle opens the skill's text beside the rail. A message of more
  than 12 lines folds to its first 8, beside a dotted rail. In fullscreen, the message of the turn at the top of the
  screen stays there in up to three rows of its own once it scrolled off; screens under 16 rows and
  regular mode pin nothing. Assistant turns connect
  thinking, tool calls, tool groups and diffs along a continuous vertical spine (`◐` → `│` → `╰─`)
  into indented replies, while pure-prose replies lead with `◐`. Every collapsed card, group and thinking block is one heading row
  ending in a flush-right dim `[+] more` hint, and an open one shows `[-] less`; a hovered hint turns
  to body text on the active surface. Results summarize on the heading (`40 lines`,
  `+2 -1`). Groups and codemode show the call total with any running, waiting, failed or
  cancelled counts, with up to five call summaries underneath. While tools are
  running, this window follows the latest calls so each new invocation becomes
  visible. A clickable `[+] N more calls` row opens the complete list. Clicking the content of any expanded tool, group or thinking panel
  closes it. A hidden-output tail row (`[+] more output · open full output` or
  `[+] more diff · open full diff`) opens a separate full-output browser with wheel,
  page scrolling and text wrapped to the pane width; Escape closes the browser. Scrolling, copy and close
  shortcuts share a plain bottom footer, separated from output as in Shell inspector.
  Archived native bash and codemode output is read from its complete output file.
  Commands use concise argument summaries, with status and duration directly beside
  the command. Headings and tree rows share one mark: a moon phase in a neutral color that
  turns while running, `?` for waiting (warning color), `●` for done (success color) or failed (error color) and
  `○` for cancelled; individual rows signal their state with that mark alone instead of repeating a status tag, and composite headings give failures priority. Tool names stay
  unchanged and take a stage color that names the action, not its outcome: `read`,
  `memory_location` and `subagent_status` for read; `grep`, `find`, `ls`, `web_search` and
  `tool_search` for search; `edit`, `write` and note-writing tools for edit; `bash`,
  `powershell`, background shell and `codemode` for run; and subagent, question and goal
  coordination tools for agent. Other tools keep the tool title color. All ten bundled
  palettes define explicit stage colors; external Pi themes fall back to the nearest syntax
  and theme colors. Expanded cards list arguments as aligned key/value rows. Codemode shows its script only when expanded;
  collapsed, it adds one row per nested call as calls arrive. It merges live call events
  with partial results and keeps nested edit/write calls as summaries. Nested tool
  progress updates repaint immediately; expanded call ledgers show bounded child
  output previews and link hidden lines to the full-output browser. Expanded cards and
  groups follow the latest lines of partial output; collapsed ones add no output rows, a failed
  collapsed card shows its error on the heading, and their call lists keep the newest calls, so finishing a call does not move the transcript. Thinking's run assembly,
  plain-text preview and latest summary-stage selection work as follows:
  streaming text takes precedence over stale OpenAI signatures, while completed
  signatures select the final compact summary. Collapsed thinking follows the latest
  text, and expanded thinking retains every stage and updates live. Empty thinking
  has no expansion hint and reserves its row before the first token arrives. Active
  thinking animates its `✻ Thinking` header at 30fps, blending from the thinking text
  color to the active theme's accent. The completed title uses the accent color. Tool
  activity refreshes every 300 ms.
  A mouse-expanded card stays open while the agent keeps working and when Pi rebuilds the
  transcript; it closes when clicked or when another card is opened, and panels opened with
  Pi's expand toggle stay open. Dragging and jump-to-latest navigation remain native Pi behavior.
  Input/output and expanded diff rendering use their configured line budgets. Standalone
  edit/write results use rich diffs; unchanged overwrite context is folded, and large
  replacements retain a bounded diff preview. Completed cards and groups reuse cached
  layouts, and thinking animation reuses its text layout between token updates.

The following are enabled automatically with Core theme and have no separate settings:

- **Markdown:** additional Mermaid dialect fences, GitHub admonitions, clickable bare
  URLs and terminal-safe numbering. Code and existing links keep their text.
- **Links:** when Pi detects OSC 8 link support (for example in Ghostty, iTerm2,
  WezTerm or Kitty, or with `PI_HYPERLINKS=1`), explicit references to existing files
  and directories become `file://` links: Markdown links to local paths, inline code
  naming one path such as `src/index.ts:12` or `README.md`, and path-tool headings.
  Relative paths resolve from Pi's working directory; explicit references outside it,
  such as temporary reports or home-directory configuration files, also work. A `:line`
  or `#anchor` suffix stays in the text, but the link opens the file itself.
  Bare paths in prose and tool output stay plain text, including logs, search results,
  directory listings, source code and diff bodies. They are not scanned for existing
  files. URLs in messages and tool output remain clickable, as does an inline code span
  that holds exactly one complete `http(s)` URL; commands that contain a URL and domains
  without `http(s)://` stay plain. Existing full-output browser actions are unchanged. Missing paths do not gain `file://` links; existing
  Markdown link syntax is left for Pi to render, including unresolved targets. Remote
  URI and UNC-style network paths are not reinterpreted as local references. In fullscreen
  mode, Pi opens a link on a plain click.
  Links have no underline. In fullscreen mode with mouse tracking on, the link under the
  pointer is underlined, including the rows of a link that wraps, but not other links with the same target. In other modes, the terminal shows its own hover, for example
  while Cmd is held in Ghostty.
- **Context:** `/context` shows Pi context usage separately from estimated category
  sizes, with browsable System prompt, Memory, Skills, Tool definitions, Tool results
  and Messages categories. Memory holds the project instruction files and the recall that
  lune-memory adds to the prompt. The overview and category documents also show per-tool
  token estimates (covering active tool definitions, assistant tool calls in Messages,
  and Tool results) and a custom message type breakdown (including shell notifications
  such as `background-shell-notification`, inside Messages), explicitly labeled as
  non-overlapping subsets that are not double-counted, alongside a short note explaining
  how local estimates relate to Pi's reported usage. A persistent usage meter, category
  token counts and an overview chart use the active theme's colors and update when the
  palette changes.
  The centered panel is capped at 100 columns and 24 rows and adapts to smaller terminals.
  Header usage, percentage and available capacity come directly from Pi, matching Dock.
  The colored bar spans the full context window, with remaining capacity calculated
  from the category estimates. Category values use Pi's token estimator over its
  current projected messages, merged system prompt and complete tool declarations.
  Unknown Pi usage stays unknown, including after compaction before a new reply.
  Up/Down, a category click or the left-pane wheel switches
  categories, as in Shell Inspector. The right-pane wheel, Shift+Up/Down, Page Up/Down
  and Home/End scroll the selected content, which wraps to the pane width without
  preview truncation. `c` copies the complete category and Escape closes the browser.

Appearance options use the `pi-core-theme` Settings namespace with the usual
project/global precedence, stored in `<agentDir>/lune-settings/pi-core-theme.json`
(`~/.pi/agent` by default, or `PI_CODING_AGENT_DIR`) and
`<project>/.pi/lune-settings/pi-core-theme.json`. Project values apply only in trusted
projects. Pi draws its startup header
before the project is known, so the header's on/off switch (`enabled` and `showStartupHeader`)
is read from global settings; a project override takes effect for the rest of the theme but not
for that first header.
The **Core theme** switch remains the default-off master activation control.
If you previously saved Markdown/context overrides, remove `markdownEnabled`,
`mermaid`, `admonitions`, `linkifyUrls`, `normalizeTypography` and
`enableContextCommand` from the `pi-core-theme` namespace; these options no
longer exist.

Choose a palette under **Look · Color palette**, or select its theme name through Pi's
native theme selector:

| Label                 | Theme name            | Appearance |
| --------------------- | --------------------- | ---------- |
| Lune Core Night       | `pi-core-dark`        | dark       |
| Lune Core Day         | `pi-core-light`       | light      |
| Lune Core Aurora      | `pi-core-aurora`      | dark       |
| Lune Core Eclipse     | `pi-core-eclipse`     | dark       |
| Lune Core Nebula      | `pi-core-nebula`      | dark       |
| Lune Core Dawn        | `pi-core-dawn`        | light      |
| Lune Core Mist        | `pi-core-mist`        | light      |
| Lune Core Claude Code | `pi-core-claude-code` | dark       |
| Lune Core Cursor      | `pi-core-cursor`      | dark       |
| Lune Core Codex       | `pi-core-codex`       | dark       |

Each palette is built around its own five-step crescent gradient, which also tints the
header moon and thinking levels, and keeps separate success, error and warning tones.
**Inherit Pi theme** keeps the current palette without changing it.

Pi themes only color text and cards; everything else shows the terminal's default
background, so a light palette on a dark terminal profile would read as dark text on
black. While the theme applies a Lune palette, **Look · Palette background**
(`paletteBackground`, off by default) sets the terminal's default background and text
colors to the palette's (OSC 11/10) and restores the profile's colors (OSC 111/110)
when the palette changes to **Inherit**, the theme turns off or Pi exits. Terminals
without OSC 11 support keep their own colors, and a palette chosen through Pi's native
theme selector does not paint the background.

Standard `mermaid` fences follow Pi's **Mermaid diagrams** setting; choose **final**
there for stable streamed replies. Additional dialect fences such as
`sequencediagram`, `classdiagram` and `statediagram-v2` always render after the reply
finishes.
Write diffs capture a bounded UTF-8 preimage through Pi's native write operations;
external write tools keep their ownership, and older results without preimages keep
normal output instead of displaying fabricated diffs.

## Other extensions

The theme also draws the messages, tool rows and labels of extensions that take part, such as the
other Lune packages. Those extensions keep their own look while the theme is off. How to take part is
described in Core's
[theme guide](https://github.com/Nouvelle-Lune/lune-pi/blob/main/packages/pi-lune-extensions-core/docs/theme.md).

- **Cards.** A message can be a call tree or a row that opens. The heading's `[+] more` and any
  hidden-output row open it, and a click on an open card closes it. Its output is capped like a tool
  card's, with a row that opens the full-output browser. In the `narrative` tool display each is a
  row on the spine, such as `● Tool review   −14 calls` or `● Questions answered   Storage`.
- **Extensions that take no part.** In the `narrative` tool display their messages stay on the line
  of the turn too. A message without a look of its own is a row with the extension's name, such as
  `● subagent-notify   Task completed`, and a longer text stands below the name. Nothing is hidden up
  to 12 lines; a longer one folds to its first 8, as a message of yours does, and `[+] more` opens
  the rest. One that draws itself keeps its look beside the line, with a grey `●` where it starts,
  and is never folded. Their tools are told as `● Called 1 tool`, with the tool's name. The other
  displays keep Pi's look for messages.
- **Voices.** In the `narrative` tool display a message or a finished call can speak on the spine, as
  `├─ NAME ✧ what it says`. One that heads the work below it stays at the top of the screen in
  fullscreen, like a message of yours. One that ends the work above it closes the turn with its totals.
- **Compaction.** While Pi compacts, the whole top edge of the input box shows it:
  `◇ Compacting… 241k tokens · 8.1s · Esc cancel` in the middle, with light running into the `◇` from
  both corners. When Compaction's Tool Review goes first, the edge reads
  `◐ Reviewing 53 calls… 29/61 · 3.0s · Esc cancel` and fills from both corners as the requests are
  answered. The time covers both, and a retry adds `retry 1/3`. A narrow terminal leaves out the
  tokens first, then the key and the time.
- **Labels.** The input box carries short labels at the right end of its bottom edge, such as
  `╰──── GOAL ✧ waiting until 14:32 ──╯`. A Dock attached to the box takes this edge.

## Development

```sh
npm install
npm run typecheck
COLORTERM=truecolor npm test
npm run dev
```

`npm run dev` loads only the installed Core dependency's Pi entry and the theme,
keeping the shared settings command available. Thinking color
assertions expect a truecolor terminal. Format changed files with `npm run format` at the
repository root.
