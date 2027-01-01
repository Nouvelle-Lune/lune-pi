# Subagent reference

[Back to the README](../README.md)

## Agent definitions

Definitions are Markdown files directly in one of two folders. The package ships no definitions.

- **User definitions** are in `~/.pi/agent/lune-subagents/`: the `lune-subagents` folder in Pi's agent directory, which follows `PI_CODING_AGENT_DIR`.
- **Project definitions** are in `.pi/lune-subagents/` in the directory where you start Pi. They load only when Pi trusts the project.

When a project definition and a user definition have the same name, the project definition is used and the user file is reported as not loaded.

Pi asks whether to trust a project only when the project has resources that Pi itself guards, such as `.pi/settings.json` or `.pi/extensions/`. A project whose only `.pi` content is `lune-subagents/` counts as trusted without a prompt, the same as its `AGENTS.md`. Read the definitions of a project you did not write before you use them.

| Field         | Required | Meaning                                                                                                                                                       |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`        | Yes      | Unique name. The main agent uses it to pick the agent.                                                                                                        |
| `description` | Yes      | When to use the agent. Shown in the system prompt's agent list.                                                                                               |
| `tools`       | No       | Tool names, extension tools included, as a comma-separated string or a list. [Main-session tools](#extension-tools) are not allowed. Default: `defaultTools`. |
| `model`       | No       | `provider/id`, or `auto` for the model of the task's tier. Default: the main agent's model.                                                                   |
| `thinking`    | No       | `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Default: the main agent's level. Omit with `model: auto`, which routes both model and thinking.  |
| `isolation`   | No       | `shared` or `worktree`. Default: `shared`.                                                                                                                    |
| `skills`      | No       | Skills to load in full at the start, as a comma-separated string or a list of names. Default: none.                                                           |
| `maxRequests` | No       | The most model requests one turn may take, a whole number of at least 1. Default: the **Request limit** setting.                                              |

The body is added to the end of Pi's system prompt; it does not replace it. Definitions load when a session starts, so a new or changed file takes effect after `/new` or `/reload`. Edits in the [settings panel](#settings) are the exception: everything but the name and description applies to the next run at once. A file with invalid frontmatter, an unknown field, a missing field or a name that another file in the same folder uses is reported and not loaded.

The main agent sees the loaded agents as a `subagents` section of its system prompt, one `- name: description` line each, in name order. A project definition shows as `- name (project): description`.

With Lune Core Theme enabled, the same loaded names also appear in an `[Agents]` section below Pi's startup resource lists. No section is shown when no definitions are loaded.

### Create a definition with the built-in skill

The package includes `create-lune-subagent`. Pi can select it when you ask to create a reusable
subagent, or you can invoke it directly:

```text
/skill:create-lune-subagent Create a reusable code-review subagent.
```

The skill first asks whether the definition should be global (user-level) or project-level, unless
you already specified the scope. It asks you to choose the name, description and model, then uses
the model's capabilities and your task details to recommend thinking, tools, isolation and role
instructions. Following the main agent's model is an explicit choice, not an assumed default.

It locates the definition directory with existing shell and file tools and uses the main agent's
tool declarations as its authoring reference, without an extra query tool or helper script. A run
that selects a tool of one of your extensions loads that extension; see
[Extension tools](#extension-tools).

You review the complete definition and destination before it writes the file. The skill does not
start a run; use `/reload` after saving to make the definition available.

### Examples

These examples have no `model` field, so they use the main agent's model.

`~/.pi/agent/lune-subagents/reviewer.md`:

```markdown
---
name: reviewer
description: Reviews a diff in a clean context and reports problems.
tools: read, grep, find, ls, bash
thinking: high
---

Review the diff named in the task. Do not change files. Report each problem with its file,
line and reason, most severe first. Report "done" with an empty list when you find nothing.
```

`~/.pi/agent/lune-subagents/explorer.md`:

```markdown
---
name: explorer
description: Finds where something lives in the codebase and explains how it works.
tools: read, grep, find, ls
thinking: medium
---

Answer the question in the task from the code. Name the files and symbols you used. Keep the
summary short; quote only the lines that matter.
```

`~/.pi/agent/lune-subagents/test-writer.md`:

```markdown
---
name: test-writer
description: Writes and runs tests for agreed behavior in an isolated worktree.
tools: read, grep, find, ls, edit, write, bash
isolation: worktree
---

Write tests for the behavior the task names. Follow the project's existing test style. Run
the tests and report the commands, the results and the files you changed.
```

## Starting a run

`subagent_start` starts one run per call. It requires `task` and accepts an optional `title`, plus either an agent or the settings of an inline run. A call that names an agent gives only `task` and `title`: the agent runs with the settings of its definition, and the main agent cannot change them. A call that names an agent and sets `model`, `thinking`, `tools` or `isolation` starts nothing. To change a role's settings, edit its definition.

With **Auto mode only** on in [settings](#settings), the schema has no `model` or `thinking` parameters, and every inline run routes both automatically through `model: auto`. An inline call that still sets another model or a thinking level starts nothing. Agent runs keep the model of their definition.

For fixed or inherited models, each value comes from the first source that sets it. With `model: auto`, the router owns both model and thinking, and explicit thinking is invalid:

| Value     | Agent run                                                                        | Inline run                                                                 |
| --------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Model     | The definition, the main agent's current model                                   | The call, `auto` with Auto mode only, the main agent's current model       |
| Thinking  | The classifier for `auto`; otherwise the definition, then the main agent's level | The classifier for `auto`; otherwise the call, then the main agent's level |
| Tools     | The definition, the `defaultTools` setting                                       | The call, the `defaultTools` setting                                       |
| Isolation | The definition, `shared`                                                         | The call, `shared`                                                         |

- The `model` parameter accepts the **Allowed models** selection in [settings](#settings), when nonempty, and `auto`. Otherwise, it accepts the models of your scope (`--models` or `enabledModels`), or every available model when no scope is set. The same allowed set checks explicit models in definitions and auto tiers; inheriting the main agent's current model remains allowed even outside that set.
- The run always gets the `report` tool as well. A selected tool that the run does not have fails the start; MCP tools are waited for until their server connects.
- A run started from a definition shows with the definition's name. Inline runs are named `run-1`, `run-2` and so on.
- The optional `title` labels a run in the `/agents` inspector, the Dock and its end-of-turn notice. The inspector and Dock show the title in place of the name.
- The task is the run's first message, unchanged. The run's system prompt is Pi's own, then the definition body, then the definition's [skills](#skills), then a short fixed guide for subagents.

### Auto model

`model: auto`, in the call or in a definition, lets a Pi classifier rate the task. The run then uses the model that you set for the task's tier, and the thinking level that the task needs among the levels this model supports. Set it up in the [Subagents settings](#settings).

The classifier answers three separate questions: how difficult the task is, how much reasoning it needs, and whether a mistake in it could do serious harm. It reads the task, the agent's name, description and instructions, the tool access and the workspace. It does not see model names or prices: you map the tiers to models.

| Question  | Options                                                                      | Result                       |
| --------- | ---------------------------------------------------------------------------- | ---------------------------- |
| Tier      | light, standard, complex, deep                                               | The model set for that tier  |
| Thinking  | Pi's levels `off` to `max` that the run's model supports, as Pi reports them | The run's thinking level     |
| High risk | Yes or no, as a probability                                                  | A floor for the model's tier |

The tier and high-risk questions always go in the first request. The thinking options depend on the run's model, and the model depends on the tier. When every model that the tier can lead to supports the same levels, the first request also asks the thinking question. Otherwise, a second request asks it after the model is known. A model with only one level gets no thinking question.

- **Tier models.** A tier without a model uses the next tier up that has one. When no tier from the rated one up has a model, the run uses the main agent's model, so the main agent's model is the ceiling. With no tier set, every auto run uses the main agent's model with the rated thinking.
- **Thinking.** Auto always selects a supported thinking level together with the model. Auto calls and definitions must omit `thinking`; specifying it fails before any classifier request. A model with only one supported level uses that level without a thinking question.
- **High risk.** A task is high risk when the classifier's probability reaches the High-risk threshold (default 0.4). The threshold is below one half because a missed high-risk task usually costs more than a false alarm; adjust it with your own tasks. A high-risk task gets at least the model of the High-risk floor tier (default Deep, which falls back to the main agent's model). The rated tier stays as it is, and a tier above the floor is not lowered. The risk does not change the thinking level. It is a model choice only: tool permissions, approvals and the other checks of a run stay the same.
- **Unsure answers.** When the classifier's confidence in an answer is below 50%, the run uses the next level up.
- **Long tasks.** The request must fit the classifier's context window, and the package does not know the classifier's tokenizer. It therefore counts UTF-8 bytes, because a token always has at least one byte. The request gets at most 32 KB, and at most the window less 512 tokens for the classifier's own prompt; Pi's llama.cpp classifier shows the request twice, so it gets half. When the task and the agent's instructions do not fit, the instructions get at most a quarter of the room, and each is cut in the middle: the start and the end stay, with a note of how many characters are left out. When less than 1 KB is left for them, the classifier is not called and the run falls back as when the classifier fails.
- **No classifier selected:** the run uses the main agent's model and thinking. This is the default.

When the classifier fails, the run uses the main agent's model and thinking. This covers an unavailable classifier, a failed request, an invalid answer and a window that is too small. A cancelled start still stops. A tier model that the subagent allowed set no longer permits is a settings error and fails the start; select another model under Auto tiers. For an inline run, the main agent can name a model instead; an agent run takes its model only from its definition. The start values show the choice and any error, for example `Model: anthropic/claude-haiku-5-5 (auto from call: the classifier cls/judge rated the task complex (71%), not high risk (8%); the complex tier's model)` and `Thinking: high (auto: the classifier rated the thinking high (64%))`. The [inspector](#dock-and-agents) shows the rating at the top of the run's log.

### Extension tools

A run can select a tool that one of your user or project extensions registers in the main session. The run then loads the file of that extension in its own session, with only the tools it selected. The `tools` parameter of `subagent_start` lists these tools with the others; a tool that an extension registers after the session started is missing from the list, but a run can still select it.

- The extension runs in the run, not in the main session, and its event handlers run too. An extension that adds to the system prompt or blocks tool calls does the same in the run.
- Pi reuses a loaded extension module for the sessions in the same working directory. A `shared` run can therefore use the same module as the main session and as other `shared` runs. An extension that keeps session state at module level, and not in the state that its factory creates, shares that state with them.
- The run has no UI, so a tool that needs your input does not work in a run. A tool that checks for the interactive UI returns an error. A dialog that an extension opens is answered as dismissed and shows as a run diagnostic. A run asks with a `needs_input` [report](#reports-and-states) instead.
- Names that the run has on its own stay Pi's. An extension that replaces `bash` in the main session does not replace it in the run, and an extension loaded for one tool adds none of its other tools.
- A tool that works together with a replaced built-in tool is therefore incomplete in a run.
- Tools of project extensions are available only while Pi trusts the project.
- An extension that fails to load, or that does not register the selected tool in the run's working directory, fails the start.
- A run that continues after you resume the session loads the extensions of its tools again, as the main session has them at that time. When the main session no longer has one of its tools, the run cannot continue.

Some Lune tools work only in the main session, so a run never has them:

| Tools                                           | Why                                                                                            |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The five subagent tools                         | Runs do not start runs.                                                                        |
| `goal`, `wakeup`                                | They steer the session you are in, and a run ends with its report.                             |
| `ask_user_questions`, `withdraw_user_questions` | They need the question panel of the TUI.                                                       |
| `background_shell`, `kill_background_shell`     | Only the `bash` of Lune Shell Inspector starts background shells, and a run keeps Pi's `bash`. |

`subagent_start` does not list them, and a start that selects one fails and names it. A definition that names one does not load. In `defaultTools`, which also serves the main session, they are left out of the run, and a run diagnostic says so. The same applies to a run that an earlier version started with such a tool: it continues without it.

### Long commands

Pi's `bash` has no default timeout, in a run as in the main session, and the package adds none: a limit that fits every command does not exist, and ending a long build or test halfway would lose its work. A command that never ends therefore keeps the run's report from the main agent. The guide that every run gets tells it to set `timeout`, in seconds, on commands that may hang or run long and on servers and watchers in the foreground, and not to start commands that wait for input. When the timeout expires, Pi ends the command, and the run goes on with the error.

For a command that hangs anyway, `subagent_status` shows how long each running tool has worked, and `subagent_stop` ends the turn. A [request limit](#request-limit) does not help here, because a run makes no model request while it waits for a command. When a role often runs slow commands, name their expected time in the body of its definition or in the task.

### Skills

A run finds the skills of Pi's skill folders and packages for its working directory, and Pi lists them in its system prompt by name and description. A skill that an extension adds while it runs is missing. The run still has to decide to read one. The `skills` field of a definition puts the full text of the named skills in the system prompt instead, so the run follows them from its first request.

- Names are exact. A skill that the run does not find fails the start, and the error lists the ones it finds.
- A skill that is hidden from the model, with `disable-model-invocation`, can be named too.
- The run keeps the text it started with. A later change to the skill file applies to new runs only.
- The text counts toward the context of every request. Name only the skills that the role always needs.

### Request limit

`maxRequests` in a definition, or the **Request limit** setting for every other run, limits the model requests of one turn. Requests that fail and are retried do not count, and each new turn starts from zero. There is no limit by default.

When a turn reaches its limit and is still working, the run is told to start nothing new and to report: `done` if the task is complete, otherwise `blocked` with what is finished and what is left. It has three more requests for that. A turn that keeps working after them is stopped and becomes `interrupted`. In both cases the notice says that the limit was reached, and `subagent_send` continues the run in a new turn.

### Parallel starts

Issue a separate `subagent_start` call for each independent task. These calls can run in parallel, each with its own run ID, progress and result. A failed start does not stop another call or undo a run that started.

### Workspace isolation

- **`shared`** uses the main agent's working directory. The run sees uncommitted changes and shares files with the main agent.
- **`worktree`** creates a Git worktree for the run, detached at the current `HEAD` commit, in `~/.pi/agent/lune-subagents/worktrees/`. It does not contain uncommitted, untracked or ignored files. A run in a repository subdirectory works in the same subdirectory of the worktree.

The package never merges or commits a worktree's changes. They stay there until the main agent or you review and integrate them. Each end-of-turn notice of a worktree run gives the path, the base commit and a summary of what differs from it, for example `Worktree changes: 3 files changed, +120 −4 · 1 commit · 2 untracked paths`.

Archiving a run removes its worktree when nothing in it differs from the base commit: no commit, no changed file, and no untracked or ignored file. A message to the run creates the worktree again at the same commit. Any other worktree stays, and the package never deletes it. Remove it with `git worktree remove` once you no longer need the run.

## Tools

Every tool that takes a run addresses it by the ID that `subagent_start` returned: eight hexadecimal characters, such as `8416992c`. A run's title and name identify it only in the inspector, the Dock and notices; a tool given either one fails, and the error lists the branch's run IDs.

The tools reject a field they do not know and name it in the error, and so does the run's `report` tool. An optional field that a provider sends as `null` counts as left out.

| Tool               | Parameters                                                                                                                                                                        | Effect                                                                                                                                               |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `subagent_start`   | required `task`; optional `agent`, `title`; for inline runs `model`, `thinking` (both absent with Auto mode only; `thinking` is invalid with `model: auto`), `tools`, `isolation` | Creates one run and returns its ID, workspace and start values.                                                                                      |
| `subagent_send`    | `runId`, `message`                                                                                                                                                                | Steers a running run, or starts a new turn in an idle, failed or interrupted run. A message to an archived run restores it.                          |
| `subagent_status`  | optional `runId`                                                                                                                                                                  | Reads one run, archived or not, or every unarchived run on the current branch, with token usage, the progress of a running turn and the last report. |
| `subagent_stop`    | `runId`                                                                                                                                                                           | Stops the current turn. The run becomes `interrupted`; its session and worktree stay.                                                                |
| `subagent_archive` | `runIds`, at least one                                                                                                                                                            | Archives settled runs of the current branch. Sessions and reports stay; an unchanged worktree is removed.                                            |

`subagent_archive` hides settled runs from your run list and from `subagent_status` without a `runId`. It archives only runs that are not running, and it archives each run once. The result has one line per ID, in the order of the call: `Archived`, `Already archived`, or `Not archived` with the reason. A line for each worktree follows: removed because it was [unchanged](#workspace-isolation), or kept with its path and changes. A call that refuses every ID fails with those lines. A run that failed to load, and a read-only run, can be archived. `subagent_status` with a `runId` still reads an archived run, and shows who archived it.

## Reports and states

A run ends each turn with the `report` tool:

| Status        | Meaning                                                                                |
| ------------- | -------------------------------------------------------------------------------------- |
| `done`        | The task is complete.                                                                  |
| `blocked`     | The run cannot finish, for example because it declined the task or finished only part. |
| `needs_input` | The run needs something before it can continue. Its question goes to the main agent.   |

A turn that ends normally without a report shows as `done` in the Dock, notifications and `/agents`. A turn whose last reply hit the token limit or left no text shows no task status, only its state, because its work may not be finished. The main agent still gets the run's last message, marked as having no task status. A run never asks you directly: the main agent answers a question when it can and asks you when only you can.

If that last message exceeds 20,000 characters, the notice and `subagent_status` for that run keep the first 20,000 and append the omitted count and the absolute path to a Markdown copy of the full reply. The main agent can read that file to recover the rest. Copies live in `pi-lune-subagent-responses/` under the system temporary directory, with a separate filename for each run and reply content; they remain available until the system cleans them up. A report is cut in the same way when its summary, reason or question exceeds 50,000 characters. If writing a copy fails, the truncation hint says the file is unavailable and the run records an error diagnostic.

A message that reaches a run while it reports, for example a steer message from the main agent or from you, continues the same turn, and the run reports again. The last report is the turn's report. The main agent also gets the earlier reports of the turn in the same message, and `subagent_status` shows them.

Pi gives a report message to the main agent as a user message. Everything the run wrote in it therefore sits inside a tag, such as `<subagent-output-6c780356>`, and the message starts by saying that a subagent wrote that text. The tag is random and new for each message, so a report cannot close it and pass off the rest as your words. `subagent_status` with a `runId` and `subagent_stop` mark a report in the same way. The cards in the transcript show the text without the tags.

A report reaches a working main agent at the end of its current turn, and starts an idle one. When you interrupt the main agent, a report that was waiting appears in the transcript without starting it again; the agent reads it with your next message.

How the main agent waits for a report depends on the session:

- **Interactive, and RPC.** It goes on with other useful work, or ends its turn. The report then starts it again.
- **Print and JSON mode.** Pi exits after the main agent's final reply. Runs that still work then are interrupted, and their reports may never reach it. It is told to delegate only while it has other useful work to do, to do required sequential work itself, and to say in its reply when a report is missing. The runs stay in the saved session: resume it to continue them.
- **With an active goal** of Lune Goal, in every mode, the goal's own rules for waiting take precedence.

In none of them should it poll `subagent_status`.

The run state describes the session, not the task: `running`, `idle`, `failed` (the last turn ended with an error after Pi's retries) or `interrupted` (stopped, or the main session shut down). For a `running` run, `subagent_status` also shows how many tools the turn has called and which are running, with their main argument and time. An `idle` run can be `blocked`.

## Dock and `/agents`

The Dock counts the unarchived runs of the current branch by status, for example `◐ Agents · 2 running · 1 needs input`. A single running run shows its title and clock instead of the count, for example `◐ Agents · Review retry policy · 12s`. The statuses are `running`, `needs input`, `blocked`, `failed`, `interrupted`, `done` and `idle`. A run of another branch counts too while it runs, for example after you kept it running when you left its branch, and while its report waits for that branch. The line says how many such runs there are. The full Dock level also names the run that changed last, for example `latest: reviewer done`, unless the line already names it. Archived runs are not counted, and archiving a run clears its alert. With only archived runs, every level shows what it shows without runs: only `○ Agents`, as Shell and Ask do, and only while the shared Dock has focus.

The Dock never cuts its line. When the cell is too narrow, it leaves out complete parts, the least urgent first, so the `failed`, `blocked` and `needs input` counts stay longest. Then only `◐ Agents` shows, then only the marker.

The marker shows the most urgent state: a red `✕` for a failed or blocked turn, `?` when a run needs input, a turning moon (`◐`) while a run works, a gray `●` when runs are failed or blocked, a green `●` for other runs, and `○` without runs. The red `✕` shows for 10 seconds after the turn ends, or until you open the run in the inspector; a later failed turn shows it again. Without the Lune Dock host, the same line shows as a row below the editor, followed by `/agents to open`.

Run `/agents` to open the inspector. The current branch's unarchived runs are on the left, followed by dimmed runs of other branches. When any run is archived, an `<n> archived` row follows them. It shows `show` or `hide` in the status column. Enter or a click on it shows or hides the archived runs below it, in start order, with a dimmed marker and a muted title. The manager remembers the open state until the session ends; it starts closed. The header counts only unarchived runs in `<n> on this branch` and `<n> on other branches`, and adds `<n> archived`. Each row shows the run's title and one status at the right, as the Dock counts it: the report of an idle run (`done`, `needs_input` or `blocked`), and otherwise its state. A narrow list cuts only the title. The marker before the title matches the status color: `◐` while the run works, `○` when interrupted, and `●` otherwise. Every run of another branch has a dimmed `↪`. An accent `›` and a bold title mark the selected run. The inspector reopens on the run that was selected when it closed; a new session starts on the first run. The selected run's live transcript is on the right, below the run's heading. The heading shows the run's title, ID, state and report, and `read-only` for a run that cannot be continued. A run of a custom agent has an Agent row below the heading. It shows the agent's name, and `project` when the definition is from the project, for example `Agent test-writer · project`. An inline run has no Agent row. Below the heading and the Agent row, the Model row shows the model and thinking level that the run's requests use, for example `Model anthropic/claude-opus-5-5 · high`. For a live run, the model and level come from its session, where Pi limits the level to what the model supports. Otherwise, they are the run's start values. A narrow pane leaves out heading parts. In the Agent and Model rows, it drops the label first and then wraps the text; it never cuts them.

For a run with `model: auto`, the model row ends with the tier and its share, for example `Model anthropic/claude-haiku-5-5 · medium · auto complex 71%`. When the classifier was unsure and the run used a higher tier, the row shows that tier without a share. A task rated high risk adds `high risk` to the row. When the classifier failed, the row ends with `auto failed`, and the top of the log shows the error. The top of the run's log shows the classifier's answer: the share of each tier, the chosen tier and its model, the high-risk probability with its threshold and any floor it set, and the rated thinking level. This block scrolls with the log.

| Action                                     | Keys                               |
| ------------------------------------------ | ---------------------------------- |
| Select run                                 | `↑` / `↓` or `k` / `j`             |
| Scroll transcript                          | `Shift+↑` / `Shift+↓` or `K` / `J` |
| Jump to oldest / follow newest             | `Home` / `End`                     |
| Write to the run                           | `Enter`, type, `Enter` to send     |
| Show details                               | `d`                                |
| Stop the run's turn                        | `x`                                |
| Copy a report from another branch          | `c`                                |
| Archive or restore the run                 | `a`                                |
| Archive every settled run already reported | `A`                                |
| Show or hide archived runs                 | `Enter` on the archived row        |
| Close                                      | `Esc`                              |

`a` archives the selected run when it is settled, and restores it when it is archived. On a running run it shows a warning and changes nothing. `A` archives, in one step, every unarchived run in the list that is settled and whose last report has reached the main agent. It keeps a run that is running, or whose report still waits in the queue, in the outbox or for its branch, so a report never leaves the list unseen. Both keys remove the [unchanged worktrees](#workspace-isolation) of the runs they archive, and a notice says so. After the selected run leaves the list, the row that took its place is selected, else the row before it, else the archived row. Enter on an archived run opens the write field as for any run.

A message you write reaches the run marked as coming from you. The main agent cannot use that mark: a task or message of its own that starts with it is refused. A running run gets it as a steer message; otherwise it starts a new turn. The main agent does not get your message when you send it. It gets your messages, in order, with that turn's report, so it can read the report as an answer to you. A message longer than 20,000 characters is cut in the middle there; the run itself gets all of it. Until the turn ends, `subagent_status` shows the messages of the turn in progress.

The details view shows the start values and where each came from, the workspace, the token usage and the run's diagnostics. When a turn ends, its tokens and cost are added to the main session's totals, so Pi's footer, `/session` and the Dock include them. Turns that ended with an earlier version of this package are not added afterwards.

The transcript is a compact log. Each tool call takes one row with its status and time, and an edit also shows the lines it added and removed, for example `● edit src/a.ts · +12 −3 · 0.2s`. A failed call adds the first lines of its error, and a running call the last lines of its output. A finished thought takes one row, for example `Thinking · 42 lines`. Assistant text, your messages, the main agent's messages and reports show in full. A report call shows `writing` while its arguments stream and until the run records it, and `not sent` when it was stopped first. Until then its status and summary are dimmed. A recorded report still reaches the main agent only when the turn ends.

With the Lune theme on, the report messages in the main transcript render as its activity cards. Without it, the package renders them itself.

## Settings

Run `/lune-core-settings subagents` to open the Subagents section of Lune settings. It needs Lune Core's extension; settings are saved per scope, global or project, like other Lune settings.

| Setting                | Meaning                                                                                                                                                                                                                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Allowed models         | A multi-select list from Pi's scoped models. A nonempty selection replaces the session's default allowed list for new runs; an empty list follows Pi's scope.                                                                                                                          |
| Classifier model       | The Pi classifier for `model: auto`. None: auto runs use the main agent's model and thinking.                                                                                                                                                                                          |
| Auto mode only         | Off by default. On: `subagent_start` has no `model` or `thinking` parameters, and inline runs route both automatically. Custom agents keep their definition's model.                                                                                                                   |
| Unload idle runs after | Minutes a finished run stays loaded, 10 by default. 0 keeps it loaded until the main session ends. See [Sessions and branches](#sessions-and-branches).                                                                                                                                |
| Request limit          | Model requests one turn of a run may take. 0, the default, sets no limit. A definition's `maxRequests` comes first. See [Request limit](#request-limit).                                                                                                                               |
| Auto tiers             | A menu with one model per task tier, Light, Standard, Complex and Deep, from the subagent allowed set. A tier without a model uses the next tier up, then the main agent's model. The menu also sets the High-risk floor (Off, Standard, Complex or Deep) and the High-risk threshold. |
| Custom agents          | A menu of agent definitions: your user agents at global scope, the project's at project scope.                                                                                                                                                                                         |

In **Allowed models**, Space toggles a model and Enter saves. Changes update the `subagent_start`
model options for new runs immediately. A saved selection replaces the
session's list rather than intersecting it, so an available saved model remains allowed when a
later session has a different scope. Saved models outside the current scope or no longer available
stay listed for removal; unavailable models cannot start new runs, and a selection containing only
unavailable models does not fall back to Pi's list. Clear the selection to restore Pi's default.
The main agent's inherited model and the model of an existing or resumed run are unchanged.

In **Custom agents**, Enter opens an agent, and its page edits the name, description, model, thinking level, tools, isolation, skills and request limit. Each change is written to the definition file at once; comments and the body stay. Ctrl+R removes an optional field, so the run's default applies again. Renaming an agent renames a file named after it. The name and description reach the main agent after `/reload`, because its agent list stays fixed for the session; everything else applies to the next run. MCP tools are not listed in the tools menu, but selected MCP tools stay in the file. A file that does not load is listed with its problem and must be fixed by hand.

The **Thinking** selector offers only levels supported by a fixed or inherited model. With
`model: auto`, only the automatic default is offered: the classifier chooses a supported level for
each task, or the run uses the main model and thinking when no classifier is selected. Selecting
**auto** in the Model field removes any saved `thinking` override in the same write. Definitions
edited by hand must also omit `thinking` with `model: auto`; otherwise they are reported as invalid.
For fixed or inherited models, saved thinking values remain intact when changing models; an
unsupported saved level stays visible as a disabled entry until replaced or reset.

## Sessions and branches

- **Shutdown.** When the main session ends, for any reason, running runs stop and become `interrupted`. `subagent_send` continues them later from their session file, in the same working directory. A missing worktree fails the continuation, unless archiving removed it unchanged. When the main session's process dies before a run could record its turn, the run shows that turn as `interrupted` too, with the text it had written so far.
- **Idle runs.** A finished run stays loaded for the time in **Unload idle runs after**, so a quick follow-up starts at once. Then its session closes, which frees its memory and its MCP connections. The run stays in the lists with its transcript, and the next message opens it again with its whole conversation. A run that uses a tool of an extension with a shutdown handler stays loaded, because closing the session could end work that only the extension knows of.
- **Branches.** A run belongs to the branch that started it. When you leave a branch with running runs, Pi asks once whether to keep or stop them. A report from a run on another branch waits until you return to that branch.
- **Archive.** An archive entry is a custom entry of the main session; it never reaches the model. A run is archived when the last entry on the active branch that names it archives it, so the archive follows the branch: a branch without the entry shows the run unarchived. Archiving changes what the lists show, and removes a worktree only when it is unchanged. It never stops a run, deletes a session or a changed worktree, or holds back a report. A message to an archived run, from you or from the main agent, restores it once the run has accepted the message.
- **Fork and clone.** Runs of the original session show read-only after `/fork` or `/clone`. Start a new run to continue that work.
- **Storage.** Run sessions are in `~/.pi/agent/lune-subagents/sessions/<session ID>/`, outside Pi's sessions folder, so `/resume` does not list them.
