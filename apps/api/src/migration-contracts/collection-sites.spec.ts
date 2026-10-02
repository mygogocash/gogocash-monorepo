import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  checkAllowlist,
  loadRawAllowlist,
  parseRawAllowlist,
  scanCollectionSites,
  type CollectionSite,
  type RawAllowlist,
} from '../../scripts/data-contracts/collection-sites';

const REPO_ROOT = join(__dirname, '../../../..');

/** Statically named raw collections in non-spec apps/api/src, per the #3044 census. */
const CENSUS_SRC_NAMES = [
  'admin_security_locks',
  'affiliate_mint_reservations',
  'affiliate_product_imports',
  'brand_catalog_migrations',
  'conversion_merchant_order_claims',
  'conversions',
  'deeplinks',
  'gogopass_benefit_redemptions',
  'gogopass_billing_events',
  'gogopass_purchase_attempts',
  'gogopass_trial_waiver_claims',
  'gogosense_activation_events',
  'legacyrewardmanifests',
  'legacyrewardresolutioncommands',
  'missingorders',
  'missionorders',
  'notification_campaigns',
  'offers',
  'points',
  'pushdevices',
  'quest_conversion_score_events',
  'quest_conversion_score_operations',
  'quest_conversion_score_operator_cursors',
  'quest_conversion_score_operator_preimages',
  'quest_conversion_score_operator_rollbacks',
  'quest_conversion_score_states',
  'quest_provisional_score_jobs',
  'quest_provisional_score_leases',
  'quest_source_config_fence',
  'quest_user_score_projections',
  'quests',
  'rate_limit_hits',
  'revenuecat_webhook_inbox',
  'rewardlists',
  'socialrewards',
  'tracking_taps',
  'user_identities',
  'useradmins',
  'usermycashbacks',
  'users',
  'withdraw_payout_identifier_rejections',
  'withdrawmethods',
  'withdraws',
];

/** Names that only apps/api/test uses; the scanner's scope must never reach them. */
const TEST_ONLY_NAMES = [
  'ops_alert_deliveries',
  'system.profile',
  'users_mcb_link_idx',
  'users_tg_id_idx',
];

function lines(...rows: string[]): string {
  return `${rows.join('\n')}\n`;
}

function scanTree(files: Record<string, string>): CollectionSite[] {
  const root = mkdtempSync(join(tmpdir(), 'collection-sites-'));
  try {
    for (const [path, text] of Object.entries(files)) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    return scanCollectionSites(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function site(
  file: string,
  line: number,
  kind: CollectionSite['kind'],
  name: string | null,
  argument: string,
): CollectionSite {
  return { file, line, kind, name, argument };
}

const NAMES_MODULE = lines(
  "export const RATE_LIMIT_HITS_COLLECTION = 'rate_limit_hits';",
  "export const TABLE = { collection: 'imported_table', name: 'by_user' } as const;",
  "export let LATER = 'later';",
  "const PRIVATE = 'private';",
);

describe('scanCollectionSites (#3044 raw scanner)', () => {
  it('resolves a string literal and an expression-free template, and a template with an expression is dynamic', () => {
    const file = 'apps/api/src/a/literal.ts';
    const sites = scanTree({
      [file]: lines(
        'export async function run(db) {',
        "  await db.collection('alpha').findOne({});",
        '  await db.collection(`beta`).findOne({});',
        '  await db.collection(`gamma_${db.suffix}`).findOne({});',
        '}',
      ),
    });
    expect(sites).toEqual([
      site(file, 2, 'literal', 'alpha', "'alpha'"),
      site(file, 3, 'literal', 'beta', '`beta`'),
      site(file, 4, 'dynamic', null, '`gamma_${db.suffix}`'),
    ]);
  });

  it('resolves same-file module and block-scoped consts, and a shadowing binding is dynamic', () => {
    const file = 'apps/api/src/b/consts.ts';
    const sites = scanTree({
      [file]: lines(
        "const DELTA = 'delta';",
        "const TYPED = 'typed' as const;",
        'const TEMPLATE = `template`;',
        "let MUTABLE = 'mutable';",
        'export function run(db, param) {',
        "  const LOCAL = 'local';",
        '  db.collection(DELTA);',
        '  db.collection(TYPED);',
        '  db.collection(TEMPLATE);',
        '  db.collection(LOCAL);',
        '  db.collection(MUTABLE);',
        '  db.collection(param);',
        '  MUTABLE = param;',
        '}',
        'export function shadow(db, DELTA) {',
        '  return db.collection(DELTA);',
        '}',
        'export function loop(db) {',
        '  for (const name of [DELTA]) db.collection(name);',
        '  {',
        "    const DELTA = 'inner';",
        '    db.collection(DELTA);',
        '  }',
        '}',
        'export function hoisted(db) {',
        '  if (db) {',
        '    var DELTA = db.name;',
        '  }',
        '  return db.collection(DELTA);',
        '}',
      ),
    });
    expect(sites).toEqual([
      site(file, 7, 'const', 'delta', 'DELTA'),
      site(file, 8, 'const', 'typed', 'TYPED'),
      site(file, 9, 'const', 'template', 'TEMPLATE'),
      site(file, 10, 'const', 'local', 'LOCAL'),
      site(file, 11, 'dynamic', null, 'MUTABLE'),
      site(file, 12, 'dynamic', null, 'param'),
      site(file, 16, 'dynamic', null, 'DELTA'),
      site(file, 19, 'dynamic', null, 'name'),
      site(file, 22, 'const', 'inner', 'DELTA'),
      site(file, 29, 'dynamic', null, 'DELTA'),
    ]);
  });

  it('follows one import hop and one re-export hop, and nothing further', () => {
    const file = 'apps/api/src/auth/store.ts';
    const sites = scanTree({
      'apps/api/src/common/names.ts': NAMES_MODULE,
      'apps/api/src/common/barrel.ts':
        "export { RATE_LIMIT_HITS_COLLECTION as RENAMED } from './names';\n",
      'apps/api/src/common/relay.ts': lines(
        "import { RATE_LIMIT_HITS_COLLECTION } from './names';",
        'export { RATE_LIMIT_HITS_COLLECTION as RELAYED };',
      ),
      'apps/api/src/common/deep.ts':
        "export { RENAMED as DEEP } from './barrel';\n",
      [file]: lines(
        "import { LATER, RATE_LIMIT_HITS_COLLECTION } from '../common/names';",
        "import { RENAMED } from 'src/common/barrel';",
        "import { DEEP } from '../common/deep';",
        "import { RELAYED } from '../common/relay';",
        "import { MISSING, PRIVATE } from '../common/names';",
        "import { fromPackage } from 'some-package';",
        'export function run(db) {',
        '  db.collection(RATE_LIMIT_HITS_COLLECTION);',
        '  db.collection(RENAMED);',
        '  db.collection(RELAYED);',
        '  db.collection(DEEP);',
        '  db.collection(LATER);',
        '  db.collection(MISSING);',
        '  db.collection(PRIVATE);',
        '  db.collection(fromPackage);',
        '}',
      ),
    });
    expect(sites).toEqual([
      site(
        file,
        8,
        'imported-const',
        'rate_limit_hits',
        'RATE_LIMIT_HITS_COLLECTION',
      ),
      site(file, 9, 'imported-const', 'rate_limit_hits', 'RENAMED'),
      site(file, 10, 'imported-const', 'rate_limit_hits', 'RELAYED'),
      site(file, 11, 'dynamic', null, 'DEEP'),
      site(file, 12, 'dynamic', null, 'LATER'),
      site(file, 13, 'dynamic', null, 'MISSING'),
      site(file, 14, 'dynamic', null, 'PRIVATE'),
      site(file, 15, 'dynamic', null, 'fromPackage'),
    ]);
  });

  it('resolves a string member of a const object literal in the same file or one import away', () => {
    const file = 'apps/api/src/c/members.ts';
    const sites = scanTree({
      'apps/api/src/common/names.ts': NAMES_MODULE,
      [file]: lines(
        "import { TABLE } from '../common/names';",
        "const LOCAL_TABLE = { collection: 'local_table', key: { userId: 1 } };",
        "const SPREAD_TABLE = { collection: 'before', ...TABLE };",
        "const NESTED = { inner: { collection: 'nested' } };",
        'export function run(db) {',
        '  db.collection(LOCAL_TABLE.collection);',
        '  db.collection(TABLE.collection);',
        "  db.collection(LOCAL_TABLE['collection']);",
        '  db.collection(SPREAD_TABLE.collection);',
        '  db.collection(LOCAL_TABLE.missing);',
        '  db.collection(NESTED.inner.collection);',
        '}',
      ),
    });
    expect(sites).toEqual([
      site(file, 6, 'const-member', 'local_table', 'LOCAL_TABLE.collection'),
      site(file, 7, 'const-member', 'imported_table', 'TABLE.collection'),
      site(file, 8, 'const-member', 'local_table', "LOCAL_TABLE['collection']"),
      site(file, 9, 'dynamic', null, 'SPREAD_TABLE.collection'),
      site(file, 10, 'dynamic', null, 'LOCAL_TABLE.missing'),
      site(file, 11, 'dynamic', null, 'NESTED.inner.collection'),
    ]);
  });

  it('finds optional and generic calls, and skips calls without exactly one argument', () => {
    const file = 'apps/api/src/d/calls.ts';
    const sites = scanTree({
      [file]: lines(
        'export async function run(db, connection) {',
        "  await db?.collection('zeta').findOne({});",
        "  await db.collection?.('eta');",
        "  await connection.collection<{ id: string }>('theta');",
        "  await db.collection('two_args', { readPreference: 'primary' });",
        '  await db.collection();',
        "  await collection('bare');",
        '}',
      ),
    });
    expect(sites).toEqual([
      site(file, 2, 'literal', 'zeta', "'zeta'"),
      site(file, 3, 'literal', 'eta', "'eta'"),
      site(file, 4, 'literal', 'theta', "'theta'"),
    ]);
  });

  it('reports the line of the .collection property for multi-line chained and generic calls', () => {
    const file = 'apps/api/src/e/chained.ts';
    const sites = scanTree({
      [file]: lines(
        'export async function run(connection) {',
        '  return connection',
        '    .db!',
        "    .collection('iota')",
        '    .findOne({});',
        '}',
        'export function generic(connection) {',
        '  return connection.collection<{',
        '    id: string;',
        '  }>(',
        "    'kappa',",
        '  );',
        '}',
      ),
    });
    expect(sites).toEqual([
      site(file, 4, 'literal', 'iota', "'iota'"),
      site(file, 8, 'literal', 'kappa', "'kappa'"),
    ]);
  });

  it('treats a function or method parameter as dynamic and keeps its source text', () => {
    const file = 'apps/api/src/f/params.ts';
    const sites = scanTree({
      [file]: lines(
        'export class Reader {',
        '  read(db, collectionName: string) {',
        '    return db.collection(collectionName);',
        '  }',
        '}',
        "const COLLECTION_NAME = 'module_level';",
        'export const readArrow = (db, COLLECTION_NAME) => db.collection(COLLECTION_NAME);',
      ),
    });
    expect(sites).toEqual([
      site(file, 3, 'dynamic', null, 'collectionName'),
      site(file, 7, 'dynamic', null, 'COLLECTION_NAME'),
    ]);
  });

  it('scans api scripts and root scripts in every listed extension, and skips specs, tests, apps/api/test, node_modules and hidden directories', () => {
    const call = (name: string) => `db.collection('${name}');\n`;
    const sites = scanTree({
      'apps/api/scripts/a.ts': call('scripts_ts'),
      'apps/api/scripts/b.mjs': call('scripts_mjs'),
      'apps/api/scripts/c.cjs': `#!/usr/bin/env node\n${call('scripts_cjs')}`,
      'apps/api/scripts/d.js': call('scripts_js'),
      'scripts/e.mjs': call('root_mjs'),
      'scripts/f.cjs': call('root_cjs'),
      'scripts/g.js': call('root_js'),
      'scripts/nested/h.ts': call('root_ts'),
      'apps/api/src/kept.ts': call('src_ts'),
      'apps/api/src/kept.spec.ts': call('spec_ts'),
      'apps/api/src/kept.test.ts': call('test_ts'),
      'apps/api/src/kept.mjs': call('src_mjs'),
      'apps/api/src/node_modules/pkg/index.ts': call('src_node_modules'),
      'apps/api/scripts/node_modules/pkg/index.js': call(
        'scripts_node_modules',
      ),
      'apps/api/scripts/c.test.mjs': call('scripts_test'),
      'apps/api/scripts/.probe/x.ts': call('hidden_dir'),
      'apps/api/test/x.e2e-spec.ts': call('e2e'),
      'apps/api/test/helper.ts': call('test_helper'),
      'scripts/d.test.mjs': call('root_test'),
      'scripts/node_modules/x.mjs': call('root_node_modules'),
      'scripts/run.sh': 'mongosh --eval "db.getCollection(\'shell\')"\n',
    });
    expect(sites).toEqual([
      site('apps/api/scripts/a.ts', 1, 'literal', 'scripts_ts', "'scripts_ts'"),
      site(
        'apps/api/scripts/b.mjs',
        1,
        'literal',
        'scripts_mjs',
        "'scripts_mjs'",
      ),
      site(
        'apps/api/scripts/c.cjs',
        2,
        'literal',
        'scripts_cjs',
        "'scripts_cjs'",
      ),
      site('apps/api/scripts/d.js', 1, 'literal', 'scripts_js', "'scripts_js'"),
      site('apps/api/src/kept.ts', 1, 'literal', 'src_ts', "'src_ts'"),
      site('scripts/e.mjs', 1, 'literal', 'root_mjs', "'root_mjs'"),
      site('scripts/f.cjs', 1, 'literal', 'root_cjs', "'root_cjs'"),
      site('scripts/g.js', 1, 'literal', 'root_js', "'root_js'"),
      site('scripts/nested/h.ts', 1, 'literal', 'root_ts', "'root_ts'"),
    ]);
  });

  it('fails closed when an in-scope file does not parse', () => {
    expect(() =>
      scanTree({ 'apps/api/src/broken.ts': 'db.collection((;\n' }),
    ).toThrow(/RAW_SCAN_PARSE_ERROR apps\/api\/src\/broken\.ts/);
  });
});

describe('checkAllowlist (#3044 raw allowlist)', () => {
  const sites = [
    site('apps/api/scripts/c.ts', 5, 'dynamic', null, 'name'),
    site('apps/api/src/a.ts', 3, 'literal', 'users', "'users'"),
    site('apps/api/src/b.ts', 10, 'dynamic', null, 'definition.collection'),
    site('apps/api/src/b.ts', 20, 'dynamic', null, 'definition.collection'),
    site('scripts/d.mjs', 7, 'const', 'offers', 'OFFERS'),
  ];
  const bounded = {
    file: 'apps/api/src/b.ts',
    argument: 'definition.collection',
    count: 2,
    names: ['points', 'users'],
    reason:
      'Both loops read REQUIRED_INDEXES, whose collection values are points and users.',
  };
  const unbounded = {
    file: 'apps/api/scripts/c.ts',
    argument: 'name',
    count: 1,
    names: 'unbounded' as const,
    reason: 'The names come from listCollections on the live database.',
  };

  it('attributes static names and allowlisted bounded names to their sites, and adds no names for an unbounded entry', () => {
    const { names, findings } = checkAllowlist(sites, {
      version: 1,
      entries: [unbounded, bounded],
    });
    expect(findings).toEqual([]);
    expect([...names.keys()]).toEqual(['offers', 'points', 'users']);
    expect(names.get('offers')).toEqual([sites[4]]);
    expect(names.get('points')).toEqual([sites[2], sites[3]]);
    expect(names.get('users')).toEqual([sites[1], sites[2], sites[3]]);
  });

  it('reports a dynamic site without an entry, an entry without sites, a count mismatch and a duplicate entry', () => {
    const allowlist: RawAllowlist = {
      version: 1,
      entries: [
        { ...bounded, count: 3 },
        { ...bounded, count: 3 },
        {
          file: 'apps/api/src/gone.ts',
          argument: 'name',
          count: 1,
          names: ['users'],
          reason: 'A loop that no longer exists.',
        },
      ],
    };
    const { findings } = checkAllowlist(sites, allowlist);
    expect(
      findings.map(({ code, file, argument }) => ({ code, file, argument })),
    ).toEqual([
      {
        code: 'ALLOWLIST_COUNT_MISMATCH',
        file: 'apps/api/src/b.ts',
        argument: 'definition.collection',
      },
      {
        code: 'ALLOWLIST_DUPLICATE_ENTRY',
        file: 'apps/api/src/b.ts',
        argument: 'definition.collection',
      },
      {
        code: 'ALLOWLIST_ENTRY_WITHOUT_SITES',
        file: 'apps/api/src/gone.ts',
        argument: 'name',
      },
      {
        code: 'DYNAMIC_SITE_NOT_ALLOWLISTED',
        file: 'apps/api/scripts/c.ts',
        argument: 'name',
      },
    ]);
    expect(findings[3]!.message).toContain('apps/api/scripts/c.ts:5');
  });

  it('rejects a malformed allowlist file', () => {
    const valid = { version: 1, entries: [bounded, unbounded] };
    expect(parseRawAllowlist(valid)).toEqual(valid);
    const broken: unknown[] = [
      { ...valid, version: 2 },
      { version: 1 },
      { version: 1, entries: [{ ...bounded, names: [] }] },
      { version: 1, entries: [{ ...bounded, names: ['users', 'points'] }] },
      { version: 1, entries: [{ ...bounded, names: ['users', 'users'] }] },
      { version: 1, entries: [{ ...bounded, names: 'some' }] },
      { version: 1, entries: [{ ...bounded, count: 0 }] },
      { version: 1, entries: [{ ...bounded, count: 1.5 }] },
      { version: 1, entries: [{ ...bounded, reason: '' }] },
      { version: 1, entries: [{ ...bounded, file: '' }] },
      { version: 1, entries: [{ ...bounded, extra: true }] },
      { ...valid, extra: true },
    ];
    for (const value of broken) {
      expect(() => parseRawAllowlist(value)).toThrow(/RAW_ALLOWLIST_INVALID/);
    }
  });
});

describe('raw collection sites in the repository (#3044)', () => {
  let sites: CollectionSite[];

  beforeAll(() => {
    sites = scanCollectionSites(REPO_ROOT);
  });

  it('resolves every statically named apps/api/src collection that the census found', () => {
    const resolved = new Set(
      sites
        .filter((entry) => entry.file.startsWith('apps/api/src/'))
        .map((entry) => entry.name)
        .filter((name) => name !== null),
    );
    expect(CENSUS_SRC_NAMES.filter((name) => !resolved.has(name))).toEqual([]);
  });

  it('covers every dynamic site with the committed allowlist', () => {
    const { findings } = checkAllowlist(sites, loadRawAllowlist(REPO_ROOT));
    expect(findings).toEqual([]);
  });

  it('skips the capture probes, which only ever touch a throwaway replica set', () => {
    // scripts/migration/capture-probes writes synthetic collections on a
    // loopback replica set its harness proves is throwaway (#3045); those
    // names must never become contracts.
    const probes = join(REPO_ROOT, 'scripts/migration/capture-probes');
    const callsCollection = readdirSync(probes)
      .filter((name) => name.endsWith('.mjs'))
      .some((name) =>
        readFileSync(join(probes, name), 'utf8').includes('.collection('),
      );
    expect(callsCollection).toBe(true);
    expect(
      sites.filter((site) =>
        site.file.startsWith('scripts/migration/capture-probes/'),
      ),
    ).toEqual([]);
  });

  it('never reaches names or files that only test code uses', () => {
    const { names } = checkAllowlist(sites, loadRawAllowlist(REPO_ROOT));
    expect(TEST_ONLY_NAMES.filter((name) => names.has(name))).toEqual([]);
    expect(
      sites.filter(
        (entry) =>
          entry.file.startsWith('apps/api/test/') ||
          entry.file.includes('/node_modules/') ||
          entry.file.endsWith('.spec.ts'),
      ),
    ).toEqual([]);
  });
});
