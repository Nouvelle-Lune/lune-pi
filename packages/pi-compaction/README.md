# Lune Compaction

[![npm version](https://img.shields.io/npm/v/@lune_99/pi-compaction.svg)](https://www.npmjs.com/package/@lune_99/pi-compaction) [![npm downloads](https://img.shields.io/npm/dw/@lune_99/pi-compaction.svg)](https://www.npmjs.com/package/@lune_99/pi-compaction) [![license](https://img.shields.io/npm/l/@lune_99/pi-compaction.svg)](LICENSE)

![The Compaction tab of the Lune settings, here with the review of tool history turned on](docs/compaction-settings.png)

**The one who packs the bag when a [Pi](https://pi.dev) session gets long.**

A long session has to travel lighter. Lune Compaction lets you choose the model that writes the summary: the one of your session or a separate one. Turn on the review of tool history, and it first leaves out output that is no longer useful, then tells you what it left out. Pi keeps its normal compaction workflow and session checkpoints.

## Quick start

Install from npm:

```bash
pi install npm:@lune_99/pi-compaction
```

Then start Pi normally:

```bash
pi
```

Lune compaction is on by default. Run `/compact` as usual, or let Pi compact automatically.

## What it does

- **Gives summaries their own model.** Follow the session model and effort, or select a separate summary model with an independent thinking level.
- **Works with native compaction.** Manual, threshold and overflow compaction keep Pi's handling of previous summaries, split turns and cumulative file operations across consecutive Lune checkpoints, while retrying transient summary stream failures automatically.
- **Preserves failure signals.** Optionally appends concise anti-elongation guidance to summary instructions so unresolved errors, failing tests and ruled-out dead ends survive compaction.
- **Reviews tool output before summarizing.** An optional classifier judges which result fragments are no longer useful, skipping short outputs below the minimum character gate (default 500) and protecting execution outputs that carry failure traces. Each result is aligned to Pi's 2,000-character serialization cap so classification never reviews trailing characters Pi would discard. `codemode` results are reviewed too when every nested call finished, succeeded and used a permitted tool.
- **Optional Tier-1 soft compaction.** Threshold-gated observation masking via Pi's `context_edit` can mask stale verbose tool outputs with structured stubs when context approaches the compaction limit and masking reaches the post-mask ceiling, avoiding premature KV-cache resets while deferring lossy full summarization (`off`, `heuristic`, or `jev` mode, with a consecutive-pass circuit breaker).
- **Shows what was removed.** A `Tool review` entry next to the compaction summary reports removals and the change in summary-input size; expand it for the classifier, reviewed and protected calls, and how much came from the per-result truncation cap and how much from the classifier.
- **Keeps configuration close.** Pick models and review options in the Compaction settings panel, with global defaults and project overrides.
- **Reports failures explicitly.** A failed summary or classification cancels the operation; cancelled or stale work cannot write a checkpoint.

## Compaction settings

Open:

```text
/lune-core-settings compaction
```

Choose **Follow session model** to use the current model and effort. Selecting a separate **Compaction model** makes **Compaction thinking level** independent.

**Jev preprocessing** is off by default. Enable it to review tool history before full summarization, then choose a Pi classifier, set **Drop confidence**, **Jev minimum result size** (default 500 chars) and **Deletable tools**. A whole call is removed only when its tool is permitted, its result meets the minimum size and does not carry execution failure traces, and every result fragment meets the threshold. A call that ran other tools, such as `codemode`, also needs a complete nested record in which every call succeeded and every tool is permitted; otherwise it stays in the summary input unchanged. Summary models and classifiers come from Pi's configured providers.

**Preserve failure signals** (on by default) appends concise failure-preservation guidance to summary instructions. **Summary retry attempts** (default 3, range 0–6) controls automatic backoff retries for transient summary stream errors through Pi's retry policy.

**Soft compaction (Tier 1)** defaults to `off`. Set it to `heuristic` (zero-cost deterministic observation masking) or `jev` (classifier-selective masking, default confidence `0.6`) to replace stale large tool outputs (`>= 1500` chars) outside the recent 20k-token tail with structured stubs when projected context crosses **Soft compaction trigger** (default `0.85`). A pass only commits when it reclaims at least 10,000 tokens and brings context down to **Soft compaction target ceiling** (default `0.5` of trigger tokens); otherwise the KV cache prefix stays untouched for Tier-2 compaction. **Soft compaction pass cap** (default 2) enforces a circuit breaker before requiring a full summary checkpoint.

**Parallel classifier requests** sets how many fragments the classifier reviews at once, from 1 to 16 (default 2). A higher value finishes the review sooner on long tool histories. Each fragment retries temporary transport failures up to twice, after 500 ms and 1 second, within the configured parallelism. Cancellation interrupts the retry delay; a non-retryable error or exhausted retries cancel the compaction, so stay below your provider's rate limit.

`Ctrl+G` switches global/project scope; `Ctrl+R` removes the selected override. Changes apply to the next compaction.

## Tool-history review

A review entry in the transcript, opened, above Pi's own compaction entry:

![The opened Tool review entry: the classifier model, 3 of 13 calls reviewed and removed, 10 protected, and the size before and after](docs/compaction-review.png)

While the classifier and summary run, one row above the editor shows progress (including active summary retries); it disappears when the compaction ends. With [Core Theme](../pi-core-theme/README.md), the top edge of the input box shows it instead, together with Pi's own compaction status: it fills as the classifier answers, then light runs along it while the summary is written. The result is saved as a transcript entry at the point of the compaction, after the retained messages; in the live session that is directly above Pi's compaction summary. It scrolls away with the conversation and is still there after a reload. Press `Ctrl+O` to expand it, as with tool output. Sizes are the characters of the messages entering the summary: `truncation` is what the 2,000-character cap on each tool result removed (matching Pi's `serializeConversation` limit), and `classifier` is what the classifier's decisions removed after that. Tier-1 soft compaction saves a compact `Soft compact` transcript entry recording the mode, masked/kept/protected counts and token reduction. Review and soft compaction never modify the raw on-disk tool transcript.

## Development

```bash
npm install
npm test
npm run typecheck
```

## License

MIT
