# Lune Goal

![A goal in the transcript: the agent has to wait for data, sets a wakeup, goes on a minute later and reports two lines of evidence when the goal is met](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/docs/previews/goal-rail.png)

**The patient one: give the [Pi](https://pi.dev) agent a goal, and it works until the goal is met, it needs you, or it is waiting for something.**

Without a goal, the agent stops whenever it ends its turn. With one, every stop needs a reason. If the agent stops without giving one, Pi asks it to go on.

Lune Goal also knows how to rest. With a **wakeup**, the agent can stop now and receive a message from itself later. Waiting uses no model calls.

## Quick start

Install from npm:

```bash
pi install npm:@lune_99/pi-goal
```

Then set a goal in Pi:

```text
/goal Make the test suite pass on Node 24. Do not change the public API.
```

A good goal says what must be true at the end, and how to check it.

## Commands

| Command                  | What it does                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------ |
| `/goal <objective>`      | Sets a goal and starts. During a run, the agent takes it up in that run                                |
| `/goal`                  | Shows the objective, state, automatic runs, time and tokens                                            |
| `/goal edit [objective]` | Changes the objective. Without text, it opens the current one in an editor. Also resumes a paused goal |
| `/goal pause`            | Pauses the goal and stops the current run                                                              |
| `/goal resume`           | Goes on with a goal that is paused, waiting, stalled or needs you                                      |
| `/goal clear`            | Ends the goal. A run in progress finishes as an ordinary run                                           |
| `/wakeup`                | Shows the pending wakeup                                                                               |
| `/wakeup cancel`         | Cancels it                                                                                             |

There is one goal at a time.

## When the goal stops

| State         | Meaning                                                                                             | What continues it                   |
| ------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **Waiting**   | The agent explicitly declared a wait with `wakeup` (including for background commands or subagents) | The next message of any kind        |
| **Needs you** | Only you can unblock it. You are told what the agent needs                                          | The next message of any kind        |
| **Stalled**   | A limit was reached, see [Limits](#limits)                                                          | Your message, or `/goal resume`     |
| **Paused**    | You stopped it, a run failed, or the session was reopened                                           | Only `/goal resume` or `/goal edit` |
| **Finished**  | The agent reported evidence for every requirement, or you cleared it                                | Nothing. Set a new goal             |

`Esc` pauses the goal. You can then talk to the agent as usual, and nothing resumes the goal until you do.

A goal is also paused when a run fails, when you reopen or fork the session, and when you move with `/tree`. Pi retries temporary provider errors by itself first. After that, Lune Goal shows the error and does not try again.

`/compact` does not pause the goal. The agent goes on after the compaction, with the current objective.

## In the transcript

With [Lune Core Theme](../pi-core-theme/README.md) and its `narrative` tool display, the goal speaks on the rail beside your own messages:

```text
 ╭─ GOAL ✧ Make the test suite pass on Node 24.                          14:02
 │
 ● Ran 2 commands        npm test, git status
 │
 ├─ GOAL ✧ waiting until 14:32  check the CI run
 ╰─━━━────────────────────────────────────────────────────── 3 calls · 4m 12s

 ╭─ WAKEUP ✧ check the CI run                                            14:32
 │
 ● Ran 1 command         gh run view
 │
 ├─ GOAL ✸ met
 │ ⎿  npm test on Node 24.3: 412 passed, 0 skipped
 ╰─━━─────────────────────────────────────────────────────── 2 calls · 3m 08s
```

`✧` is an open goal, `✸` one that is met, `?` one that needs you, and `✕` one whose run failed. Grey rows only tell that the work goes on or has stopped. In every other display you read the same facts as plain text.

## While you work

With [Lune Dock](../pi-dock/README.md), the goal is an item beside Agents and Shell:

![The Dock while the goal waits: Goal, until 21:33](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/docs/previews/goal-dock.png)

```text
 ◐ Agents · 2 running │ ◐ Goal · 12m                      while the agent works
 ✧ Goal · until 14:32                                     while it waits
 ? Goal · needs you                                       when it asks you
```

Press `↓` in an empty prompt, select **Goal** and press `Enter` to open the panel. It shows the whole goal, every run so far and the next one, and for each run why it started and how it ended. A goal that was met leaves the Dock, but you still reach it there, with its evidence.

![The Goal panel while the goal waits: the next run at 21:33, the first run, and the keys to go on, pause, edit, cancel the wakeup or end the goal](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/docs/previews/goal-panel.png)

![The Goal panel after the goal was met: the second run with its evidence, and what started it](https://raw.githubusercontent.com/Nouvelle-Lune/lune-pi/main/docs/previews/goal-panel-met.png)

| Key                | In the panel                                                 |
| ------------------ | ------------------------------------------------------------ |
| `↑` `↓` or `j` `k` | Select a run. With `Shift`, scroll its details               |
| `g`                | Go on now, like `/goal resume`                               |
| `p`                | Pause, like `/goal pause`                                    |
| `e`                | Edit the objective, like `/goal edit`                        |
| `c`                | Cancel the wakeup, like `/wakeup cancel`                     |
| `x`                | End the goal, like `/goal clear`                             |
| `Esc`              | Close the panel. If the goal needs you, then type the answer |

Without the Dock, the input box of [Lune Core Theme](../pi-core-theme/README.md) carries the state on its bottom edge:

```text
 ╰──────────────────────────────────────── GOAL ✧ waiting until 14:32 ──╯
```

Without either, Pi's footer shows it.

## Changing the goal

Use `/goal edit`, or tell the agent. The agent can change the goal only when it quotes words that you typed after the goal was last set or changed. You always see the old and the new objective.

The quote proves that you wrote the words, not that the change follows from them. Read the change when it appears.

## Wakeups

The agent sets a wakeup itself, for example to check on a deployment in 20 minutes. It also works without a goal: ask the agent to remind you or to look at something later.

- A session has one wakeup. A new one replaces it.
- During an active goal, the agent must explicitly declare a wait with `wakeup` even when waiting on background commands or subagents; simply ending the turn continues the goal. Completion notifications still wake the agent early.
- `wakeup` with `action: "wait"` requires an existing pending wakeup; if none is set, the agent must schedule one with `action: "set"`.
- A wakeup arrives at most once. A cancelled or replaced one never arrives.
- If it comes due during a run or during `/compact`, it arrives right after that.
- Pausing or finishing a goal cancels a wakeup that the agent set for that goal. Other wakeups stay.
- Wakeups run only while Pi is open. If you close Pi and open the session again before the time, the wakeup is still set. If the time has passed, you are told that it was missed.
- In one-shot modes (`print` or `json`) without an active goal, Pi exits when the turn ends, so `wakeup` refuses to schedule or wait beyond process exit.

If the same session is open in two Pi windows, each has its own timer.

## Limits

Open `/lune-core-settings goal` to change them.

| Setting             | Default      | Meaning                                                                |
| ------------------- | ------------ | ---------------------------------------------------------------------- |
| **Stalled rounds**  | 3            | Rounds in a row without a reason to stop and without a new tool result |
| **Automatic runs**  | 50           | Continuations and wakeups since you last typed, resumed or edited      |
| **Shortest wakeup** | 1 minute     | The agent cannot set a sooner one                                      |
| **Longest wakeup**  | 1440 minutes | The agent cannot set a later one                                       |

Repeated calls with the same input and result do not count as progress. The guard ignores metadata such as temporary log paths and the changing clock and safety tags in `subagent_status`. It does not guess which numbers, timestamps or ordinary log lines are meaningful.

A goal uses your model quota for as long as it runs. There is no token budget, so set a lower limit for automatic runs if you want a tighter bound.

## Headless use

```bash
pi -p "/goal Update the changelog for the last release"
```

Pi stays open until the goal is finished, paused, stalled or needs you, including while it waits for a wakeup. If the goal is not finished, the reason goes to standard error and the exit code is 1.

## Good to know

- The goal is kept in the session, so there is no extra file. It follows the branch you are on.
- The agent decides when the goal is met. Nothing checks its evidence, so look at it yourself.
- A goal does not give the agent more permissions.
- The `goal` and `wakeup` tools belong to the main agent. [Subagents](../pi-subagent/README.md) do not get them.

## Development

```bash
npm test --workspace=@lune_99/pi-goal
npm run typecheck --workspace=@lune_99/pi-goal
```

`src/host.ts` connects Pi's events to the rules, and `src/decision.ts` holds the decision at the end of a run.

## License

MIT
