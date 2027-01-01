# Changelog

## [Unreleased]

### Added

- **Claude Code agent guide.** Add a root `CLAUDE.md` that imports `AGENTS.md`, so Claude Code sessions start with the same rules as other agents. The rules stay in `AGENTS.md` only.
- **Shared lint and format checks.** Add ESLint for TypeScript and JavaScript and pin Prettier 3.8.3 to the local Zed formatting rules. Run `npm run format` to apply the style, or `npm run check` to validate formatting, lint, types, tests, and package contents; CI enforces the same checks on both supported Node.js versions.
- **Lune monorepo.** Bring Core and the six Lune extensions into one npm workspace with their existing package names and independent versions. A shared lockfile, Pi SDK 1.3.0 development baseline, root validation commands, and GitHub Actions check all seven packages together.
- **Subagent package in the workspace.** Add `@lune_99/pi-subagent` under `packages/pi-subagent` to the npm workspace and the shared lockfile. The root checks now cover it with the other packages, and the root README lists it with the family, its install line and `/agents`.
- **Goal package in the workspace.** Add `@lune_99/pi-goal` under `packages/pi-goal` to the npm workspace and the shared lockfile. The root checks now cover it with the other packages, and the root README lists it with the family, its install line and `/goal`.
- **Memory package in the workspace.** Add `@lune_99/lune-memory` under `packages/lune-memory` to the npm workspace, the shared lockfile and the root build. The root checks now cover it with the other packages, ESLint uses browser globals for its settings page, and the root README lists it with the family and its install line.
- **Check against the lowest accepted Core.** `npm run core:check` compiles each package against the lowest Core version that it accepts, once npm has that version. In the workspace every package uses the Core beside it, so nothing else noticed when a package needed something that the published Core lacks. `npm run check` and CI run it.
- **Lint for imports from Pi.** ESLint rejects the modules of Pi that an installed extension does not get. In the workspace they are found, because Pi is a development dependency, so no test noticed that Recap 0.2.0 could not load on other machines.
- **Map of the connections between packages.** `CONTRIBUTING.md` lists where the packages meet at run time, which following imports does not show.
- **Native workspace recordings.** Add real Ghostty screenshots, a full Pi walkthrough and a GIF extracted from the recording, including all seven current themes. A repeatable capture script drives the actual plugin workflows with an offline model provider.
- **File Tools joins the workspace.** The shared lockfile and repository checks now cover the optional `@lune_99/pi-file-tools` extension.

### Changed

- **Development and stable branches.** Use `dev` as the default integration branch, merge ordinary changes and stable history locally, and push directly with CI running afterward. Both branches prevent force pushes and deletion; `main` additionally requires PRs and passing checks for promotions and stable hotfixes. Topic branches use purpose-based `<type>/<description>` names, and every PR requires explicit prior user consent. Local drafts that never enter the repository, such as gitignored notes, need no branch and stay out of commits.
- **Unified package names.** Rename all seven workspaces to `@lune_99/pi-lune-extensions-core`, `@lune_99/pi-core-theme`, `@lune_99/pi-dock`, `@lune_99/pi-ask-question`, `@lune_99/pi-shell-inspector`, `@lune_99/pi-compaction` and `@lune_99/pi-recap`, with matching `packages/` directories.
- **Current CI actions.** Use checkout 7.0.1 and setup-node 7.1.0 so the workflow uses their current supported runtimes.
- **Latest plugin sources.** Synchronize all seven local packages, including current rendering, settings, Dock integration and documentation, into the workspace. Adapt development dependency paths to the shared install and retain the Pi SDK 1.3.0 development baseline.
- **License-only README header.** Keep the MIT license badge and drop the CI status badge.
- **Inspector version aligned.** Return `@lune_99/pi-shell-inspector` to 0.1.0 so all seven workspaces share the version published on npm.
- **Single agent guide.** Consolidate the per-package `AGENTS.md` rules into the root guide, delete the duplicated package copies, and keep the Core agent notes local-only in `.gitignore` and `.npmignore`. The copies had drifted apart while repeating the same rules, so agent instructions now change in one place.
- **Local design drafts.** Ignore `.docs/` so working design notes stay out of commits and need no branch.

- **Preview capture from a local skill.** Move the README screenshot and recording pipeline out of `tools/` into the repository-level `capture-readme-previews` skill, drop the root `docs:previews` script, and point the preview guides at the skill. The capture code regenerates maintainer assets rather than shipping with any package, so it no longer belongs in the workspace.
- **Package publishing policy.** The agent guide now prohibits creating GitHub Releases when publishing new versions.
- **One test run for all packages.** `npm test` runs the tests of all packages side by side instead of one package after the other, which takes about half the time.
- **Lint skips agent worktrees.** ESLint ignores `.claude/`, so `npm run check` also works in a checkout that holds worktrees.
- **Pi SDK 1.11.0 development baseline.** Pin the Pi SDK to 1.11.0 in all workspaces. The packages now require the same version, which each of them lists as a breaking change.

### Removed

- **Package `docs:images` generators.** Remove the obsolete `docs:images` scripts and `tools/` renderers from Core Theme, Dock, Ask Question, Compaction and Recap. README pictures now come from recorded Pi sessions, and the old SVG commands would overwrite them with drawings.
- **Review workflow.** Remove `review-workflow/` with its scripts, documents and review records. Nothing has used it since the agent guide stopped asking for a review ledger, and Git history keeps it.
- **Local formatter scripts.** Remove `.scripts/format-ts.sh` from Core and Core Theme and the rule in the agent guide that asked for it. The scripts needed files that exist on one machine only, and `npm run format` does the same.
- **CI workflow inside Core.** GitHub runs only the workflows of the repository root, so this one had no effect.
- **Lune Memory workspace.** Lune Memory now builds in its own repository. The `lune-pi` lockfile covers the remaining Pi packages. [Lune Memory](https://github.com/Nouvelle-Lune/lune-memory)

[Unreleased]: https://github.com/Nouvelle-Lune/lune-pi/commits/dev
