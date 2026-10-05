// Output-path containment for the migration CLIs that write outside the
// repository (census.mjs, synthetic-preview-seed.mjs). Their --out must not
// land inside this checkout, the main checkout or any of its worktrees.
//
// Containment is decided by filesystem identity, the idea of
// apps/api/scripts/diff-index-baseline.ts: the device and inode of every
// existing ancestor of a path are compared with those of the repository
// roots, so a symbolic link, a case variant on a case-insensitive volume or a
// macOS firmlink cannot reach the repository by another spelling.

import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

/** The real path of `path`, resolving its nearest existing ancestor. */
export function realPathOf(path) {
  const missing = [];
  let existing = resolve(path);
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) break;
    missing.unshift(basename(existing));
    existing = parent;
  }
  return join(realpathSync.native(existing), ...missing);
}

/** `dev:ino` of the file or directory at `path`, or null when nothing is there. */
function identityOf(path) {
  try {
    const stat = statSync(path);
    return `${stat.dev}:${stat.ino}`;
  } catch {
    return null;
  }
}

/** Whether `path` or any of its existing ancestors has an identity in `roots`. */
export function insideAny(path, roots) {
  for (let current = resolve(path); ; current = dirname(current)) {
    const identity = identityOf(current);
    if (identity !== null && roots.has(identity)) return true;
    if (dirname(current) === current) return false;
  }
}

function readTrimmed(path) {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

/** Real paths of this checkout, the main checkout and every worktree of the repository. */
function repositoryRoots(repoRoot) {
  const roots = new Set([repoRoot]);
  const dotGit = join(repoRoot, ".git");
  let commonDir = null;
  if (existsSync(dotGit) && statSync(dotGit).isDirectory()) {
    commonDir = dotGit;
  } else {
    const pointer = /^gitdir:\s*(.+)$/m.exec(readTrimmed(dotGit) ?? "");
    if (pointer !== null) {
      const gitDir = resolve(repoRoot, pointer[1].trim());
      const common = readTrimmed(join(gitDir, "commondir"));
      commonDir = common === null ? gitDir : resolve(gitDir, common);
    }
  }
  if (commonDir === null || !existsSync(commonDir)) return [...roots];
  if (basename(commonDir) === ".git") roots.add(realPathOf(dirname(commonDir)));
  const worktrees = join(commonDir, "worktrees");
  if (existsSync(worktrees)) {
    for (const entry of readdirSync(worktrees)) {
      const gitFile = readTrimmed(join(worktrees, entry, "gitdir"));
      if (gitFile !== null) {
        roots.add(realPathOf(dirname(resolve(join(worktrees, entry), gitFile))));
      }
    }
  }
  return [...roots];
}

/**
 * The identities (`dev:ino`) of this checkout, the main checkout and every
 * worktree, for insideAny. `repoRoot` should already be a real path.
 */
export function repositoryRootIdentities(repoRoot) {
  return new Set(repositoryRoots(repoRoot).map(identityOf).filter((identity) => identity !== null));
}
