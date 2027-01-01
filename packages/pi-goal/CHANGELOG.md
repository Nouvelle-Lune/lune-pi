# Changelog

All notable changes follow [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Changed

- **Clearer goal wait and one-shot wakeup guidance.** Tool descriptions, goal instructions, continuation notices, and refusal replies now state explicitly that an active goal must declare a wait with `wakeup` even while waiting for background shells or subagents, that `wakeup` `wait` requires an already-pending wakeup, and that one-shot sessions (`print`/`json`) without an active goal cannot wait beyond process exit.

### Fixed

- **Unknown arguments on `goal` and `wakeup` are rejected instead of ignored.** Both tool schemas now disallow additional properties without adding parameter aliases, while preserving strict-provider `null` values for unused optional fields and safely rendering validation errors or nullable call arguments.
- **Loop guard ignores structural per-call noise.** Repeated identical tool calls no longer reset the stall counter when they differ only in JSON key order, Pi's declared spilled-output paths (`fullOutputPath` / `full_output_path`), echoed `toolCallId` metadata, Pi `codemode`'s leading wall-time header block, or the clock and random report tags in `subagent_status`.

## [0.1.0] - 2026-12-25

### Added

- **Goals.** `/goal <objective>` keeps the agent working until it reports evidence that the goal is met, says that it needs you, or declares a wait. If it stops without one of these, Pi asks it to go on. `/goal edit`, `pause`, `resume` and `clear` control the goal, and `Esc` pauses it.
- **Wakeups.** The `wakeup` tool lets the agent stop and receive a message from itself later, with or without a goal. Waiting uses no model calls. `/wakeup` shows the pending one, and `/wakeup cancel` removes it.
- **Limits on automatic work.** A goal stops after 3 rounds in a row without progress, or after 50 automatic runs since you last acted. Both can be changed in the Goal tab of `/lune-core-settings`.
- **Objective kept through compaction.** Every model request during a goal has exactly one copy of the current objective. It keeps its place between requests, so the provider's prompt cache stays valid.
- **Goals in the narrative transcript.** With Lune Core Theme's `narrative` tool display, the goal speaks on the transcript's rail as `GOAL`, beside `YOU`. It opens the work with the objective and closes it with what happened, such as `✸ met` with the evidence, `✧ waiting until 14:32` or `? needs you`. A wakeup that arrives opens its turn as `WAKEUP`. Other displays, and Pi without the theme, show the same facts as plain text.
- **Goal in the Dock, with a panel.** With Lune Dock, the goal is an item such as `◐ Goal · 12m`, `✧ Goal · until 14:32` or `? Goal · needs you`. Press `↓`, then `Enter` to open a panel with the whole goal, every run, why each one started and how it ended. Single keys go on, pause, edit, cancel the wakeup or end the goal.
- **Goal on the input box.** Without the Dock, the bottom edge of Lune Core Theme's input box shows the state, such as `GOAL ✧ waiting until 14:32`, so the goal takes no row of its own. Without the theme, Pi's footer shows it.
- **Headless goals.** `pi -p "/goal …"` runs until the goal is finished or cannot go on without you. The exit code is 1 when it did not finish.
