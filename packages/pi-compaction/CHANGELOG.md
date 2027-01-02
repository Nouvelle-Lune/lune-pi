# Changelog

All notable changes to this project will be documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).

## [Unreleased]

### Changed

- **Tool Review shows on the input box with Core Theme.** Its progress is now part of the theme's
  compaction display on the top edge, as `◐ Reviewing 53 calls… 29/61`, where the count is of
  classifier requests. Before, a `◐ TOOL REVIEW` banner stood above the box. Without the theme, or
  with an older one, the progress row stays as it was. This needs Core 0.3.1.

## [0.3.0] - 2026-12-25

### Added

- **Tier-1 threshold-gated soft compaction (`context_edit`).** Added an optional `turn_end`
  observation-masking pass (`softCompactionMode`: `off` default, `heuristic`, or `jev`) that masks
  stale verbose tool outputs outside the recent 20k-token tail with structured stubs only when
  context reaches the trigger threshold and masking satisfies both the minimum reclaim and
  post-mask watermark ceiling, avoiding premature KV-cache resets. Includes a consecutive-pass
  circuit breaker, execution failure-signal protection, and a `Soft compact` transcript entry
  renderer.
- **Anti-elongation failure-signal guidance.** Added `preserveFailureSignals` (enabled by default),
  appending concise instructions to compaction summaries so unresolved errors, failing tests and
  ruled-out approaches survive checkpointing.
- **Configurable summary retries and Jev size gate.** Added `summaryMaxRetries` (default `3`,
  range `0–6`) and `jevMinResultChars` (default `500`), plus `serializedCharsBefore` and
  `serializedCharsAfter` telemetry on `ToolReviewReport` and checkpoint records.

### Changed

- **BREAKING:** **Pi 1.11.0 or newer.** The package is tested with this version. Update Pi first, or stay
  on Compaction 0.2.0.
- **Aligned pre-summarization Jev with Pi's 2,000-character serialization cap.** Reduced
  `MAX_TOOL_RESULT_CHARS` and `CHUNK_CHARS` from 8,000/4,000 to `2,000` so Jev classifies each
  eligible result in a single request instead of scoring trailing characters that Pi's
  `serializeConversation` immediately discards. Results below `jevMinResultChars` and execution
  outputs containing non-`isError` failure traces are now protected automatically.
- **Neutral `Tool review` notice lead.** The review progress and transcript rows now style their
  leading glyph in `muted` and the `Tool review` title in `text`, reserving `accent` for focus
  indicators.
- **Tool review inside Core Theme.** While the theme renders the transcript, the progress row becomes
  the composer deck's `◐ TOOL REVIEW` banner and the saved result becomes the theme's record card
  with the model, reviewed calls and the truncation/classifier split. Without the theme both keep
  their existing rows, and a card that fails to render falls back to them instead of taking the
  process down.

### Fixed

- **`/compact` goes on when an extension saves an entry.** Every entry that was saved while the summary
  was written ended the compaction with `Compaction cancelled`, for example the one of `/goal pause`.
- **Summary stream retry restoration.** `createSummaryStream` now forwards provider `error` and
  `aborted` stop reasons cleanly to Pi's `retryAssistantCall`, and `CompactionController` passes
  the configured retry policy and progress callbacks to native `compact()` instead of failing on
  the first transient stream drop. Progress widgets mounted during retries are cleared reliably on
  failure or cancellation.
- **Cumulative file tracking across extension compactions.** `mergePriorExtensionFileOps` now
  carries forward `readFiles` and `modifiedFiles` from prior `fromHook: true` checkpoints into
  `preparation.fileOps`, preventing `<read-files>` and `<modified-files>` from resetting on
  consecutive Lune compactions.
- **TUI-safe retry and error reporting.** Routed classifier transport retries and compaction error
  or warning notices through Pi's review progress widget and `ctx.ui.notify` when a UI is active,
  falling back to `console.warn`/`console.error` only in headless sessions or when `notify` fails.
  This stops raw `stderr` writes from overwriting the live prompt and border during interactive TUI
  runs.

## [0.2.0] - 2026-11-28

### Added

- **Parallel classifier requests.** Set how many fragments the tool-history review classifies at once (1–16, default 2) in the Compaction settings. Raise it to finish long reviews sooner; a rate-limited request still cancels the compaction. Embedded hosts pass the value as `jev.concurrency`.

### Changed

- **Review result in the transcript**: The review result is now a saved `Tool review` entry next to Pi's compaction summary instead of a status notification, which Pi removed when the checkpoint committed. The entry shows disjoint removal counts and the summary-input size; Ctrl+O adds the classifier, reviewed and protected calls, and the split between per-result truncation and classifier drops. One row above the editor shows request progress while the review and summary run and disappears when the compaction ends, so nothing stays pinned. Drops inside fully removed calls no longer inflate the fragment count. Because the entry follows the checkpoint, an immediate second `/compact` reports Pi's "Nothing to compact" instead of "Already compacted".
- **Reviewed `codemode` results**: A result that ran nested tools is now a review candidate when its nested record is complete, every nested call succeeded and every nested tool is in **Deletable tools**; otherwise it stays protected with a specific reason. Pi lists file operations before the review, so `readFiles`, `modifiedFiles` and the summary's file lists can still name files that only a removed call touched, as for removed `read` calls.
- **Classifier selection copy.** The classifier field now describes what the classifier rates, and its automatic choice reads **Automatic · first available classifier**. The unavailable-classifier guidance matches Subagents and points to `/lune-core-settings → Compaction → Classifier model`; behavior is unchanged.
- **Native summary behavior on Pi 1.6.0.** Summary requests use the selected model’s output limit. Custom `/compact` instructions apply to both summaries when Pi splits a turn.
- **Core 0.2 dependency.** Require `@lune_99/pi-lune-extensions-core@^0.2.1`. The earlier `^0.1.0` range excluded Core 0.2, so an installation kept Core 0.1.0 beside the newer Core that other Lune packages load.

### Fixed

- **Retry interrupted classifier requests.** Retry temporary connection failures, including `fetch failed` and `UND_ERR_SOCKET`, up to twice with cancellable backoff at the configured parallelism. Quota and billing failures bypass retries; non-retryable errors and exhausted retries still cancel compaction.

- **Pi 1.5 SDK compatibility.** Define the settings schema directly with TypeBox so SDK consumers and local checks do not depend on Pi's legacy import mapping. Existing settings values, defaults and storage stay unchanged.

- **Pi package discovery.** Add the `pi-package`, `pi`, and `pi-coding-agent` npm keywords. The discovery keyword makes the package eligible for the official Pi package gallery once published.

## [0.1.0] - 2026-10-16

### Added

- **Follow session model**: Add a default summary-model choice that inherits the current session model and effort at the start of each compaction. Selecting a separate model retains independent thinking-level configuration.
- **Dedicated summary model**: Run manual, threshold and overflow compaction with a separately selected Pi model and thinking level, without changing the session model. Pi's native `compact()` still owns prompts, split turns, previous-summary updates, file operations and checkpoint writing.
- **Tool history review**: Optionally ask a Pi-registered classifier whether each fragment of an eligible tool result is safe to drop before summarizing. A call and its result are removed only when every fragment meets the drop confidence (default `0.7`); fragments exceeding the classifier window keep their arguments and are replaced with placeholders or preserved, while any other classification failure cancels the compaction.
- **Explicit cancellation**: Any summary or classification failure returns a cancel result instead of falling back to native compaction. `abortCompaction()`, session switches and leaf changes stop pending requests, and late results can never commit a checkpoint.
- **Lune settings section**: Configure the summary model, thinking level, classifier, drop confidence and deletable tools in the unified Lune panel with global and project scopes. Interception is on by default; Pi owns provider authentication and model capabilities.
- **Review notice and checkpoint metadata**: Show one dim single-line notification with the classifier, checked calls, disjoint edit counts and summary-input size. Each checkpoint records the summary model, effective thinking level and review statistics under `details.luneCompaction`.
- **Embedding API**: `installCompaction` and `createCompactionExtension` accept resolved options from the host instead of reading settings; returning `null` leaves native Pi compaction untouched. `CompactionController.getRun()` returns an isolated snapshot of the current run.
- **Visual README.** Introduce the extension with feature highlights, npm installation steps and previews rendered from its real TUI components. Regenerate the SVG and PNG assets with `npm run docs:images`.

### Changed

- **Published Core dependency.** Require `@lune_99/pi-lune-core@^0.1.0` from npm instead of a sibling checkout. Core remains a mandatory runtime dependency for shared infrastructure and settings.

- **Native Settings and Panel composition**: The configured installer binds Core
  Settings and independently registers its Panel through native Pi lifecycle callbacks.
  ResourceScope owns reverse cleanup; compaction cancellation stays plugin-owned.
  Models resolve directly through Pi, while selectors use Core's `/panel` helper.
  Existing settings IDs, policy controls and embedded-options contracts are unchanged.

- **Summary enabled by default**: Lune compaction now runs without an explicitly selected summary model and follows the session model and effort. Existing global and project overrides still apply, so select a model to keep summaries separate and turn Lune compaction off to keep Pi's native summary.
- **Concise review notice**: Collapse the tool-history review notification into a single line with the classifier, checked calls, disjoint edit counts and summary-input size. Drops inside fully removed calls no longer inflate the fragment count, so each entry describes a separate change.
