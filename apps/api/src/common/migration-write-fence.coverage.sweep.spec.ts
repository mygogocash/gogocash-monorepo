import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * The write fence wraps the driver calls it can see. This sweep reads the
 * non-spec src as text and fails on the calls it cannot see: DDL-like driver
 * helpers, raw commands other than the hello probe, and $out or $merge stages
 * outside an allowlist, which the fence can only report as site=unknown.
 */

const SRC = resolve(__dirname, '..');
const FENCE_FILE = 'common/migration-write-fence.ts';
const DRIVER_IMPORT = /from ['"](?:mongoose|@nestjs\/mongoose|mongodb)['"]/;
const BANNED_CALLS: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'initializeOrderedBulkOp/initializeUnorderedBulkOp',
    /\binitialize(?:Ordered|Unordered)BulkOp\b/,
  ],
  ['GridFSBucket', /\bGridFSBucket\b/],
  ['runCursorCommand', /\brunCursorCommand\b/],
  ['dropCollection', /\bdropCollection\(/],
  ['renameCollection', /\brenameCollection\(/],
  ['dropDatabase', /\bdropDatabase\(/],
];
const COMMAND_CALL = /\.command\(([^)]*)\)/g;
const STAGE = /['"]\$(?:out|merge)['"]|\$(?:out|merge)\b\s*:/;
/** Files allowed to name an $out or $merge stage, with the reason. */
const STAGE_ALLOWLIST: Readonly<Record<string, string>> = {
  'migration/read-only-source.ts':
    'a guard that refuses $out and $merge stages',
};

function sourceFiles(dir: string = SRC): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      files.push(...sourceFiles(path));
    } else if (name.endsWith('.ts') && !name.endsWith('.spec.ts')) {
      files.push(path);
    }
  }
  return files;
}

function fromSrc(file: string): string {
  return relative(SRC, file);
}

function bannedDriverCalls(source: string): string[] {
  const found = BANNED_CALLS.filter(([, pattern]) => pattern.test(source)).map(
    ([name]) => name,
  );
  for (const match of source.matchAll(COMMAND_CALL)) {
    const argument = (match[1] ?? '').trim();
    if (argument !== '{ hello: 1 }') found.push(`command(${argument})`);
  }
  return found;
}

describe('migration-write-fence: coverage sweep', () => {
  it('self-test: a planted non-hello command and a dropCollection call are both caught', () => {
    const planted = [
      "import { Connection } from 'mongoose';",
      'export async function reset(db: Connection) {',
      "  await db.db.command({ insert: 'x' });",
      "  await db.db.dropCollection('x');",
      '}',
    ].join('\n');
    expect(DRIVER_IMPORT.test(planted)).toBe(true);
    expect(bannedDriverCalls(planted)).toEqual(
      expect.arrayContaining(["command({ insert: 'x' })", 'dropCollection']),
    );
  });

  it('given the current src > then no banned driver call sits outside the fence file', () => {
    const findings: string[] = [];
    for (const file of sourceFiles()) {
      const source = readFileSync(file, 'utf8');
      if (fromSrc(file) === FENCE_FILE || !DRIVER_IMPORT.test(source)) continue;
      for (const call of bannedDriverCalls(source)) {
        findings.push(`${fromSrc(file)}: ${call}`);
      }
    }
    expect(findings).toEqual([]);
  });

  it('given the current src > then only app.module.ts names the factory, and only the fence file defines the install', () => {
    const naming = (needle: string): string[] =>
      sourceFiles()
        .filter(
          (file) =>
            fromSrc(file) !== FENCE_FILE &&
            readFileSync(file, 'utf8').includes(needle),
        )
        .map(fromSrc);
    expect(naming('legacyWriteFenceConnectionFactory')).toEqual([
      'app.module.ts',
    ]);
    expect(naming('installLegacyWriteFence(')).toEqual([]);
  });

  it('pins the $out and $merge detector on fixtures', () => {
    expect(STAGE.test("{ $merge: { into: 'x' } }")).toBe(true);
    expect(STAGE.test("'$out'")).toBe(true);
    expect(STAGE.test("'$outcome'")).toBe(false);
    expect(STAGE.test('prose naming `$merge` in backticks')).toBe(false);
  });

  it('given the current src > then $out and $merge stages appear only in allowlisted files, and each entry still has one', () => {
    const hits = sourceFiles()
      .filter(
        (file) =>
          fromSrc(file) !== FENCE_FILE &&
          STAGE.test(readFileSync(file, 'utf8')),
      )
      .map(fromSrc);
    expect(hits.filter((rel) => !(rel in STAGE_ALLOWLIST))).toEqual([]);
    for (const rel of Object.keys(STAGE_ALLOWLIST)) {
      expect(hits).toContain(rel);
    }
  });
});
