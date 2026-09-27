import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * docs/migration/tx-sites.md maps every Mongo `withTransaction(` site to the
 * Postgres approach and concurrency test it needs before its migration wave.
 * A site added or removed without updating that map would be ported blind, so
 * this sweep pins the map's per-file counts to the source.
 */
const REPO_ROOT = resolve(__dirname, '../../../..');
const SRC_ROOT = resolve(REPO_ROOT, 'apps/api/src');
const MAP_PATH = resolve(REPO_ROOT, 'docs/migration/tx-sites.md');
const SITE = /\bwithTransaction\(/g;

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      out.push(...listSourceFiles(fullPath));
    } else if (entry.endsWith('.ts') && !entry.endsWith('.spec.ts')) {
      out.push(fullPath);
    }
  }
  return out;
}

function sourceCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const file of listSourceFiles(SRC_ROOT)) {
    const matches = readFileSync(file, 'utf8').match(SITE);
    if (matches?.length) {
      counts[relative(REPO_ROOT, file)] = matches.length;
    }
  }
  return counts;
}

function mapCounts(): Record<string, number> {
  const doc = readFileSync(MAP_PATH, 'utf8');
  const block =
    /<!-- tx-sites-counts:start -->\s*```json\s*([\s\S]*?)```\s*<!-- tx-sites-counts:end -->/.exec(
      doc,
    );
  if (!block)
    throw new Error('tx-sites.md is missing its per-file counts block');
  return JSON.parse(block[1]) as Record<string, number>;
}

describe('Mongo transaction site map (docs/migration/tx-sites.md)', () => {
  it('lists every withTransaction( site in apps/api/src, file by file', () => {
    expect(mapCounts()).toEqual(sourceCounts());
  });

  it('has one detail section per mapped site', () => {
    const doc = readFileSync(MAP_PATH, 'utf8');
    const total = Object.values(mapCounts()).reduce((sum, n) => sum + n, 0);
    const sections =
      doc.match(/^### \d+\. `apps\/api\/src\/[^`]+:\d+`/gm) ?? [];
    expect(sections).toHaveLength(total);
  });
});
