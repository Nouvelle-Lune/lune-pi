# Lune Ask Question

[![npm version](https://img.shields.io/npm/v/@lune_99/pi-ask-question.svg)](https://www.npmjs.com/package/@lune_99/pi-ask-question) [![npm downloads](https://img.shields.io/npm/dw/@lune_99/pi-ask-question.svg)](https://www.npmjs.com/package/@lune_99/pi-ask-question) [![license](https://img.shields.io/npm/l/@lune_99/pi-ask-question.svg)](https://github.com/Nouvelle-Lune/lune-pi/blob/main/packages/pi-ask-question/LICENSE)

![A question panel over the session: how should the table mark a tide after midnight? Three options, a field for your own answer, and a preview of the first option](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/packages/pi-ask-question/docs/question-panel.png)

**The one who asks before it guesses: structured questions for [Pi](https://pi.dev), answered when you are ready.**

Some decisions are yours, and `ask_user_questions` is how the model hands them to you. It is patient. By default, the question waits in the session while the model keeps working on everything that does not depend on it, and your answer, or a skip, arrives back as a message that resumes it. When the next step depends on the answer, the model can ask in block mode and wait for you instead.

![Animation: the panel opens, the preview follows the selected option, the panel is closed and opened again, both questions are answered and submitted, and the agent goes on](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/docs/previews/ask-question.gif)

## Quick start

Install from npm:

```bash
pi install npm:@lune_99/pi-ask-question
```

Then start Pi normally:

```bash
pi
```

## What it does

- **Asks without stopping the turn.** The panel opens over the session the moment a decision is needed, and the model carries on with the parts that do not depend on the answer instead of waiting for you.
- **Waits when the answer must come first.** With `mode: "block"` the model waits for your answer, for example before a delete, a push or a migration, or when the choice controls most of the later work. Your answer becomes the result of the tool call, not a separate message. `Esc` on the panel only closes it, and the model keeps waiting. To stop the model, press `Esc` in the editor as usual: the question then stays pending, and your answer arrives as a message.
- **Takes back a question that no longer matters.** `withdraw_user_questions` lets the model withdraw its own pending question when a file, a tool or your chat message answered it, or when the plan changed. An open panel closes and tells you what the agent withdrew and why. A question that you already answered or skipped cannot be withdrawn.
- **Brings the answer back into the session.** Answering or skipping adds a `Questions answered` or `Questions skipped` row to the transcript and resumes the model from there.
- **A question waits as long as you need.** `Esc` closes the panel without settling anything: a dock below the editor says a question is still pending, and `/question` reopens it with the focused row and your drafts intact.
- **Survives a restart.** A pending question and what you had written come back after `/reload`, `/resume` or `/tree`.
- **Only where you can answer.** The panel needs the TUI, so the model is not offered `ask_user_questions` in print, JSON or RPC mode. It is offered `withdraw_user_questions` there only when the session it continues has a pending question, which your prompt may answer. Continuing a session in another mode changes nothing for its next TUI session: both tools are back, and a tool that you turned off stays off.
- **Compares options before answering.** An option can carry a Markdown preview - a diff, a config block, a mockup - in a pane beside the options, side by side on a wide terminal and stacked under them on a narrow one. A preview is only for you: it never becomes the answer.
- **Only as tall as its content.** A short question covers as little of the transcript as possible; a long one scrolls, with the tab strip pinned above the body. While you are writing an answer, the body scrolls with you to keep the whole input box - and its cursor - in view instead of clipping the newest lines.

## Tools

| Tool                      |                                                                                                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ask_user_questions`      | Ask one to four questions in one panel. `mode` is `continue` (the default) or `block`. The result gives a short request id, such as `Request id: 3f2a9c1e`. |
| `withdraw_user_questions` | Withdraw a pending request by its `requestId`, with a short `reason` that the panel shows to you. No message is sent; the tool result is the record.        |

Both tools reject a field they do not know, also inside a question or an option, and the error names it. An optional field that a provider sends as `null` counts as left out.

## Panel

| Key                                                            |                                                                                                                                                                 |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `↑` `↓`, `k` `j`                                               | Move between option rows                                                                                                                                        |
| `Enter`                                                        | Confirm the focused row - on a submit row it submits                                                                                                            |
| `Space`                                                        | Toggle the focused option in a multi-select question                                                                                                            |
| `1`–`9`                                                        | Pick an option by number                                                                                                                                        |
| `Tab`, `⇧Tab`, `←` `→`                                         | Switch question tabs and the `✓ Submit` tab; in the editor `←` `→` switch only while it is empty                                                                |
| Any printable key except `⇧S`, or a paste, on `Type something` | Open the answer editor with that key or paste                                                                                                                   |
| `Ctrl+V` in the editor (`Alt+V` on Windows and WSL)            | Paste from the clipboard as in pi's editor: an image becomes the path of a temporary file, copied files become their paths, and other content is pasted as text |
| `Enter` in the editor                                          | Submit the written answer                                                                                                                                       |
| `Esc` in the editor                                            | Back to the options, keeping the draft                                                                                                                          |
| `Esc`                                                          | Close the panel and leave the request pending                                                                                                                   |
| `⇧S`                                                           | Skip the whole request; inside the editor `S` is text, so leave it with `Esc` first                                                                             |

A single-question request submits on the option press. Several questions walk through their tabs and meet on the `✓ Submit` tab, and submitting with a gap jumps to the first unanswered question instead of doing nothing.

Skip is `Shift+S`, so a plain `s` stays available as the first letter of an answer; on a `Type something` row, an answer that starts with a capital `S` starts with `Enter` instead.

In pi's fullscreen mode the panel also takes the mouse:

| Mouse                  |                                                             |
| ---------------------- | ----------------------------------------------------------- |
| Click a tab            | Switch question tabs                                        |
| Click in the editor    | Move the cursor                                             |
| Wheel over the preview | Scroll the preview                                          |
| Wheel elsewhere        | Scroll the body, including a long question or `displayText` |

Option rows stay keyboard-only - a click neither focuses nor confirms one - and a press that hits no tab or editor is left to pi's text selection, so the panel's text can still be copied. Regular mode keeps the terminal's own mouse handling, and every action above also has a key.

Answers land in the transcript and resume the model:

![The Questions answered row with the names of both questions, followed by the change that the agent made with the answers](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/packages/pi-ask-question/docs/question-answer-row.png)

## Pending questions

`Esc` is a defer, not a dismissal: the panel closes, the request stays pending, and the dock under the editor says which question `/question` would show next. A row too narrow for the whole question shows its header instead; nothing is cut. While a blocking call waits, the dock shows `agent waiting`, and `/question` opens that request first.

With the optional **Lune Dock** host active, this independent row is replaced by a shared one-line dock. Press Down in an empty main editor, select a module with Left/Right, and press Enter to open its panel directly. Closing the panel returns to dock focus. The plugin publishes its own single-line `base`, `detail`, and `full` Components through the Dock protocol in `@lune_99/pi-lune-extensions-core/dock`; `/dock` controls density, visibility and order. Without a pending question, the module shows only while the shared Dock has focus, and hiding the plugin keeps its snapshots current. Removing the host restores the independent row.

![Lune Dock under the editor, with the item Ask and one pending request](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/packages/pi-ask-question/docs/question-dock.png)

A question that just arrived surfaces immediately, while one you only deferred waits its turn. A request that arrives while a panel is open does not need `/question`: answering the current one hands the panel over to the next.

## Development

```bash
npm install
npm test
npm run typecheck
npm run tui:demo                # real pi TUI, scripted model, one question
LAQ_DEMO=two npm run tui:demo   # queue a second request to watch the handover
LAQ_DEMO=multi npm run tui:demo # one request with three questions, to watch the tabs
```

`@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`, and `typebox` are supplied by the Pi host at runtime, so the package declares them as `peerDependencies` and never bundles them. They are repeated in `devDependencies` so local typecheck and tests resolve the same modules Pi injects.

The Dock contribution comes from `@lune_99/pi-lune-extensions-core/dock`. Core is a required runtime dependency, which npm installs with the package; no sibling checkout or local build is needed. The optional Dock host is separate: without a compatible host, the plugin keeps its independent status bar.

## License

MIT

Lune Dock can be toggled with `/dock`. Turning it off immediately restores this plugin's
independent status bar. The choice belongs to Lune Dock and is saved in
`~/.pi/agent/lune-settings/pi-dock.json` (following `PI_CODING_AGENT_DIR`; a project can
override it in `<project>/.pi/lune-settings/pi-dock.json`).
