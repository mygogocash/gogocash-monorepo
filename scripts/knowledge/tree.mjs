import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseFrontmatter } from './frontmatter.mjs';

// Walks knowledge/ and returns every concept, sorted by path. Sorting is
// load-bearing: the AGENTS.md renderer must be deterministic, and readdir
// order is not guaranteed across filesystems.
export async function readTree(root) {
  const concepts = [];

  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.endsWith('.md')) {
        const rel = path.relative(process.cwd(), full);
        const source = await readFile(full, 'utf8');
        concepts.push({ file: rel, ...parseFrontmatter(source, rel) });
      }
    }
  }

  await walk(root);
  return concepts.sort((a, b) => a.file.localeCompare(b.file));
}
