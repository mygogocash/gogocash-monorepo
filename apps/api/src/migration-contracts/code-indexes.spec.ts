import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  collectCodeIndexes,
  migrationIndexesOf,
  scanCreateIndexSites,
  type CodeIndexDeclaration,
  type CodeIndexInventory,
  type CreateIndexScan,
} from '../../scripts/data-contracts/code-indexes';
import {
  MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS,
  MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER,
} from '../offer/manual-offer-provider-identity';
import {
  SUPPORT_MESSAGE_INDEXES,
  SUPPORT_THREAD_INDEXES,
} from '../support-inbox/support-inbox-indexes';

const REPO_ROOT = join(__dirname, '../../../..');
const USER_SCHEMA_REF = 'apps/api/src/user/schemas/user.schema.ts#UserSchema';

function find(
  declarations: readonly CodeIndexDeclaration[],
  where: Partial<CodeIndexDeclaration>,
): CodeIndexDeclaration[] {
  return declarations.filter((declaration) =>
    Object.entries(where).every(
      ([field, value]) =>
        JSON.stringify(declaration[field as keyof CodeIndexDeclaration]) ===
        JSON.stringify(value),
    ),
  );
}

describe('createIndex call sites (#3044 S5)', () => {
  let root: string;
  let scan: CreateIndexScan;

  const write = (file: string, source: string): void => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  };

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'code-indexes-'));
    write(
      'apps/api/src/literal.ts',
      [
        'export async function run(db) {',
        "  await db.collection('points').createIndex(",
        '    { user_id: 1, type: -1 },',
        "    { name: 'point_user_type', unique: true },",
        '  );',
        '}',
      ].join('\n'),
    );
    write(
      'apps/api/src/consts.ts',
      [
        "const NAME = 'rate_limit_hits';",
        'const KEY = { expiresAt: 1, window: -1 };',
        'export async function run(db) {',
        '  const collection = db.collection(NAME);',
        '  await collection.createIndex(KEY, { expireAfterSeconds: 0 });',
        '}',
      ].join('\n'),
    );
    write(
      'apps/api/src/idx.ts',
      [
        'export const IDX = {',
        "  collection: 'users',",
        "  name: 'uniq_user_id_telegram',",
        '  key: { id_telegram: 1 },',
        "  partialFilterExpression: { id_telegram: { $type: 'string', $gt: '' } },",
        '} as const;',
      ].join('\n'),
    );
    write(
      'apps/api/src/imported.ts',
      [
        "import { IDX } from './idx';",
        'export async function run(database) {',
        '  const collection = database.collection(IDX.collection);',
        '  await collection.createIndex(IDX.key, {',
        '    name: IDX.name,',
        '    unique: true,',
        '    partialFilterExpression: IDX.partialFilterExpression,',
        '  });',
        '}',
      ].join('\n'),
    );
    write(
      'apps/api/src/dynamic.ts',
      [
        'type Indexable = {',
        '  createIndex(key: Record<string, number>, options: { name: string }): Promise<string>;',
        '};',
        "const DEFS = [{ key: { a: 1 }, name: 'a' }];",
        'export async function byParameter(collection: Indexable) {',
        "  await collection.createIndex({ a: 1 }, { name: 'a_param' });",
        '}',
        'export async function byLoop(db) {',
        '  for (const definition of DEFS) {',
        "    await db.collection('things').createIndex(definition.key, { name: definition.name });",
        '  }',
        '}',
        'export class Store {',
        '  private readonly model: { collection: Indexable };',
        '  async ensure() {',
        "    await this.model.collection.createIndex({ b: 1 }, { name: 'b_model' });",
        '  }',
        '}',
      ].join('\n'),
    );
    write(
      'apps/api/src/literal.spec.ts',
      "db.collection('spec_only').createIndex({ x: 1 });",
    );
    write(
      'apps/api/scripts/operator.cjs',
      [
        "'use strict';",
        'async function main(db) {',
        "  await db.collection('legacy').createIndex({ code: 1 }, { sparse: true });",
        '}',
        'module.exports = { main };',
      ].join('\n'),
    );
    scan = scanCreateIndexSites(root);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('resolves a literal receiver, key and options', () => {
    expect(
      find(scan.declarations, { ref: 'apps/api/src/literal.ts:2' }),
    ).toEqual([
      {
        collection: 'points',
        name: 'point_user_type',
        defaultName: false,
        key: [
          ['user_id', 1],
          ['type', -1],
        ],
        unique: true,
        sparse: false,
        partialFilterExpression: null,
        expireAfterSeconds: null,
        collation: null,
        unstated: [],
        aliases: [],
        source: 'create-index-call',
        ref: 'apps/api/src/literal.ts:2',
        autoIndex_effective: null,
      },
    ]);
  });

  it('follows a const receiver and a const key, and synthesizes the Mongo default name', () => {
    expect(
      find(scan.declarations, { ref: 'apps/api/src/consts.ts:5' }),
    ).toMatchObject([
      {
        collection: 'rate_limit_hits',
        name: 'expiresAt_1_window_-1',
        defaultName: true,
        key: [
          ['expiresAt', 1],
          ['window', -1],
        ],
        expireAfterSeconds: 0,
      },
    ]);
  });

  it('follows imported const members into the receiver, key and options', () => {
    expect(
      find(scan.declarations, { ref: 'apps/api/src/imported.ts:4' }),
    ).toMatchObject([
      {
        collection: 'users',
        name: 'uniq_user_id_telegram',
        key: [['id_telegram', 1]],
        unique: true,
        partialFilterExpression: { id_telegram: { $type: 'string', $gt: '' } },
      },
    ]);
  });

  it('scans apps/api/scripts, including CommonJS files', () => {
    expect(
      find(scan.declarations, { ref: 'apps/api/scripts/operator.cjs:3' }),
    ).toMatchObject([
      { collection: 'legacy', name: 'code_1', sparse: true, unique: false },
    ]);
  });

  it('reports a parameter receiver, a loop variable and a model collection instead of guessing', () => {
    const unresolved = scan.unresolved.filter(
      (site) => site.file === 'apps/api/src/dynamic.ts',
    );
    expect(unresolved.map((site) => site.line)).toEqual([6, 10, 16]);
    expect(unresolved[0]).toMatchObject({
      receiver: 'collection',
      collection: null,
    });
    expect(unresolved[0]!.reason).toMatch(/receiver/);
    expect(unresolved[1]).toMatchObject({ collection: 'things' });
    expect(unresolved[1]!.reason).toMatch(/definition/);
    expect(unresolved[2]).toMatchObject({
      receiver: 'this.model.collection',
      collection: null,
    });
    expect(
      scan.declarations.filter((declaration) =>
        declaration.ref.startsWith('apps/api/src/dynamic.ts'),
      ),
    ).toEqual([]);
  });

  it('skips spec files and type-level createIndex signatures', () => {
    const files = [
      ...scan.declarations.map((declaration) => declaration.ref.split(':')[0]),
      ...scan.unresolved.map((site) => site.file),
    ];
    expect(files).not.toContain('apps/api/src/literal.spec.ts');
    expect(scan.calls).toBe(scan.declarations.length + scan.unresolved.length);
    expect(scan.calls).toBe(7);
    expect(scan.files).toBe(5);
  });
});

describe('migration-owned index tables (#3044 S5)', () => {
  const FILE = 'apps/api/src/example-index.migration.ts';

  it('reads a table entry fully: an absent unique means non-unique', () => {
    const { declarations } = migrationIndexesOf(FILE, {
      DEFINITIONS: [
        {
          collection: 'points',
          name: 'point_action_v1',
          key: { action: 1, createdAt: -1 },
        },
        {
          collection: 'memberships',
          name: 'uniq_membership_user_id',
          key: { user_id: 1 },
          unique: true,
          acceptedLegacyNames: ['user_id_1'],
        },
      ],
      MIGRATION_ID: 'not-an-index',
    });
    expect(declarations).toEqual([
      expect.objectContaining({
        collection: 'points',
        name: 'point_action_v1',
        unique: false,
        unstated: [],
        source: 'migration-const',
        ref: `${FILE}#DEFINITIONS[0]`,
        autoIndex_effective: null,
      }),
      expect.objectContaining({
        collection: 'memberships',
        name: 'uniq_membership_user_id',
        unique: true,
        aliases: ['user_id_1'],
        ref: `${FILE}#DEFINITIONS[1]`,
      }),
    ]);
  });

  it('leaves the options a single constant does not carry to its createIndex call', () => {
    const { declarations } = migrationIndexesOf(FILE, {
      TELEGRAM_ID_INDEX: {
        collection: 'users',
        name: 'uniq_user_id_telegram',
        key: { id_telegram: 1 },
        partialFilterExpression: { id_telegram: { $type: 'string', $gt: '' } },
      },
    });
    expect(declarations).toEqual([
      expect.objectContaining({
        unique: false,
        unstated: ['unique', 'sparse', 'expireAfterSeconds', 'collation'],
        ref: `${FILE}#TELEGRAM_ID_INDEX`,
      }),
    ]);
  });

  it('reports an index-shaped export with no collection', () => {
    const { declarations, unresolved } = migrationIndexesOf(FILE, {
      SPECS: [{ keys: { channel: 1 }, options: { unique: true } }],
    });
    expect(declarations).toEqual([]);
    expect(unresolved).toEqual([
      expect.objectContaining({ file: FILE, exportName: 'SPECS[0]' }),
    ]);
  });
});

describe('collectCodeIndexes on the real tree (#3044 S5)', () => {
  let inventory: CodeIndexInventory;

  beforeAll(() => {
    inventory = collectCodeIndexes(REPO_ROOT);
  });

  it.each([
    'id_telegram',
    'id_line',
    'id_google',
    'id_facebook',
    'id_password',
  ])(
    'finds the loop-built UserSchema index uniq_user_%s as an auto-indexed schema declaration',
    (field) => {
      expect(
        find(inventory.declarations, {
          collection: 'users',
          name: `uniq_user_${field}`,
          source: 'schema',
        }),
      ).toEqual([
        expect.objectContaining({
          key: [[field, 1]],
          unique: true,
          partialFilterExpression: { [field]: { $type: 'string', $gt: '' } },
          ref: USER_SCHEMA_REF,
          autoIndex_effective: true,
        }),
      ]);
    },
  );

  it('marks the autoIndex:false ConversionSchema declarations inert', () => {
    expect(
      find(inventory.declarations, {
        collection: 'conversions',
        name: 'conversion_id_1',
        source: 'schema',
      }),
    ).toEqual([
      expect.objectContaining({ unique: false, autoIndex_effective: false }),
    ]);
  });

  it('finds referral_user_referred_by_v1 only as a migration declaration', () => {
    const referredBy = find(inventory.declarations, {
      collection: 'users',
      name: 'referral_user_referred_by_v1',
    });
    expect(
      referredBy.filter((declaration) => declaration.source === 'schema'),
    ).toEqual([]);
    expect(
      find(referredBy, {
        ref: 'apps/api/src/user/referred-by-index.migration.ts#REFERRED_BY_INDEX',
      }),
    ).toEqual([
      expect.objectContaining({
        source: 'migration-const',
        key: [['referred_by', 1]],
        partialFilterExpression: { referred_by: { $exists: true } },
      }),
    ]);
    const call = referredBy.filter(
      (declaration) =>
        declaration.source === 'create-index-call' &&
        declaration.ref.startsWith(
          'apps/api/src/user/referred-by-index.migration.ts:',
        ),
    );
    expect(call).toEqual([
      expect.objectContaining({ unique: false, unstated: [] }),
    ]);
  });

  it('reads every migration table, including indexes no schema declares', () => {
    expect(
      find(inventory.declarations, { source: 'migration-const' }).map(
        (declaration) => declaration.ref.split('#')[0],
      ),
    ).toEqual(
      expect.arrayContaining([
        'apps/api/src/common/hot-query-index.migration.ts',
        'apps/api/src/admin/dashboard/dashboard-index.migration.ts',
        'apps/api/src/customer-billing/gogopass-index.contract.ts',
        'apps/api/src/quest-provisional-score/quest-provisional-score.indexes.ts',
        'apps/api/src/quest-task-engine/quest-task-index.contract.ts',
        'apps/api/src/sponsor/sponsor-index.contract.ts',
        'apps/api/src/partner/partner-index.migration.ts',
      ]),
    );
    expect(
      find(inventory.declarations, {
        collection: 'quest_conversion_score_operations',
        name: 'uniq_quest_conversion_score_operation',
        source: 'migration-const',
      }),
    ).toHaveLength(1);
    expect(
      find(inventory.declarations, {
        collection: 'memberships',
        name: 'uniq_membership_user_id',
      })[0]?.aliases,
    ).toEqual(['user_id_1']);
  });

  it('resolves the runtime TTL createIndex on rate_limit_hits', () => {
    expect(
      find(inventory.declarations, {
        collection: 'rate_limit_hits',
        source: 'create-index-call',
      }),
    ).toEqual([
      expect.objectContaining({
        name: 'expiresAt_1',
        expireAfterSeconds: 0,
        ref: expect.stringMatching(
          /^apps\/api\/src\/auth\/mongo-rate-limit\.store\.ts:\d+$/,
        ),
      }),
    ]);
  });

  it('lists the rate_limit_hits TTL under migration-const as well', () => {
    expect(
      find(inventory.declarations, {
        collection: 'rate_limit_hits',
        source: 'migration-const',
      }),
    ).toEqual([
      expect.objectContaining({
        name: 'expiresAt_1',
        defaultName: true,
        key: [['expiresAt', 1]],
        expireAfterSeconds: 0,
        unstated: ['unique', 'sparse', 'partialFilterExpression', 'collation'],
        ref: 'apps/api/src/auth/rate-limit-hits.indexes.ts#RATE_LIMIT_HITS_TTL_INDEX',
      }),
    ]);
  });

  it('lists every brand affiliate index under migration-const', () => {
    const file = 'apps/api/src/brand/brand-affiliate-index.migration.ts';
    expect(
      find(inventory.declarations, { source: 'migration-const' })
        .filter((declaration) => declaration.ref.startsWith(`${file}#`))
        .map(({ collection, name, key, unique, unstated, ref }) => ({
          collection,
          name,
          key,
          unique,
          unstated,
          ref,
        })),
    ).toEqual([
      {
        collection: 'affiliate_product_imports',
        name: 'affiliate_product_import_brand_status_updated',
        key: [
          ['brand_id', 1],
          ['status', 1],
          ['updatedAt', -1],
        ],
        unique: false,
        unstated: [],
        ref: `${file}#REQUIRED_INDEXES[4]`,
      },
      {
        collection: 'affiliate_product_imports',
        name: 'affiliate_product_import_external_identity_unique',
        key: [
          ['brand_id', 1],
          ['integration_id', 1],
          ['external_product_id', 1],
        ],
        unique: true,
        unstated: [],
        ref: `${file}#REQUIRED_INDEXES[3]`,
      },
      {
        collection: 'brand_routes',
        name: 'brand_route_country_integration_unique',
        key: [
          ['brand_id', 1],
          ['country', 1],
          ['integration_id', 1],
        ],
        unique: true,
        unstated: [],
        ref: `${file}#REQUIRED_INDEXES[1]`,
      },
      {
        collection: 'brand_routes',
        name: 'brand_route_resolver_priority',
        key: [
          ['brand_id', 1],
          ['country', 1],
          ['enabled', 1],
          ['priority', 1],
          ['createdAt', 1],
        ],
        unique: false,
        unstated: [],
        ref: `${file}#REQUIRED_INDEXES[2]`,
      },
      {
        collection: 'offers',
        name: 'brand_country_lookup',
        key: [
          ['brand_id', 1],
          ['countries', 1],
        ],
        unique: false,
        unstated: [],
        ref: `${file}#REQUIRED_INDEXES[0]`,
      },
    ]);
    // AffiliateProductImportSchema declares the key of REQUIRED_INDEXES[4]
    // under Mongo's default name, brand_id_1_status_1_updatedAt_-1, so the
    // diff still reports that schema declaration as name-mismatch. Naming the
    // schema index is a #3044 follow-up; nothing here pins the split.
  });

  it('lists the payout shadow indexes under migration-const and resolves the calls that build them', () => {
    const constants =
      'apps/api/src/withdraw/payout-shadow-histogram.indexes.ts';
    const store =
      'apps/api/src/withdraw/mongo-payout-shadow-histogram.store.ts';
    expect(
      find(inventory.declarations, {
        collection: 'withdraw_payout_identifier_rejections',
      }).map(({ name, key, source, expireAfterSeconds, unstated, ref }) => ({
        name,
        key,
        source,
        expireAfterSeconds,
        unstated,
        ref: ref.replace(/:\d+$/, ':<line>'),
      })),
    ).toEqual([
      {
        name: 'day_1_field_1_reason_1',
        key: [
          ['day', 1],
          ['field', 1],
          ['reason', 1],
        ],
        source: 'create-index-call',
        expireAfterSeconds: null,
        unstated: [],
        ref: `${store}:<line>`,
      },
      {
        name: 'day_1_field_1_reason_1',
        key: [
          ['day', 1],
          ['field', 1],
          ['reason', 1],
        ],
        source: 'migration-const',
        expireAfterSeconds: null,
        unstated: [
          'unique',
          'sparse',
          'partialFilterExpression',
          'expireAfterSeconds',
          'collation',
        ],
        ref: `${constants}#PAYOUT_SHADOW_DAY_FIELD_REASON_INDEX`,
      },
      {
        name: 'day_1_field_1_reason_1',
        key: [
          ['day', 1],
          ['field', 1],
          ['reason', 1],
        ],
        source: 'schema',
        expireAfterSeconds: null,
        unstated: [],
        ref: 'packages/db/contracts/code/withdraw_payout_identifier_rejections.json',
      },
      {
        name: 'expiresAt_1',
        key: [['expiresAt', 1]],
        source: 'create-index-call',
        expireAfterSeconds: 0,
        unstated: [],
        ref: `${store}:<line>`,
      },
      {
        name: 'expiresAt_1',
        key: [['expiresAt', 1]],
        source: 'migration-const',
        expireAfterSeconds: 0,
        unstated: ['unique', 'sparse', 'partialFilterExpression', 'collation'],
        ref: `${constants}#PAYOUT_SHADOW_TTL_INDEX`,
      },
      {
        name: 'expiresAt_1',
        key: [['expiresAt', 1]],
        source: 'schema',
        expireAfterSeconds: 0,
        unstated: [],
        ref: 'packages/db/contracts/code/withdraw_payout_identifier_rejections.json',
      },
    ]);
    expect(
      inventory.unresolvedSites.filter((site) => site.file === store),
    ).toEqual([]);
  });

  // The index each unresolved runtime createIndex site builds, with the
  // options that call passes. Every static declaration under the same name
  // must carry the same definition, or the diff would report the live index
  // as definition-mismatch.
  const runtimeIndexes: readonly {
    collection: string;
    name: string;
    key: Record<string, number>;
    unique?: true;
    sparse?: true;
    partialFilterExpression?: Record<string, unknown>;
    expireAfterSeconds?: number;
  }[] = [
    // involve.service.ts, ensureManualProviderIdentityIndex
    {
      collection: 'offers',
      name: 'manual_offer_provider_identity_unique_v1',
      key: MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS,
      unique: true,
      partialFilterExpression: MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER,
    },
    // involve.service.ts, ensureMintReservationRetentionIndex
    {
      collection: 'affiliate_mint_reservations',
      name: 'affiliate_mint_reservation_safe_expiry_v3',
      key: { expires_at: 1 },
      expireAfterSeconds: 0,
      partialFilterExpression: {
        status: {
          $in: [
            'reserved',
            'committed',
            'pre_mint_failed',
            'provider_rejected',
          ],
        },
      },
    },
    // involve.service.ts, ensureStuckReservationSweepIndex
    {
      collection: 'affiliate_mint_reservations',
      name: 'affiliate_mint_reservation_stuck_sweep_v1',
      key: { status: 1, lease_expires_at: 1, ops_alerted_at: 1 },
    },
    // involve.service.ts, ensureDestinationIdentityIndex
    {
      collection: 'deeplinks',
      name: 'affiliate_destination_identity_unique_v1',
      key: {
        source: 1,
        user_id: 1,
        offer_id: 1,
        merchant_id: 1,
        destination_hash: 1,
      },
      unique: true,
      partialFilterExpression: {
        destination_hash: { $type: 'string' },
        source: { $type: 'string' },
      },
    },
    // landing-rail-market-index.reporter.ts
    {
      collection: 'landingrailconfigs',
      name: 'uniq_railid_market',
      key: { railId: 1, market: 1 },
      unique: true,
    },
    // specific-page-banner-market-index.reporter.ts
    {
      collection: 'specific_page_banners',
      name: 'uniq_specific_page_banner_target_market',
      key: { target: 1, market: 1 },
      unique: true,
      sparse: true,
    },
    // admin-notification-read-index.ts
    {
      collection: 'admin_notification_reads',
      name: 'uniq_admin_notification_read_item_admin',
      key: { item_key: 1, read_by_admin_id: 1 },
      unique: true,
    },
    // conversion-provider-index.migration.ts (both calls)
    {
      collection: 'conversions',
      name: 'uniq_conversion_provider_identity',
      key: { source: 1, provider_account: 1, provider_conversion_id: 1 },
      unique: true,
      partialFilterExpression: {
        provider_account: { $type: 'string' },
        provider_conversion_id: { $type: 'string' },
      },
    },
    {
      collection: 'conversions',
      name: 'conversion_id_1',
      key: { conversion_id: 1 },
    },
  ];

  it.each(
    runtimeIndexes.map(
      (index) => [index.collection, index.name, index] as const,
    ),
  )(
    '%s.%s, built at an unresolved runtime site, has a static declaration with the same definition',
    (collection, name, runtime) => {
      const declared = find(inventory.declarations, { collection, name });
      expect(declared.length).toBeGreaterThan(0);
      for (const declaration of declared) {
        expect({
          key: declaration.key,
          unique: declaration.unique,
          sparse: declaration.sparse,
          partialFilterExpression: declaration.partialFilterExpression,
          expireAfterSeconds: declaration.expireAfterSeconds,
        }).toEqual({
          key: Object.entries(runtime.key),
          unique: runtime.unique ?? false,
          sparse: runtime.sparse ?? false,
          partialFilterExpression: runtime.partialFilterExpression ?? null,
          expireAfterSeconds: runtime.expireAfterSeconds ?? null,
        });
      }
    },
  );

  it('finds every index the support inbox bootstrap builds declared by its schema', () => {
    const tables = [
      ['support_threads', SUPPORT_THREAD_INDEXES],
      ['support_messages', SUPPORT_MESSAGE_INDEXES],
    ] as const;
    for (const [collection, specs] of tables) {
      for (const spec of specs) {
        const name = Object.entries(spec.keys)
          .map(([field, direction]) => `${field}_${direction}`)
          .join('_');
        expect(
          find(inventory.declarations, { collection, name, source: 'schema' }),
        ).toEqual([
          expect.objectContaining({ unique: spec.options?.unique === true }),
        ]);
      }
    }
  });

  it('reports the sites it cannot resolve with a reason, never a guess', () => {
    expect(inventory.unresolvedSites.length).toBeGreaterThan(0);
    for (const site of inventory.unresolvedSites) {
      expect(site.file).toMatch(/^apps\/api\/(src|scripts)\//);
      expect(site.file).not.toMatch(/\.spec\.ts$/);
      expect(site.reason).not.toBe('');
    }
    expect(inventory.unresolvedSites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          file: 'apps/api/src/involve/involve.service.ts',
          receiver: 'this.offerModel.collection',
        }),
      ]),
    );
  });

  it('counts every source in the survey', () => {
    const { survey } = inventory;
    expect(survey.schemaContracts).toBeGreaterThanOrEqual(180);
    expect(survey.migrationFiles).toBeGreaterThanOrEqual(22);
    expect(survey.createIndexCalls).toBe(
      survey.resolvedCalls + survey.unresolvedCalls,
    );
    expect(survey.unresolvedCalls).toBe(inventory.unresolvedSites.length);
    expect(survey.schemaIndexes).toBe(
      find(inventory.declarations, { source: 'schema' }).length,
    );
    expect(inventory.collections).toEqual([...inventory.collections].sort());
    expect(inventory.collections).toEqual(
      expect.arrayContaining(['users', 'conversions', 'rate_limit_hits']),
    );
  });
});
