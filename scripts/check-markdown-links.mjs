// Broken-link check for every markdown file git tracks.
//
// WHY: commit 916e72f5 deleted three docs and left five other files pointing at
// them; the GitHub Actions retirement broke nine more. Nothing failed, because
// nothing checks. A dead link in a runbook is discovered during an incident,
// which is the worst possible time.
//
// Runs repo-wide rather than path-filtered on purpose: deleting a SOURCE file
// can break a link in a doc that was not touched by the same commit.
//
// TRACKED FILES ONLY (#1838): the file list comes from git's index, not a
// directory walk. One `expo run:ios` drops ~40k gitignored files under
// apps/app/ios/, vendored CocoaPods READMEs with broken links included, and the
// old walk read them all — so anyone with prebuild output in the tree could not
// push. The gate guards what can ship, and only the index can ship.
//
// Do NOT replace this with a skip-list of directory NAMES. A bare `ios` or
// `android` entry matches at any depth and would silently stop covering the
// tracked native modules (apps/app/modules/*/ios, apps/app/modules/*/android) —
// the same trap apps/app/.gitignore documents for its own load-bearing leading
// slashes.
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { findRelativeLinks } from './knowledge/links.mjs';
import { scrubGitEnv } from './lib/scrub-git-env.mjs';

// maxBuffer: the tracked-file list passed execFileSync's 1 MiB default and crashed the check with
// ENOBUFS (#6402 Part 35). It is a cap, not an allocation: nothing is reserved up front.
const files = execFileSync('git', ['ls-files', '-z'], {
  encoding: 'utf8',
  maxBuffer: 256 * 1024 * 1024,
  env: scrubGitEnv(),
})
  .split('\0')
  .filter((file) => file.endsWith('.md'))
  // The index keeps a file until its deletion is committed; skip the ghosts
  // rather than crash reading a path that is no longer in the worktree.
  .filter((file) => existsSync(file))
  .sort();

const broken = [];

for (const file of files) {
  const body = await readFile(file, 'utf8');
  for (const target of findRelativeLinks(body)) {
    const bare = target.split('#')[0];
    if (bare === '') continue;
    if (!existsSync(path.resolve(path.dirname(file), bare))) {
      broken.push(`${file}: broken link "${target}"`);
    }
  }
}

if (broken.length > 0) {
  for (const line of broken) console.error(`[links] ${line}`);
  console.error(`[links] ${broken.length} broken link(s) in ${files.length} markdown files`);
  console.error('[links] Deleted the target on purpose? Update or de-link the referrers too.');
  process.exit(1);
}

console.log(`[links] ${files.length} markdown files, no broken links`);
