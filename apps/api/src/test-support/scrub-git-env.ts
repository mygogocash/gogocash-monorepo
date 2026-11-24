/**
 * Copy of an environment with every GIT_* key removed.
 *
 * Spread this first, then set only the keys the call means to keep.
 * A later spread of process.env puts GIT_DIR back. git init under an
 * inherited GIT_DIR rewrites the repository that variable names.
 */
export function scrubGitEnv(
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !key.startsWith('GIT_')),
  );
}
