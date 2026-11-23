/**
 * process.env with every GIT_* variable removed.
 *
 * Git exports GIT_DIR (plus GIT_INDEX_FILE, GIT_WORK_TREE and friends) for the
 * duration of any hook, so a spec runs with them set whenever a hook invokes
 * it. Fixtures build a throwaway repo under tmpdir and shell out to git with
 * `cwd: repo` — but cwd does NOT override an inherited GIT_DIR, so those
 * commands silently target the outer repository.
 *
 * In a normal clone GIT_DIR is the relative string ".git", which happens to
 * resolve inside the temp repo, so the leak stays invisible. In a git worktree
 * it is an absolute path (.git/worktrees/<name>), so the commands retarget the
 * real repository.
 *
 * The leak is also destructive, not merely noisy: `git init` under a leaked
 * worktree GIT_DIR rewrites the real repository's shared config and flips
 * core.bare to true, which breaks the developer's actual checkout until it is
 * manually reset. Scrub the whole GIT_* namespace rather than a denylist of the
 * variables that happen to bite today.
 */
export function gitSafeEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')),
  );
}
