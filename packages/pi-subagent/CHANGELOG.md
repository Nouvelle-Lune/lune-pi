# Changelog

All notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Changed

- **BREAKING: Definitions cannot name main-session tools.** A run never had working `goal`, `wakeup`, `ask_user_questions`, `withdraw_user_questions`, `background_shell` or `kill_background_shell` tools, yet some could be selected. A definition that names one of them or a subagent tool is now reported as not loaded, and a start that selects one fails at once. Remove these names from `tools`: a run asks with a `needs_input` report and keeps Pi's own `bash`. Names in `defaultTools` need no change; runs leave them out.
- **Unknown fields are rejected.** The subagent tools and the run's `report` tool used to drop a misspelled or invented field without a word; only `subagent_start` rejected it. The call now fails and names the field. An optional field sent as `null` still counts as left out.
- **Runs are prompted to set a timeout for long commands.** Pi's `bash` has no default timeout, so a command that never ended kept a run from reporting. The guide that every run gets now asks for a `timeout` that fits the command. Nothing is ended by default; see [Long commands](docs/reference.md#long-commands).
- **Shorter tool texts.** Instructions that the subagent tools and the run's guide gave twice are now given once, and the agent settings are described only when agents exist.

### Fixed

- **Checking an unchanged run no longer looks like progress to Goal.** `subagent_status` still shows elapsed time and marks untrusted reports with fresh tags. Neither change by itself resets the stalled-round counter.
- **Waiting no longer conflicts with a goal or a one-shot session.** The main agent was always told to end its turn to wait for a report. With an active goal that made the goal continue at once, and in print or JSON mode it ended Pi and lost the report. The goal's own rules for waiting now take precedence, and a one-shot session is told not to delegate work that it would only wait for.

## [0.3.0] - 2026-12-25

### Added

- **Archive finished runs.** The `subagent_archive` tool and the `a` and `A` keys in `/agents` hide settled runs from the run lists. An archived run no longer counts in the Dock and no longer shows in the `subagent_status` list. `/agents` keeps it behind an `<n> archived` row. Sessions and reports stay, and a message to an archived run restores it. A worktree is removed only when nothing in it differs from its base commit, untracked and ignored files included; the next message to the run creates it again. The archive follows the session branch.
- **Custom agent shown in /agents.** A custom agent's run has an Agent row below its heading, with the agent's name and `project` for a project agent, for example `Agent test-writer · project`. The run list keeps the same marks for every run. Runs that earlier versions wrote show the row too.
- **Structured subagent tool results.** The five `subagent_*` tools return typed `details` beside their text: start values, delivery outcomes, run lists and reports, stop state and archived IDs. Core Theme and other surfaces can render them.
- **Core Theme rendering for the subagent tools.** With Core Theme loaded, all five tools draw a semantic heading and expanded card, including a waiting mark for `needs_input` runs. Without Core Theme the tools keep their own renderers. In the theme's `narrative` tool display, everything about a run, from its start to its end-of-turn notice, shares one row, such as `● Worked with 2 agents   …`. A notice that starts a turn shows as `● Heard from 1 agent   …`, and `[+] more` opens it.
- **Preloaded skills.** The `skills` field of an agent definition puts the full text of the named skills in the run's system prompt, so the run follows them without having to find and read them first. A missing skill fails the start. The settings panel and the `create-lune-subagent` skill know the field.
- **Request limit.** `maxRequests` in a definition, or **Request limit** in the Subagents settings, limits the model requests of one turn. At the limit the run is told to report; if it keeps working, it is stopped after three more requests. The notice says that the limit was reached. There is no limit by default.
- **Progress of a running run.** `subagent_status` shows how many tools the current turn has called and which are running now, with their main argument and time.
- **Worktree changes in reports.** The end-of-turn notice of a worktree run gives the worktree's path, its base commit and a one-line summary of changed files, commits and untracked files.
- **`/agents` follows the theme palette.** The inspector uses Core Theme's ink, agent stage and active-surface tokens when it publishes them, and keeps its neutral standalone styling otherwise.

### Changed

- **BREAKING:** **Pi 1.11.0 or newer.** The package accepted Pi 1.3.0 before and is tested with this version. Update Pi first, or stay on Subagent 0.2.0.
- **The session's cost includes its runs.** When a turn of a run ends, its tokens and cost are added to the main session, so Pi's footer, `/session` and Lune Dock show what the work cost in total. These numbers are therefore higher than before. Turns that ended with an earlier version are not added, and neither is the request that chooses the model of an `auto` run.
- **Reports after an interruption show at once.** When you interrupted the main agent, a waiting report went along with your next message, and a notification said so. It now appears in the transcript right away, without starting the agent, which reads it with your next message.
- **Idle runs are unloaded.** A finished run closes its session after 10 minutes, which frees its memory and MCP connections. The next message opens it again with its whole conversation. **Unload idle runs after** in the Subagents settings changes the time, and 0 turns it off. A run that uses a tool of an extension with a shutdown handler stays loaded.
- **Reports are marked as subagent output.** Text that a run wrote reaches the main agent inside a random tag, with a note that a subagent wrote it. A report can therefore no longer pass for your message. The cards in the transcript look the same.
- **The Dock names the agent at work.** With one running run, the Dock shows its title and clock,
  such as `◓ Agents · Review retry policy · 12s`, instead of `1 running`. Several still show as a
  count. The mark turns through the moon's phases, and the item leaves the shared Dock while there
  are no runs.
- **Aligned `/agents` inspector, Dock and notice styling.** The inspector frame uses rounded
  `╭─╮` / `╰─╯` corners with `borderMuted` inner rules, neutral `userMessageBg` selection rows
  with ANSI-safe scrollbars, uppercase detail section rules and body-text/muted footer key hints.
  Running states render in `warning` with `◐`, interrupted runs in `dim` with `○`, and waiting /
  `needs_input` prompts in `accent` (mapping to the theme's `waiting` activity status), matching
  the Dock status markers across panels and notices.
- **Goal tools stay with the main agent.** Runs are no longer offered the `goal` and `wakeup` tools of `@lune_99/pi-goal`. They steer the session you are in, and a run has nothing that could wake it.

### Fixed

- **A copied report is not lost.** `c` in `/agents` put the report into Pi's queue while the agent worked, and Esc emptied that queue.
- **One report arrives once.** With `/compact` during a run of the main agent, a report could reach it twice.
- **A report cannot take the place of what you type.** A report that started a run while Pi was still preparing your message made Pi reject that message, and its text was gone. The report now waits.
- **A theme that fails to draw a notice cannot end Pi.** The notice keeps its plain look instead.
- **No work after shutdown.** A message that was on its way to a run while the main session shut down could open the run again and send a model request. It is now refused.
- **Stop takes effect at once.** Stopping a run in the moment before its first model request had no effect: the turn ran to its end, and the main agent got no notice of it. The turn now ends as `interrupted` without a request.
- **Interrupting a start or a message.** Interrupting the main agent while `subagent_start` or `subagent_send` opened a run's session still started the work. Nothing is started or sent now.
- **Runs after a crash.** A run whose turn was cut off by a crash showed the report of the turn before it, such as a question that was already answered. It now shows the cut-off turn as `interrupted`, with the text it had written so far.
- **Very long reports.** A report had no size limit in the main agent's context. A summary, reason or question over 50,000 characters is now cut, with the path of a file that has all of it.
- **The user's mark is reserved.** A task or message from the main agent that starts with `[From the user]` was treated as yours by the run. It is now refused.
- **MCP tools of a continued run.** A run with the default tools lost the MCP tools that a server exposes directly when it was opened again. It now keeps them.

## [0.2.0] - 2026-11-28

> **⚠️ Breaking: `subagent_start` now requires `task` and starts one run per call.**

### Removed

- **Batch starts.** Remove the `tasks` parameter and batch-specific progress and results from `subagent_start`. Start independent runs with separate calls, which can run in parallel.

### Added

- **Allowed subagent models.** Select multiple models from Pi's scoped models under `/lune-core-settings subagents`. A nonempty selection replaces the session's default allowed list for new runs, including explicit models and auto tiers; clear it to restore Pi's scope. Changes update the tool's model options immediately, without changing existing runs or main-model inheritance.
- **Run titles.** An optional `title` on `subagent_start` labels a run in the `/agents` inspector, the Dock and its end-of-turn notice. The subagent tools still take a run's ID, never its title or name, and the results and notices name the run only by that ID; passing a title or name fails, and the error lists the branch's run IDs.
- **Auto mode only.** A Subagents setting that removes the `model` and `thinking` parameters from `subagent_start`, so every inline run routes both automatically. An inline call that still names another model or supplies thinking starts nothing. Custom agents keep their definition's model.

### Changed

- **Agent runs keep their definition.** A `subagent_start` call that names an agent takes only `task` and `title`, and the definition's model, thinking, tools and isolation always apply. A call that also sets one of them starts nothing. Edit the definition to change a role's settings.
- **Classifier model label.** The **Auto classifier** setting is now **Classifier model**, with copy that matches Compaction's classifier selection. Unavailable-classifier errors point to `/lune-core-settings → Subagents → Classifier model`; behavior is unchanged.
- **Turns without a report.** The Dock, notifications, `/agents` and `subagent_status` no longer label such a turn `unreported`, because the word suggested that its result never reached the main agent. A turn that ended normally shows as `done` in the Dock, notifications and `/agents`. A turn whose last reply hit the token limit or left no text shows no task status, only its state. The main agent still gets the run's last message, marked as having no task status. A turn now goes by its own last reply, even one that Pi dropped to recover, so a failed request shows as `failed` with its error, its message is never an older reply, and an earlier failure no longer carries into a later turn.
- **BREAKING: Auto routes model and thinking together.** Remove `thinking` from calls and definitions using `model: auto`; conflicting values now fail instead of overriding the router. Auto mode only hides both parameters, and selecting auto in Custom agents removes a saved thinking override while keeping its comments. Fixed or inherited models retain explicit thinking levels.
- **Your messages to a run reach the main agent.** When you write to a run in `/agents`, the main agent gets your message with that turn's report, and `subagent_status` shows it while the turn runs.
- **Clearer `/agents` selection.** The selected run has an accent `›` and a bold title, and reopening the inspector returns to that run for the rest of the session. Each row of the run list shows one whole status at the right and cuts only the title. Running runs come first in each branch group, and the selection stays on its run when the order changes.
- **Higher auto thinking for hard tasks.** The thinking rating starts at the least level that is clearly enough and rises for correctness that cannot be checked by running the result, so a demanding task uses the model's top level. A model whose levels stop below `max` gives its highest level to the tasks that a higher level would take.
- **Core 0.2.1 dependency.** Require `@lune_99/pi-lune-extensions-core@^0.2.1`, the same range as the other Lune packages, so an installation shares one Core copy. Publish Core 0.2.1 before Subagent.

### Fixed

- **Full replies after truncation.** When a turn ends without a report and its last message exceeds 20,000 characters, save the complete reply as a Markdown file in the system temporary directory. The truncation hint in the notice and run status includes its path, so the main agent can read the omitted text.
- **Supported thinking choices.** Custom agents limit selectable levels to a fixed or inherited model's support, while auto models route thinking for each task. The automatic default is labeled correctly, invalid fixed model selections report errors, and unsupported saved levels stay visible as disabled entries.
- **Dock counts kept runs.** A run that you keep running when you leave its branch now counts in the Agents Dock while it works. Before, it appeared only when its finished turn waited for its branch.

## [0.1.0] - 2026-10-28

### Added

- **Subagent runs.** The main agent delegates a task with `subagent_start` and continues while the run works in its own Pi session with a fresh context. With `tasks`, one call starts several runs at the same time, and an entry that fails to start does not stop the others. `subagent_send`, `subagent_status` and `subagent_stop` steer, read and stop runs, and each ended turn reaches the main agent as a batched steer message with the run's report. When a message continues a turn after its report, the earlier reports reach the main agent with the turn's last report. Each report message is confirmed in the main session and sent again when it is missing; after you interrupt the main agent, it goes with your next message.
- **Agent definitions.** Markdown files in `lune-subagents/` in Pi's agent directory, and in `.pi/lune-subagents/` of a trusted project, define reusable roles with their tools, model, thinking level and isolation. A project definition replaces a user definition of the same name. The loaded agents appear in the system prompt's `subagents` section, with project agents marked, and invalid or replaced files are reported instead of loaded.
- **Runs per branch and session.** A run belongs to the branch that started it, and its reports wait while another branch is active, then arrive when you return. Leaving a branch with running runs asks once whether to keep or stop them. Runs come back from their own session files when you resume the session, and runs that arrive through `/fork` or `/clone` are read-only.
- **Extension tools in runs.** A run can select a tool that one of your user or project extensions registers. The run loads that extension in its own session with only the selected tools, also on resume. Names that runs have on their own stay Pi's, the subagent tools stay unavailable, and an extension that fails to load or does not register the tool fails the start.
- **Worktree isolation.** A run can work in its own detached Git worktree at the current `HEAD` commit. The package keeps the worktree for later turns and never merges or deletes it.
- **Dock entry and `/agents` inspector.** The Dock counts runs by status, and its full level names the run that changed last. Without runs it shows only `○ Agents` at every display level, matching Shell and Ask. A narrow Dock cell leaves out complete parts, the least urgent first, and never cuts the line. A failed or blocked turn shows a red `✕` for 10 seconds, or until you open the run in the inspector; then a gray `●` remains. The inspector shows each run's live transcript as a compact log, with one row per tool call and per finished thought and a report call marked `writing` until the run records it, and the model and thinking level that its requests use. It lets you write to a run or stop it, and shows its start values, workspace and token usage.
- **Built-in definition-creation skill.** `create-lune-subagent` asks for the global or project scope, name, description and model, then recommends thinking, tools, isolation and role instructions for the task. It saves only the definition and destination you approve, without starting a run.
- **Auto model.** `model: auto` in `subagent_start` or a definition lets a Pi classifier rate the task's tier. The run uses the model set for that tier, or for the next tier up that has one, with the main agent's model as the ceiling. When the call and the definition set no thinking level, the classifier also rates the thinking among the levels that Pi reports for the run's model, in the same request when the possible models support the same levels and in a second request otherwise. A separate high-risk question asks whether a mistake in the task could seriously harm security, privacy, data, money or production; at the configured threshold, the model comes from at least the configured floor tier, while the rated tier stays as it is. An unsure answer moves one level up. A long task and the agent's instructions are cut in the middle so that the request fits the classifier's context window, counted in UTF-8 bytes. When the classifier fails, the run uses the main agent's model and thinking, and the start values and the inspector show the error. Without a selected classifier, auto runs use the main agent's model and thinking. The start values show the rating, and the inspector shows it in the model row and at the top of the run's log.
- **Subagents settings.** `/lune-core-settings subagents` selects the auto classifier, its Auto tiers menu selects one model per task tier and the high-risk floor and threshold, and its Custom agents menu edits each definition's name, description, model, thinking, tools and isolation in its file. Start values apply to the next run; names and descriptions apply after `/reload`.
- **Startup agent list.** When Lune Core Theme is enabled, the session's loaded agent names appear under `[Agents]` below Pi's other startup resources. The list uses the same validated, trusted-scope definitions as the tools and prompt, and refreshes with the session.

### Changed

- **Package presentation.** Introduce the package with native Pi screenshots, installation steps and a shorter feature guide. Keep detailed contracts in a bundled reference, and declare the package image and public npm access for its first release.
- **Core dependency.** Require `@lune_99/pi-lune-extensions-core@^0.2.0` for the Auto tiers and Custom agents menus. Publish Core 0.2.0 before Subagent so registry installations receive the required Panel API.
- **Delegation guidance.** Clarify delegation boundaries, task context, editing ownership and minimal tool selection. Prompt agents to return concise evidence-backed reports and validate results before integration.
