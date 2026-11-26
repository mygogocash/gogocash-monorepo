/**
 * Copy of an environment with every GIT_* key removed.
 *
 * Spread this first, then set only the keys the call means to keep
 * (author, committer, GIT_CONFIG_GLOBAL). A later spread of process.env
 * puts GIT_DIR back. git init under an inherited GIT_DIR rewrites the
 * repository that variable names, including the shared clone's
 * core.worktree.
 */
export function scrubGitEnv(env = process.env) {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !key.startsWith("GIT_")),
  );
}
