import { execFile } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import type { RunWorktree } from "./types.ts";

const execFileAsync = promisify(execFile);

export interface CreatedWorktree extends RunWorktree {
    /** The worktree folder that matches the parent's working directory. */
    cwd: string;
}

/** How long reading a worktree's changes may take; the turn's notice waits for it. */
const CHANGES_TIMEOUT_MS = 10_000;
/** `git status` lists one line per changed path, and a run can create many. */
const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;

async function git(
    args: string[],
    signal?: AbortSignal,
    options: { timeout?: number } = {},
): Promise<string> {
    try {
        const { stdout } = await execFileAsync("git", args, {
            signal,
            timeout: options.timeout,
            maxBuffer: MAX_OUTPUT_BYTES,
        });

        return stdout.trim();
    } catch (error) {
        const { stderr, killed } = error as { stderr?: unknown; killed?: boolean };
        const detail =
            killed && options.timeout !== undefined
                ? `no answer within ${options.timeout / 1000} s`
                : typeof stderr === "string" && stderr.trim() !== ""
                  ? stderr.trim()
                  : error instanceof Error
                    ? error.message
                    : String(error);

        throw new Error(`git ${args.join(" ")} failed: ${detail}`, { cause: error });
    }
}

/**
 * Check out the parent repository's current HEAD in a detached worktree.
 *
 * The worktree holds the commit only: the parent's staged, unstaged, untracked and ignored files
 * stay where they are, and nothing is stashed or committed for the run.
 */
export async function createRunWorktree(
    parentCwd: string,
    worktreePath: string,
    signal?: AbortSignal,
): Promise<CreatedWorktree> {
    let repoRoot: string;
    let prefix: string;

    try {
        repoRoot = await git(["-C", parentCwd, "rev-parse", "--show-toplevel"], signal);
        // The prefix, not a path relative to repoRoot: the parent's cwd may reach the repository
        // through a symlink that --show-toplevel resolves. Git ends it with a slash.
        prefix = (await git(["-C", parentCwd, "rev-parse", "--show-prefix"], signal)).replace(
            /\/+$/,
            "",
        );
    } catch (error) {
        throw new Error(
            `Worktree isolation needs a Git repository at ${parentCwd}. ${errorMessage(error)}`,
            { cause: error },
        );
    }

    let baseCommit: string;

    try {
        baseCommit = await git(["-C", repoRoot, "rev-parse", "--verify", "HEAD^{commit}"], signal);
    } catch (error) {
        throw new Error(
            `Worktree isolation needs a HEAD commit in ${repoRoot}. ${errorMessage(error)}`,
            { cause: error },
        );
    }

    if (existsSync(worktreePath)) {
        throw new Error(`The worktree path already exists: ${worktreePath}`);
    }

    mkdirSync(dirname(worktreePath), { recursive: true });
    await git(["-C", repoRoot, "worktree", "add", "--detach", worktreePath, baseCommit], signal);

    const cwd = prefix === "" ? worktreePath : join(worktreePath, prefix);

    if (!isDirectory(cwd)) {
        await removeRunWorktree(repoRoot, worktreePath);

        throw new Error(
            `The working directory ${prefix} does not exist in commit ${baseCommit.slice(0, 12)}, ` +
                "so the worktree has no matching folder for the run. Use shared isolation, or " +
                "commit the folder first.",
        );
    }

    return { repoRoot, path: worktreePath, baseCommit, cwd };
}

/** Only for a worktree this package just created and no run uses yet. */
export async function removeRunWorktree(repoRoot: string, worktreePath: string): Promise<void> {
    await git(["-C", repoRoot, "worktree", "remove", "--force", worktreePath]);
}

/** What a run's worktree holds beyond its base commit, committed or not. */
export interface WorktreeChanges {
    /** Whether the checkout is still at the base commit. */
    atBase: boolean;
    commits: number;
    files: number;
    insertions: number;
    deletions: number;
    /** New files and folders that Git does not track; a new folder counts once. */
    untracked: number;
    /** Files and folders that the repository ignores; a folder counts once. */
    ignored: number;
}

/** Reads only: no index refresh, so it never takes a lock that a Git command of the run needs. */
export async function readWorktreeChanges(
    worktree: RunWorktree,
    signal?: AbortSignal,
): Promise<WorktreeChanges> {
    const read = (...args: string[]): Promise<string> =>
        git(["--no-optional-locks", "-C", worktree.path, ...args], signal, {
            timeout: CHANGES_TIMEOUT_MS,
        });
    const [head, commits, diff, status] = await Promise.all([
        read("rev-parse", "HEAD"),
        read("rev-list", "--count", `${worktree.baseCommit}..HEAD`),
        read("diff", "--shortstat", "--no-ext-diff", worktree.baseCommit, "--"),
        read("status", "--porcelain", "--untracked-files=normal", "--ignored"),
    ]);
    const amount = (unit: RegExp): number => Number(unit.exec(diff)?.[1] ?? 0);
    const paths = status.split("\n");

    return {
        atBase: head === worktree.baseCommit,
        commits: Number(commits),
        files: amount(/(\d+) files? changed/),
        insertions: amount(/(\d+) insertions?\(\+\)/),
        deletions: amount(/(\d+) deletions?\(-\)/),
        untracked: paths.filter((line) => line.startsWith("?? ")).length,
        ignored: paths.filter((line) => line.startsWith("!! ")).length,
    };
}

/** `3 files changed, +120 −4 · 1 commit · 2 untracked paths`, or `none`. */
export function describeWorktreeChanges(changes: WorktreeChanges): string {
    const counted = (count: number, one: string): string | undefined =>
        count === 0 ? undefined : `${count} ${one}${count === 1 ? "" : "s"}`;
    const files = counted(changes.files, "file");
    const parts = [
        files && `${files} changed, +${changes.insertions} −${changes.deletions}`,
        counted(changes.commits, "commit"),
        counted(changes.untracked, "untracked path"),
        counted(changes.ignored, "ignored path"),
        // A checkout of an older commit can leave nothing else to count.
        changes.atBase || changes.commits > 0 ? undefined : "another commit checked out",
    ].filter((part) => part !== undefined);

    return parts.length === 0 ? "none" : parts.join(" · ");
}

/**
 * Whether removing the worktree loses nothing. Ignored files count as well: a repository can ignore
 * the folder that a run was asked to write its result to.
 */
export function isWorktreeUnchanged(changes: WorktreeChanges): boolean {
    return (
        changes.atBase &&
        changes.commits === 0 &&
        changes.files === 0 &&
        changes.untracked === 0 &&
        changes.ignored === 0
    );
}

/** Without `--force`, Git itself refuses a worktree that has changed since it was checked. */
export async function removeUnchangedWorktree(worktree: RunWorktree): Promise<void> {
    await git(["-C", worktree.repoRoot, "worktree", "remove", worktree.path]);
}

/** Check out the base commit again, for a run whose unchanged worktree was removed. */
export async function recreateWorktree(worktree: RunWorktree): Promise<void> {
    mkdirSync(dirname(worktree.path), { recursive: true });
    await git([
        "-C",
        worktree.repoRoot,
        "worktree",
        "add",
        "--detach",
        worktree.path,
        worktree.baseCommit,
    ]);
}

/**
 * A continued run must find its own checkout. Only a worktree that the package removed unchanged is
 * recreated first; any other missing one may have held work.
 */
export async function assertWorktreeUsable(worktree: RunWorktree, cwd: string): Promise<void> {
    if (!isDirectory(worktree.path)) {
        throw new Error(
            `The run's worktree is missing: ${worktree.path}. It cannot continue; start a new run.`,
        );
    }

    let inside: string;

    try {
        inside = await git(["-C", worktree.path, "rev-parse", "--is-inside-work-tree"]);
    } catch (error) {
        throw new Error(
            `The run's worktree is not a usable Git worktree: ${worktree.path}. ${errorMessage(error)}`,
            { cause: error },
        );
    }

    if (inside !== "true") {
        throw new Error(`The run's worktree is not a Git work tree: ${worktree.path}.`);
    }

    if (!isDirectory(cwd)) {
        throw new Error(`The run's working directory is missing: ${cwd}.`);
    }
}

function isDirectory(path: string): boolean {
    try {
        return statSync(path).isDirectory();
    } catch {
        return false;
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
