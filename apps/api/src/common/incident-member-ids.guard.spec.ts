import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

/**
 * #3516: incident #3103's member user ID and merchant order number were used
 * as Swagger examples and test fixtures, and new specs copied them from there
 * (#4105 and 7582dd88a brought the user ID back after the first clean-up).
 * Fixtures use synthetic values instead (`aaaaaaaaaaaaaaaaaaaa3516`,
 * `9000000000003516`). This guard fails if either real value appears in any
 * file under apps/api again. It holds only SHA-256 digests, so the guard does
 * not spread the values itself.
 */
const BANNED_DIGESTS: ReadonlySet<string> = new Set([
  // the member's user ID (24-character hex ObjectId)
  '1290f8a9026995b96ae53cd91bd6b9071ef94d1ba92d55696dce69e591f662d3',
  // the merchant order number (16 digits)
  'f9082fc304bbf391ae329dd68e5e7d44b106bdd5549444ee39150dacb672a201',
]);

const API_ROOT = join(__dirname, '..', '..');
const SCANNED_DIRS = ['src', 'test', 'scripts'];
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'coverage']);
const SCANNED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
]);
// A whole 24-character hex token or a whole 16-digit number.
const CANDIDATE = /(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])|(?<!\d)\d{16}(?!\d)/gi;

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function bannedTokenCount(text: string, digests: ReadonlySet<string>): number {
  let hits = 0;
  for (const match of text.matchAll(CANDIDATE)) {
    if (digests.has(sha256(match[0].toLowerCase()))) hits += 1;
  }
  return hits;
}

function* scannedFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIPPED_DIRS.has(name)) yield* scannedFiles(path);
    } else if (SCANNED_EXTENSIONS.has(extname(name))) {
      yield path;
    }
  }
}

describe('#3516 incident member identifiers', () => {
  it('appear in no file under apps/api', () => {
    const offenders: string[] = [];
    for (const dir of SCANNED_DIRS) {
      for (const file of scannedFiles(join(API_ROOT, dir))) {
        if (bannedTokenCount(readFileSync(file, 'utf8'), BANNED_DIGESTS) > 0) {
          offenders.push(relative(API_ROOT, file));
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('finds a banned token by digest, whole tokens only, any case', () => {
    const digests = new Set([
      sha256('aaaaaaaaaaaaaaaaaaaa3516'),
      sha256('9000000000003516'),
    ]);
    expect(bannedTokenCount("user: 'AAAAAAAAAAAAAAAAAAAA3516'", digests)).toBe(
      1,
    );
    expect(
      bannedTokenCount(
        'order 9000000000003516, again 9000000000003516',
        digests,
      ),
    ).toBe(2);
    // a longer number or hex run that merely contains the value is not a match
    expect(
      bannedTokenCount(
        '19000000000003516 and aaaaaaaaaaaaaaaaaaaa35160',
        digests,
      ),
    ).toBe(0);
  });
});
