// Repo-wide broken-link check for markdown.
//
// WHY: commit 916e72f5 deleted three docs and left five other files pointing at
// them; the GitHub Actions retirement broke nine more. Nothing failed, because
// nothing checks. A dead link in a runbook is discovered during an incident,
// which is the worst possible time.
//
// Runs repo-wide rather than path-filtered on purpose: deleting a SOURCE file
// can break a link in a doc that was not touched by the same commit.
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { findRelativeLinks } from './knowledge/links.mjs';

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.turbo', 'dist', '.next', 'out',
  '.claude', 'test-results', 'coverage', '.expo',
]);

async function collect(dir, found = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await collect(full, found);
    else if (entry.name.endsWith('.md')) found.push(full);
  }
  return found;
}

const files = (await collect('.')).sort();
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
