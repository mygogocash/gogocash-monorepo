import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/**
 * Drift guard (#5305): every flag the API sets itself carries its source.
 *
 * `PUT /admin/transactions/:id/flag` may refuse to remove a flag the system
 * set (`SYSTEM_FLAG_REMOVAL_REFUSE_ENABLED`), and the Transactions row says
 * who set each flag. Both read `flag_source`, which the system writes through
 * `systemFlag()` (src/common/transaction-flag-source.ts) together with
 * `flagged: true` and the machine `flag_reason`. A new site that wrote
 * `flagged: true` by hand would leave the row's source as it was: an admin's
 * flag that the system then held again would still read as the admin's, and
 * an admin could remove the system's hold.
 *
 * So `flagged: true` may be written only in that helper. The other places it
 * appears in code are reads (Mongo filters), each named below with its count.
 * Comments are not code and are skipped.
 */

const API_SRC = path.resolve(__dirname, '..');

const HELPER = 'common/transaction-flag-source.ts';

/** Places that read `flagged: true` rather than write it, with their counts. */
const READS: Readonly<Record<string, { count: number; why: string }>> = {
  'withdraw/held-order-withdrawable.ts': {
    count: 1,
    why: 'heldOrderMongoExclusion: the $nor clause that leaves held orders out of the balance.',
  },
  'admin/transactions/transactions.service.ts': {
    count: 1,
    why: 'narrowingClauses: the flagged-only list filter (#4195 BE-31).',
  },
};

const FLAGGED_TRUE = [
  /\bflagged\s*[:=]\s*true\b/g,
  /['"`]flagged['"`]\s*:\s*true\b/g,
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    // Specs and test support set up stored rows; they are not writers.
    if (!full.endsWith('.ts') || full.endsWith('.spec.ts')) return [];
    if (full.includes(`${path.sep}test-support${path.sep}`)) return [];
    if (full.includes(`${path.sep}testing${path.sep}`)) return [];
    return [full];
  });
}

/** The source with its comments blanked, so a comment never counts. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');
}

function flaggedTrueCounts(): Map<string, number> {
  const counts = new Map<string, number>();
  for (const file of sourceFiles(API_SRC)) {
    const code = withoutComments(readFileSync(file, 'utf8'));
    let count = 0;
    for (const pattern of FLAGGED_TRUE) {
      count += [...code.matchAll(pattern)].length;
    }
    if (count > 0) {
      counts.set(path.relative(API_SRC, file).split(path.sep).join('/'), count);
    }
  }
  return counts;
}

describe('system flag source inventory (#5305)', () => {
  const counts = flaggedTrueCounts();

  it('finds the helper, so a broken scan cannot pass vacuously', () => {
    expect(counts.get(HELPER)).toBeGreaterThan(0);
  });

  it('writes flagged: true only through systemFlag()', () => {
    const unexplained = [...counts.entries()]
      .filter(([file, count]) => {
        if (file === HELPER) return false;
        return READS[file]?.count !== count;
      })
      .map(([file, count]) => `${file} (${count})`);
    expect({
      unexplained,
      fix: 'Write a system flag with ...systemFlag(reason) from src/common/transaction-flag-source.ts, or list a read here with its reason.',
    }).toEqual({ unexplained: [], fix: expect.any(String) });
  });

  it('does not keep a read the code no longer has', () => {
    const stale = Object.keys(READS).filter(
      (file) => counts.get(file) !== READS[file].count,
    );
    expect(stale).toEqual([]);
  });

  it('skips comments: a comment naming flagged: true is not a write', () => {
    expect(
      withoutComments('// the row keeps flagged: true\nconst a = 1;'),
    ).not.toMatch(FLAGGED_TRUE[0]);
    expect(
      withoutComments('/* Held means `flagged: true`. */ const a = 1;'),
    ).not.toMatch(FLAGGED_TRUE[0]);
    // A URL in a string is not a comment.
    expect(
      withoutComments("const u = 'https://x.test'; flagged = true;"),
    ).toMatch(/flagged = true/);
  });
});
