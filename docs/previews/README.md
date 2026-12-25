# How the pictures are made

Every picture and animation in the READMEs shows a real Pi session. Pi 1.11.0 runs with the nine packages of this repository and with Lune Memory. It edits real files, starts real processes and draws its own interface. Two things are staged:

- **The project.** `tidewatch`, a small tide table for a harbor, is invented, and so are its files, its names and the earlier sessions in the `@` list.
- **The model.** A server on the same computer plays the model and sends prepared replies, so the pictures can be taken again. No model provider is called. Times, speeds and costs in the pictures come from this server and are not measurements.

## From the session to the picture

The pictures are not screenshots of a terminal application. The last set was made without one, because Ghostty was not installed on the computer:

1. **Record.** Pi runs in a real pseudo-terminal with a fixed size, from 100 to 110 columns. A script types, clicks and presses keys. Everything Pi writes to the terminal is recorded, with the time.
2. **Replay.** [xterm.js](https://xtermjs.org) 6 draws the recorded output in a headless Chrome, with Menlo, and FiraCode Nerd Font Mono for the icons.
3. **Take the picture.** Chrome saves the screen at a chosen moment. An animation is a series of these pictures, 12 for each second, at the original speed. The last picture stays for some seconds longer.

Nobody edits the content of a picture. Some pictures are cropped to whole rows of the terminal, and the colors are reduced to 256. Another terminal can draw letters, line spacing and symbols a little differently.

Pi runs with an environment of its own, without API keys, and with separate settings, sessions and memory in a temporary home. All packages keep their defaults, with these exceptions:

- Core Theme is on, with **Palette background** and the palette in the picture.
- Pi's own search tools `grep`, `find` and `ls` are on.
- The Compaction pictures have the review of tool history on.
- The Subagent pictures have three model tiers set.
- The pictures of the Dock styles each have their style set.

## The pictures

| File                                                         | What it shows                                                                     |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| `walkthrough.gif`                                            | One turn from the question to the answer, and an edit that opens to its diff      |
| `ask-question.gif`                                           | A question panel: previews, close and open again, two answers, the change         |
| `move-to-background.gif`                                     | `Cmd+B` moves a running command to the background, and its result comes back      |
| `goal-rail.png`                                              | A goal that waits for a wakeup and is met                                         |
| `goal-dock.png`                                              | The Dock while the goal waits                                                     |
| `goal-panel.png`, `goal-panel-met.png`                       | The Goal panel while the goal waits, and after it was met                         |
| `mentions.png`, `mentions-search.png`                        | The lists after `@` and after `@@midnight`                                        |
| `context.png`                                                | The `/context` browser                                                            |
| [Core Theme](../../packages/pi-core-theme/docs/)             | `theme-overview.png`, `theme-diff.png`, `theme-settings.png` and the ten palettes |
| [Dock](../../packages/pi-dock/docs/)                         | `dock-overview.png` and one picture for each of the five styles                   |
| [Ask Question](../../packages/pi-ask-question/docs/)         | `question-panel.png`, `question-dock.png`, `question-answer-row.png`              |
| [Shell Inspector](../../packages/pi-shell-inspector/assets/) | `preview.png`                                                                     |
| [Subagent](../../packages/pi-subagent/docs/)                 | `subagent-overview.png`, `subagent-inspector.png`, `subagent-auto-tiers.png`      |
| [Compaction](../../packages/pi-compaction/docs/)             | `compaction-settings.png`, `compaction-review.png`                                |
| [Recap](../../packages/pi-recap/docs/)                       | `recap-widget.png`, `recap-settings.png`                                          |

A picture that belongs to one package lies in that package, and the root README uses it from there. Some of these folders are part of the npm package, so keep their pictures small. Pictures that more than one README needs, and those of Goal and Core, lie here.

## Make them again

The scripts are local tools and are not part of the repository. The last set was made with `.scratch/readme-capture/`, a folder that Git ignores: `scenes.mjs` records a scene, `render.mjs` and `gif.mjs` draw it, and `place.py` crops, compresses and places the results. Without these scripts, follow the three steps above.

Look at every new picture at full size before you use it. Reject a picture with cut text, an error, a warning, a half-drawn animation, or a real name, path or session.
