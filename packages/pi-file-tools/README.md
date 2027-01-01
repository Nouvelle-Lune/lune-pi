# Lune File Tools

[![npm version](https://img.shields.io/npm/v/@lune_99/pi-file-tools.svg)](https://www.npmjs.com/package/@lune_99/pi-file-tools) [![npm downloads](https://img.shields.io/npm/dw/@lune_99/pi-file-tools.svg)](https://www.npmjs.com/package/@lune_99/pi-file-tools) [![license](https://img.shields.io/npm/l/@lune_99/pi-file-tools.svg)](LICENSE)

![What the agent reads after three calls, in Pi and with File Tools. A write with backup: true replaces the file in Pi; File Tools stops it and names the unknown field. A plain write also reports 2 lines and 26 bytes. An edit also reports 3 lines added, 2 removed, and the changed lines 3-4 and 31](docs/overview.png)

**The clerk at the file desk for [Pi](https://pi.dev): checks the form, then hands back a receipt.**

Pi's file tools ignore options they don't know. If the agent writes a file with `backup: true`, Pi replaces the file, makes no backup and reports success. File Tools stops that call before anything happens and tells the agent what is supported. After a successful change, it adds the size or the changed lines to the reply, so the agent knows what it did without reading the file again.

Pi's `read`, `write` and `edit` stay in place. File Tools adds no tools, commands or settings.

## Quick start

File Tools needs Pi 1.11.0 and Node.js 22.19.0, or newer. Install from npm:

```bash
pi install npm:@lune_99/pi-file-tools
```

Or install from a checkout of this repository, for example to use a version that is not on npm yet:

```bash
pi install ./packages/pi-file-tools
```

Then start Pi, or run `/reload` in an open session. There is nothing to set up.

## What it does

- **Stops unknown options.** A `read`, `write` or `edit` call with a field Pi doesn't support fails before it touches a file. The same goes for each replacement in an `edit`.
- **Explains what would work.** The error names the field, lists the supported ones and says what the tool does, so the agent can correct the call.
- **Reports the size of a write.** The agent gets the number of lines and bytes it wrote.
- **Reports where an edit landed.** The agent gets the lines added and removed, and where the new text is in the resulting file.
- **Keeps the reply short.** A receipt contains numbers, never your code or a diff. Your transcript shows successful changes as before.

## Reading the replies

An option that `edit` doesn't have, such as `ignoreCase`, stops the whole call:

```text
Unknown edit field(s): edits[0].ignoreCase. Use path and edits: [{oldText, newText}]. Each replacement must match once. Use read to preview without editing. No file operation was performed.
```

A successful write reports the text that was submitted:

```text
Wrote welcome.txt (2 lines, 26 bytes UTF-8).
```

A last line without a line break counts as a line, and an empty file has none. File Tools doesn't read the file back.

A successful edit keeps Pi's reply and adds to it:

```text
Successfully replaced 2 block(s) in hours.md. +3 -2. New/changed lines: 3-4, 31.
```

Line numbers start at 1 and refer to the file after the edit. Up to ten ranges are listed; `...` means there are more. An edit that only deletes text has counts but no range.

## Limits

**File Tools is not an overwrite lock.** A `write` with only `path` and `content` is valid and still replaces the whole file, even if the agent meant to add to it.

It doesn't guess what the agent meant, translate option names, or add backups, append or preview modes. Pi still checks the values of supported options.

## With other extensions

- **Nested calls**, such as those from Codemode, get the same option check. Their successful results stay exactly as Pi returns them, because code reads them.
- **[Core Theme](../pi-core-theme/README.md)** works with File Tools, and neither needs the other.
- **Other replacements** for `read`, `write` or `edit` are left alone, since they may support options that Pi doesn't.
- **[Subagent](../pi-subagent/README.md) runs** use Pi's own file tools without File Tools. A run only loads extensions whose tools it selects, and File Tools has none.

## Does it help?

![Sessions that ended with every file correct, Pi compared with File Tools. Next step needs the size or changed lines, no shell: 53 of 94 and 79 of 94. Some of the same tasks with a shell: 20 of 24 and 19 of 24. Ordinary change: 47 of 48 and 47 of 48. Next step needs information that is not in the receipt: 12 of 24 and 15 of 24. Unsupported option, sent on purpose: 0 of 24 and 24 of 24](docs/results.png)

Yes, when the agent needs the size or the changed lines and has no shell to look them up. With a shell, we found no difference.

We gave the same tasks to three models from different families, with and without File Tools. The plan, the main test and the analysis were fixed before the run.

- **Without a shell, more sessions ended correctly:** 84% with File Tools and 56% without, over 32 tasks. The difference is 28 points, with a 95% interval from 19 to 37 (p < 0.001, tested by task).
- **With a shell, the results were about the same:** 19 of 24 with File Tools and 20 of 24 without. Pi has `bash` by default, and the models used it to count and search. This part is small, so it can't rule out a modest effect either way.
- **Ordinary changes didn't suffer.** Both got 47 of 48 right.
- **Other information is no clear gain.** When the receipt lacked the answer, the difference (15 and 12 of 24) was within chance.
- **Unsupported options no longer overwrite files.** Without File Tools, all 24 sessions lost the original text. With it, none did, and all 24 finished the task. We sent these calls on purpose: none of the 1,128 file calls the models wrote themselves had an unknown option.

The tasks were chosen to need what a receipt contains, so these numbers don't say how often that happens in everyday work. Two of the 96 pairs in the main test are left out because a request timed out; counting them as failures gives the same conclusion.

## References

File Tools grew out of ideas in Oppi, a Pi plugin from Hugging Face's Harness Hub. Oppi's `write` reports lines and bytes, its `edit` shows what changed, and its error for a missing argument lists what the tool takes.

We took these ideas as a starting point, made our own trade-offs and ran [our own experiment](#does-it-help):

- **Line numbers instead of a diff.** The reply stays short however large the edit is. The agent has to read the file if it wants to see the text again.
- **Stop instead of translate.** Oppi accepts common argument names from other tools. File Tools refuses every unknown option, because one like `backup` changes what the call means. That can cost the agent another call.
- **Pi's tools stay in place.** Oppi replaces them with its own versions. File Tools only checks the call and adds to the reply.

Our experiment compares File Tools with Pi's own tools, not with Oppi.

- Harness Hub, [Introducing Oppi: A Pi plugin optimized for the harness leaderboard](https://huggingface.co/blog/harness-hub/introducing-oppi-a-pi-plugin-optimized-for-the-har), Hugging Face, December 17, 2026
- [huggingface/oppi](https://github.com/huggingface/oppi), source code, Apache-2.0

## Development

From the repository root:

```bash
npm install
npm test --workspace=@lune_99/pi-file-tools
npm run typecheck --workspace=@lune_99/pi-file-tools
```

## License

MIT
