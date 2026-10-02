import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  collectCodeIndexes,
  type CodeIndexDeclaration,
  type CodeIndexInventory,
} from '../../scripts/data-contracts/code-indexes';
import {
  INDEX_DIFF_CLASSES,
  diffIndexes,
  formatIndexDiffMarkdown,
  parseIndexBaseline,
  type IndexDiffReport,
  type IndexDiffRow,
  type LiveIndex,
} from '../../scripts/data-contracts/index-diff';
import { runDiffIndexBaseline } from '../../scripts/diff-index-baseline';
import {
  normalizeIndexSpec,
  type MongoIndexBaseline,
} from '../../scripts/export-mongo-index-baseline';

const REPO_ROOT = join(__dirname, '../../../..');
const FIXTURE = join(__dirname, 'fixtures/baseline-v2.synthetic.json');
const SYNTHETIC_HOST = 'synthetic-preview-host.invalid';

function readFixture(): MongoIndexBaseline {
  return JSON.parse(readFileSync(FIXTURE, 'utf8')) as MongoIndexBaseline;
}

function declaration(
  overrides: Partial<CodeIndexDeclaration> &
    Pick<CodeIndexDeclaration, 'collection' | 'name' | 'key'>,
): CodeIndexDeclaration {
  return {
    defaultName: false,
    unique: false,
    sparse: false,
    partialFilterExpression: null,
    expireAfterSeconds: null,
    collation: null,
    unstated: [],
    aliases: [],
    source: 'schema',
    ref: `apps/api/src/${overrides.collection}.schema.ts#Schema`,
    autoIndex_effective: true,
    ...overrides,
  };
}

function inventoryOf(
  declarations: CodeIndexDeclaration[],
  collections = [...new Set(declarations.map((entry) => entry.collection))],
): CodeIndexInventory {
  return {
    collections: [...collections].sort(),
    declarations,
    unresolvedSites: [],
    unresolvedExports: [],
    modelCreateIndexesSites: [],
    survey: {
      schemaContracts: 0,
      schemaIndexes: 0,
      migrationFiles: 0,
      migrationExports: 0,
      migrationIndexes: 0,
      createIndexFiles: 0,
      createIndexCalls: 0,
      resolvedCalls: 0,
      unresolvedCalls: 0,
      modelCreateIndexesCalls: 0,
    },
  };
}

function live(
  overrides: Partial<LiveIndex> & Pick<LiveIndex, 'name' | 'key'>,
): Record<string, unknown> {
  return {
    unique: false,
    sparse: false,
    partialFilterExpression: null,
    expireAfterSeconds: null,
    collation: null,
    hidden: false,
    otherOptions: {},
    uniqueNulls: null,
    multikey: 'unknown',
    multikeyFields: [],
    multikeyUnknownFields: [],
    pgTraits: [],
    meta: { v: 2, collationVersion: null },
    ...overrides,
  };
}

function baselineOf(
  collections: { name: string; indexes: Record<string, unknown>[] | null }[],
): unknown {
  return {
    baselineVersion: 2,
    target: { host: SYNTHETIC_HOST, database: 'test', databaseSource: 'uri' },
    traitLegend: {},
    summary: {},
    collections: collections.map((entry) => ({
      name: entry.name,
      type: entry.indexes === null ? 'view' : 'collection',
      estimatedDocumentCount: entry.indexes === null ? null : 7,
      indexes: entry.indexes,
      skipped:
        entry.indexes === null ? 'views have no indexes of their own' : null,
    })),
  };
}

function row(
  report: IndexDiffReport,
  collection: string,
  name: string,
): IndexDiffRow | undefined {
  return report.rows.find(
    (entry) => entry.collection === collection && entry.name === name,
  );
}

const ID = { name: '_id_', key: [['_id', 1]] as [string, number][] };

describe('parseIndexBaseline (#3044 S5)', () => {
  it.each([1, 3, '2', undefined])(
    'refuses baselineVersion %p',
    (baselineVersion) => {
      expect(() =>
        parseIndexBaseline({ ...readFixture(), baselineVersion }),
      ).toThrow(/^BASELINE_VERSION_UNSUPPORTED/);
    },
  );

  it('refuses a malformed index by path, never by value', () => {
    const fixture = readFixture();
    (fixture.collections[0]!.indexes![1] as unknown as { key: unknown }).key = {
      user_id: 1,
    };
    expect(() => parseIndexBaseline(fixture)).toThrow(
      'BASELINE_INVALID collections[0].indexes[1].key',
    );
  });

  it('keeps only index definitions: no target, counts or meta', () => {
    const parsed = parseIndexBaseline(readFixture());
    const text = JSON.stringify(parsed);
    expect(text).not.toContain(SYNTHETIC_HOST);
    expect(text).not.toContain('estimatedDocumentCount');
    expect(text).not.toContain('"meta"');
    expect(text).not.toContain('multikey');
    expect(Object.keys(parsed)).toEqual(['baselineVersion', 'collections']);
  });
});

describe('the synthetic baseline fixture (#3044 S5)', () => {
  it('is exactly what the exporter writes: every index re-normalizes to itself', () => {
    const fixture = readFixture();
    expect(fixture.baselineVersion).toBe(2);
    expect(fixture.summary.multikeyProbe.mode).toBe('skipped');
    let count = 0;
    for (const collection of fixture.collections) {
      for (const index of collection.indexes ?? []) {
        count += 1;
        const raw: Record<string, unknown> = {
          v: index.meta.v,
          key: Object.fromEntries(index.key),
          name: index.name,
          ...index.otherOptions,
        };
        if (index.unique) raw.unique = true;
        if (index.sparse) raw.sparse = true;
        if (index.partialFilterExpression !== null) {
          raw.partialFilterExpression = index.partialFilterExpression;
        }
        expect(normalizeIndexSpec(raw)).toEqual(index);
      }
    }
    expect(count).toBe(fixture.summary.indexCount);
  });
});

describe('diffIndexes classification (#3044 S5)', () => {
  it('matches a schema declaration and treats _id_ as implicit', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({ collection: 'points', name: 'a_1', key: [['a', 1]] }),
      ]),
      parseIndexBaseline(
        baselineOf([
          {
            name: 'points',
            indexes: [live(ID), live({ name: 'a_1', key: [['a', 1]] })],
          },
        ]),
      ),
    );
    expect(row(report, 'points', 'a_1')?.class).toBe('match');
    expect(row(report, 'points', '_id_')).toMatchObject({
      class: 'match',
      declared: [expect.objectContaining({ source: 'implicit' })],
    });
  });

  it('separates name-mismatch, definition-mismatch and live-undeclared', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({
          collection: 'points',
          name: 'points_user',
          key: [['user_id', 1]],
        }),
        declaration({
          collection: 'points',
          name: 'code_1',
          key: [['code', 1]],
        }),
      ]),
      parseIndexBaseline(
        baselineOf([
          {
            name: 'points',
            indexes: [
              live(ID),
              live({ name: 'user_id_1', key: [['user_id', 1]] }),
              live({ name: 'code_1', key: [['code', 1]], unique: true }),
              live({ name: 'legacy_1', key: [['legacy', 1]] }),
            ],
          },
        ]),
      ),
    );
    expect(row(report, 'points', 'user_id_1')).toMatchObject({
      class: 'name-mismatch',
      declared: [expect.objectContaining({ name: 'points_user' })],
    });
    expect(row(report, 'points', 'points_user')).toBeUndefined();
    expect(row(report, 'points', 'code_1')).toMatchObject({
      class: 'definition-mismatch',
      differences: ['unique'],
    });
    expect(row(report, 'points', 'legacy_1')).toMatchObject({
      class: 'live-undeclared',
      declared: [],
    });
  });

  it('splits absent declarations into auto-built and inert', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({
          collection: 'points',
          name: 'auto_1',
          key: [['auto', 1]],
        }),
        declaration({
          collection: 'points',
          name: 'inert_1',
          key: [['inert', 1]],
          autoIndex_effective: false,
        }),
        declaration({
          collection: 'points',
          name: 'migration_1',
          key: [['migration', 1]],
          source: 'migration-const',
          autoIndex_effective: null,
        }),
        declaration({
          collection: 'never_written',
          name: 'b_1',
          key: [['b', 1]],
        }),
      ]),
      parseIndexBaseline(baselineOf([{ name: 'points', indexes: [live(ID)] }])),
    );
    expect(row(report, 'points', 'auto_1')).toMatchObject({
      class: 'declared-absent-auto',
      live: null,
    });
    expect(row(report, 'points', 'inert_1')?.class).toBe(
      'declared-absent-inert',
    );
    expect(row(report, 'points', 'migration_1')?.class).toBe(
      'declared-absent-inert',
    );
    expect(row(report, 'never_written', 'b_1')?.class).toBe(
      'declared-absent-auto',
    );
    expect(row(report, 'never_written', '_id_')).toBeUndefined();
    expect(report.collections.codeOnly).toEqual(['never_written']);
  });

  it('calls a live index migration-owned when only migration sources declare it', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({
          collection: 'users',
          name: 'referral_user_referred_by_v1',
          key: [['referred_by', 1]],
          partialFilterExpression: { referred_by: { $exists: true } },
          source: 'migration-const',
          unstated: ['unique', 'sparse', 'expireAfterSeconds', 'collation'],
          autoIndex_effective: null,
        }),
        declaration({
          collection: 'memberships',
          name: 'uniq_membership_user_id',
          key: [['user_id', 1]],
          unique: true,
          aliases: ['user_id_1'],
          source: 'migration-const',
          autoIndex_effective: null,
        }),
      ]),
      parseIndexBaseline(
        baselineOf([
          {
            name: 'users',
            indexes: [
              live({
                name: 'referral_user_referred_by_v1',
                key: [['referred_by', 1]],
                partialFilterExpression: { referred_by: { $exists: true } },
              }),
            ],
          },
          {
            name: 'memberships',
            indexes: [
              live({ name: 'user_id_1', key: [['user_id', 1]], unique: true }),
            ],
          },
        ]),
      ),
    );
    expect(row(report, 'users', 'referral_user_referred_by_v1')?.class).toBe(
      'migration-owned',
    );
    expect(row(report, 'memberships', 'user_id_1')).toMatchObject({
      class: 'migration-owned',
      notes: expect.arrayContaining(['accepted-legacy-name']),
    });
  });

  it('compares numeric partial-filter constants type-insensitively and says so', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({
          collection: 'points',
          name: 'positive_amount',
          key: [['amount', 1]],
          partialFilterExpression: { amount: { $gt: 0 } },
        }),
      ]),
      parseIndexBaseline(
        baselineOf([
          {
            name: 'points',
            indexes: [
              live({
                name: 'positive_amount',
                key: [['amount', 1]],
                partialFilterExpression: {
                  amount: { $gt: { $numberDouble: '0.0' } },
                },
              }),
            ],
          },
        ]),
      ),
    );
    expect(row(report, 'points', 'positive_amount')).toMatchObject({
      class: 'match',
      notes: expect.arrayContaining(['numeric-constants-type-insensitive']),
    });
    expect(report.comparison.numericConstantsComparedTypeInsensitively).toBe(1);
    expect(report.comparison.note).toMatch(/relaxed EJSON/);
  });

  it('compares a text index on its fields, as listIndexes reports it', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({
          collection: 'involve_shops',
          name: 'shopName_text',
          key: [['shopName', 'text']],
        }),
      ]),
      parseIndexBaseline(
        baselineOf([
          {
            name: 'involve_shops',
            indexes: [
              live({
                name: 'shopName_text',
                key: [
                  ['_fts', 'text'],
                  ['_ftsx', 1],
                ],
                otherOptions: {
                  default_language: 'english',
                  language_override: 'language',
                  textIndexVersion: 3,
                  weights: { shopName: 1 },
                },
              }),
            ],
          },
        ]),
      ),
    );
    expect(row(report, 'involve_shops', 'shopName_text')?.class).toBe('match');
  });

  it('compares a declared collation on the fields the code sets', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({
          collection: 'withdraws',
          name: 'uniq_withdraw_tx_hash_ci',
          key: [['tx_hash', 1]],
          unique: true,
          collation: { locale: 'en', strength: 2 },
        }),
      ]),
      parseIndexBaseline(
        baselineOf([
          {
            name: 'withdraws',
            indexes: [
              live({
                name: 'uniq_withdraw_tx_hash_ci',
                key: [['tx_hash', 1]],
                unique: true,
                collation: {
                  locale: 'en',
                  strength: 2,
                  alternate: 'non-ignorable',
                  backwards: false,
                  caseFirst: 'off',
                  caseLevel: false,
                  maxVariable: 'punct',
                  normalization: false,
                  numericOrdering: false,
                },
              }),
            ],
          },
        ]),
      ),
    );
    expect(row(report, 'withdraws', 'uniq_withdraw_tx_hash_ci')).toMatchObject({
      class: 'match',
      notes: expect.arrayContaining(['collation-compared-on-declared-fields']),
    });
  });

  it('reports code sources that disagree with each other', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({ collection: 'points', name: 'a_1', key: [['a', 1]] }),
        declaration({
          collection: 'points',
          name: 'a_1',
          key: [['a', 1]],
          unique: true,
          source: 'create-index-call',
          ref: 'apps/api/scripts/x.ts:3',
          autoIndex_effective: null,
        }),
      ]),
      parseIndexBaseline(baselineOf([{ name: 'points', indexes: [live(ID)] }])),
    );
    expect(report.codeConflicts).toEqual([
      {
        collection: 'points',
        name: 'a_1',
        refs: [
          'apps/api/src/points.schema.ts#Schema',
          'apps/api/scripts/x.ts:3',
        ],
        differences: ['unique'],
      },
    ]);
  });

  it('lists skipped collections as not compared', () => {
    const report = diffIndexes(
      inventoryOf([
        declaration({
          collection: 'report_view',
          name: 'a_1',
          key: [['a', 1]],
        }),
      ]),
      parseIndexBaseline(baselineOf([{ name: 'report_view', indexes: null }])),
    );
    expect(report.rows).toEqual([]);
    expect(report.collections.notCompared).toEqual([
      {
        collection: 'report_view',
        reason: 'views have no indexes of their own',
        declaredIndexes: 1,
      },
    ]);
  });
});

describe('diffIndexes on the synthetic baseline and the real code (#3044 S5)', () => {
  let inventory: CodeIndexInventory;
  let report: IndexDiffReport;

  beforeAll(() => {
    inventory = collectCodeIndexes(REPO_ROOT);
    report = diffIndexes(inventory, parseIndexBaseline(readFixture()));
  });

  it.each(['mobile_1', 'phone_1', 'wallet_address_1', 'email_1'])(
    'users %s is live-undeclared',
    (name) => {
      expect(row(report, 'users', name)).toMatchObject({
        class: 'live-undeclared',
        declared: [],
      });
    },
  );

  it('a renamed live index that lost UNIQUE is a definition-mismatch naming both, not a plain rename', () => {
    const fixture = readFixture() as {
      collections: {
        name: string;
        indexes: { name: string; unique: boolean }[] | null;
      }[];
    };
    const users = fixture.collections.find((entry) => entry.name === 'users')!;
    const telegram = users.indexes!.find(
      (index) => index.name === 'uniq_user_id_telegram',
    )!;
    telegram.name = 'tg_custom';
    telegram.unique = false;
    const edited = diffIndexes(inventory, parseIndexBaseline(fixture));
    expect(row(edited, 'users', 'tg_custom')).toMatchObject({
      class: 'definition-mismatch',
      differences: expect.arrayContaining(['name', 'unique']),
    });
  });

  it('a declaration satisfied by an identical live index under another name is never reported absent', () => {
    const dashboard = row(
      report,
      'conversions',
      'dashboard_conversion_scope_v1',
    );
    expect(dashboard).toMatchObject({
      class: 'name-mismatch',
      notes: expect.arrayContaining(['satisfied-by:datetime_conversion_1']),
    });
  });

  it('notes an absent index a boot-time createIndex call may still build', () => {
    expect(row(report, 'rate_limit_hits', 'expiresAt_1')).toMatchObject({
      class: 'declared-absent-inert',
      notes: expect.arrayContaining(['may-build-at-boot']),
    });
  });

  it('conversions conversion_id_1 is a definition-mismatch: live UNIQUE, code non-unique', () => {
    const conversionId = row(report, 'conversions', 'conversion_id_1');
    expect(conversionId).toMatchObject({
      class: 'definition-mismatch',
      differences: ['unique'],
      live: expect.objectContaining({ unique: true }),
    });
    expect(conversionId!.declared).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'schema',
          ref: 'apps/api/src/withdraw/schemas/conversion.schema.ts#ConversionSchema',
          unique: false,
          agrees: false,
        }),
      ]),
    );
  });

  it('the autoIndex:false (user_id, conversion_status) declaration absent live is declared-absent-inert', () => {
    expect(
      row(report, 'conversions', 'user_id_1_conversion_status_1'),
    ).toMatchObject({
      class: 'declared-absent-inert',
      live: null,
      declared: expect.arrayContaining([
        expect.objectContaining({
          source: 'schema',
          autoIndex_effective: false,
        }),
      ]),
    });
  });

  it('referral_user_referred_by_v1 is migration-owned', () => {
    const referredBy = row(report, 'users', 'referral_user_referred_by_v1');
    expect(referredBy?.class).toBe('migration-owned');
    expect(
      referredBy!.declared.map((entry) => entry.source).sort(),
    ).not.toContain('schema');
    expect(referredBy!.declared).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ref: 'apps/api/src/user/referred-by-index.migration.ts#REFERRED_BY_INDEX',
          agrees: true,
        }),
      ]),
    );
  });

  it('uniq_user_id_telegram is a match', () => {
    expect(row(report, 'users', 'uniq_user_id_telegram')).toMatchObject({
      class: 'match',
      differences: [],
    });
  });

  it('counts every row in exactly one class and lists the code-side gaps', () => {
    const total = INDEX_DIFF_CLASSES.reduce(
      (sum, name) => sum + report.classCounts[name],
      0,
    );
    expect(total).toBe(report.rows.length);
    expect(report.collections.liveOnly).toEqual(['synthetic_live_only']);
    expect(report.collections.notCompared).toEqual([
      expect.objectContaining({ collection: 'synthetic_report_view' }),
    ]);
    expect(report.codeSources.unresolvedSites).toEqual(
      inventory.unresolvedSites,
    );
  });

  it('writes a markdown summary with every class count', () => {
    const markdown = formatIndexDiffMarkdown(report);
    for (const name of INDEX_DIFF_CLASSES) {
      expect(markdown).toMatch(
        new RegExp(`\\| ${name} \\| ${report.classCounts[name]} \\|`),
      );
    }
    expect(markdown).toContain('`users.email_1`');
    expect(markdown).toContain('`conversions.conversion_id_1`');
    expect(markdown).toMatch(/Unresolved createIndex sites/);
  });
});

describe('diff-index-baseline CLI (#3044 S5)', () => {
  let dir: string;
  let inventory: CodeIndexInventory;
  let stdout: string[];
  let stderr: string[];

  const run = (argv: string[]): number =>
    runDiffIndexBaseline(argv, {
      repoRoot: REPO_ROOT,
      inventory: () => inventory,
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    });

  beforeAll(() => {
    inventory = collectCodeIndexes(REPO_ROOT);
  });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'index-diff-'));
    stdout = [];
    stderr = [];
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses baselineVersion 1', () => {
    const baseline = join(dir, 'baseline-v1.json');
    writeFileSync(
      baseline,
      JSON.stringify({ ...readFixture(), baselineVersion: 1 }),
    );
    const out = join(dir, 'report.json');
    expect(run(['--baseline', baseline, '--out', out])).toBe(2);
    expect(stderr.join('')).toMatch(/BASELINE_VERSION_UNSUPPORTED/);
    expect(existsSync(out)).toBe(false);
  });

  it('refuses an --out inside the repository', () => {
    const out = join(REPO_ROOT, 'apps/api/index-diff-report.json');
    expect(run(['--baseline', FIXTURE, '--out', out])).toBe(2);
    expect(stderr.join('')).toMatch(/OUT_INSIDE_REPOSITORY/);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(join(REPO_ROOT, 'apps/api/index-diff-report.md'))).toBe(
      false,
    );
  });

  it('refuses an --out that reaches the repository through a symlink', () => {
    const link = join(dir, 'repo-link');
    symlinkSync(join(REPO_ROOT, 'apps/api'), link);
    const out = join(link, 'index-diff-report.json');
    expect(run(['--baseline', FIXTURE, '--out', out])).toBe(2);
    expect(stderr.join('')).toMatch(/OUT_INSIDE_REPOSITORY/);
    expect(existsSync(join(REPO_ROOT, 'apps/api/index-diff-report.json'))).toBe(
      false,
    );
  });

  it('refuses an --out in another worktree of the same git repository', () => {
    // main/.git is the common dir; linked/ is a worktree of it.
    const main = join(dir, 'main');
    const linked = join(dir, 'linked');
    const worktreeGitDir = join(main, '.git', 'worktrees', 'linked');
    mkdirSync(worktreeGitDir, { recursive: true });
    mkdirSync(linked);
    writeFileSync(join(linked, '.git'), `gitdir: ${worktreeGitDir}\n`);
    writeFileSync(join(worktreeGitDir, 'commondir'), '../..\n');
    writeFileSync(join(worktreeGitDir, 'gitdir'), `${join(linked, '.git')}\n`);
    const runIn = (repoRoot: string, out: string): number =>
      runDiffIndexBaseline(['--baseline', FIXTURE, '--out', out], {
        repoRoot,
        inventory: () => inventory,
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      });

    expect(runIn(linked, join(main, 'report.json'))).toBe(2);
    expect(runIn(main, join(linked, 'nested', 'report.json'))).toBe(2);
    expect(stderr.join('')).toMatch(/OUT_INSIDE_REPOSITORY/);
    expect(existsSync(join(main, 'report.json'))).toBe(false);
    expect(existsSync(join(linked, 'nested'))).toBe(false);
  });

  it('refuses a case-variant or firmlinked path to the repository (macOS APFS)', () => {
    // On a case-insensitive volume, and through the /System/Volumes/Data
    // firmlink, a different string names the same directory.
    const variant = REPO_ROOT.replace(/[a-z]/, (letter) =>
      letter.toUpperCase(),
    );
    const firmlinked = `/System/Volumes/Data${REPO_ROOT}`;
    const aliases = [variant, firmlinked].filter(
      (alias) => alias !== REPO_ROOT && existsSync(alias),
    );
    for (const alias of aliases) {
      const out = join(alias, 'apps/api/index-diff-report.json');
      expect(run(['--baseline', FIXTURE, '--out', out])).toBe(2);
      expect(stderr.join('')).toMatch(/OUT_INSIDE_REPOSITORY/);
    }
    expect(existsSync(join(REPO_ROOT, 'apps/api/index-diff-report.json'))).toBe(
      false,
    );
  });

  it('refuses an --out in a worktree whose git links are relative', () => {
    const main = join(dir, 'main');
    const linked = join(dir, 'linked');
    const worktreeGitDir = join(main, '.git', 'worktrees', 'linked');
    mkdirSync(worktreeGitDir, { recursive: true });
    mkdirSync(linked);
    writeFileSync(
      join(linked, '.git'),
      'gitdir: ../main/.git/worktrees/linked\n',
    );
    writeFileSync(join(worktreeGitDir, 'commondir'), '../..\n');
    writeFileSync(join(worktreeGitDir, 'gitdir'), '../../../../linked/.git\n');
    const code = runDiffIndexBaseline(
      ['--baseline', FIXTURE, '--out', join(linked, 'report.json')],
      {
        repoRoot: main,
        inventory: () => inventory,
        stdout: (text) => stdout.push(text),
        stderr: (text) => stderr.push(text),
      },
    );
    expect(code).toBe(2);
    expect(stderr.join('')).toMatch(/OUT_INSIDE_REPOSITORY/);
    expect(existsSync(join(linked, 'report.json'))).toBe(false);
  });

  it('never writes through a link planted at a predictable temp name, and leaves no temp file', () => {
    const out = join(dir, 'report.json');
    const victim = join(dir, 'victim.txt');
    writeFileSync(victim, 'untouched');
    symlinkSync(victim, `${out}.tmp-${process.pid}`);
    expect(run(['--baseline', FIXTURE, '--out', out])).toBe(0);
    expect(readFileSync(victim, 'utf8')).toBe('untouched');
    expect(
      readdirSync(dir).filter(
        (name) =>
          name.includes('.tmp') && name !== `report.json.tmp-${process.pid}`,
      ),
    ).toEqual([]);
  });

  it('refuses unknown or missing arguments', () => {
    expect(run(['--baseline', FIXTURE])).toBe(2);
    expect(
      run(['--baseline', FIXTURE, '--out', join(dir, 'r.json'), '-x']),
    ).toBe(2);
    expect(stderr.join('')).toMatch(/usage/);
  });

  it('writes the JSON report and markdown summary without counts, host or meta', () => {
    const out = join(dir, 'evidence', 'index-diff.json');
    expect(run(['--baseline', FIXTURE, '--out', out])).toBe(0);
    const json = readFileSync(out, 'utf8');
    const markdown = readFileSync(
      join(dir, 'evidence', 'index-diff.md'),
      'utf8',
    );
    const report = JSON.parse(json) as IndexDiffReport;
    expect(report.baselineVersion).toBe(2);
    expect(report.classCounts['live-undeclared']).toBeGreaterThanOrEqual(4);
    for (const text of [json, markdown, stdout.join('')]) {
      expect(text).not.toContain('estimatedDocumentCount');
      expect(text).not.toContain(SYNTHETIC_HOST);
      expect(text).not.toContain('"meta"');
      expect(text).not.toContain('collationVersion');
      expect(text).not.toContain('multikeyProbe');
      expect(text).not.toContain('48912');
    }
    expect(stdout.join('')).toContain('| live-undeclared |');
    expect(stderr).toEqual([]);
  });
});
