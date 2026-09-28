import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

import { parseHotQueryIndexArgs } from '../../scripts/migrate-hot-query-indexes';
import { FavoriteOfferSchema } from '../offer/schemas/favorite-offer.schema';
import { OfferSchema } from '../offer/schemas/offer.schema';
import { PointSchema } from '../point/schemas/point.schema';
import { UserSchema } from '../user/schemas/user.schema';
import { REFERRED_BY_INDEX } from '../user/referred-by-index.migration';
import { ConversionSchema } from '../withdraw/schemas/conversion.schema';
import {
  HOT_QUERY_INDEXES,
  migrateHotQueryIndexes,
  type HotQueryIndexDatabase,
} from './hot-query-index.migration';

type Row = Record<string, unknown>;

/**
 * In-memory index catalog. `createIndex` records its calls and tracks how many
 * builds are in flight so the one-at-a-time contract is observable.
 */
function createDatabase(
  args: {
    indexes?: Record<string, Row[]>;
    absent?: string[];
    collations?: Record<string, Row>;
    counts?: Record<string, number>;
  } = {},
) {
  const catalog: Record<string, Row[]> = {};
  for (const definition of HOT_QUERY_INDEXES) {
    if (args.absent?.includes(definition.collection)) continue;
    catalog[definition.collection] = [
      { name: '_id_', key: { _id: 1 } },
      ...(args.indexes?.[definition.collection] ?? []),
    ];
  }
  const created: Array<{ collection: string; key: Row; options: Row }> = [];
  let inFlight = 0;
  let maxInFlight = 0;

  const database = {
    collection: (name: string) => ({
      indexes: async () => {
        if (!catalog[name]) {
          throw Object.assign(new Error('ns does not exist'), { code: 26 });
        }
        return catalog[name];
      },
      estimatedDocumentCount: async () => args.counts?.[name] ?? 0,
      createIndex: async (key: Row, options: Row) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((done) => setImmediate(done));
        created.push({ collection: name, key, options });
        (catalog[name] ??= [{ name: '_id_', key: { _id: 1 } }]).push({
          key,
          ...options,
        });
        inFlight -= 1;
        return String(options.name);
      },
    }),
    listCollections: (filter: { name: string }) => ({
      toArray: async () =>
        catalog[filter.name]
          ? [
              {
                name: filter.name,
                options: args.collations?.[filter.name]
                  ? { collation: args.collations[filter.name] }
                  : {},
              },
            ]
          : [],
    }),
  } as unknown as HotQueryIndexDatabase;

  return { database, created, maxInFlight: () => maxInFlight };
}

const definition = (collection: string, name: string) =>
  HOT_QUERY_INDEXES.find(
    (row) => row.collection === collection && row.name === name,
  )!;

function allPresent(): Record<string, Row[]> {
  const indexes: Record<string, Row[]> = {};
  for (const row of HOT_QUERY_INDEXES) {
    (indexes[row.collection] ??= []).push({
      name: row.name,
      key: row.key,
      ...(row.partialFilterExpression
        ? { partialFilterExpression: row.partialFilterExpression }
        : {}),
    });
  }
  return indexes;
}

describe('HOT_QUERY_INDEXES', () => {
  it('plans exactly the audited indexes, in apply order', () => {
    expect(
      HOT_QUERY_INDEXES.map((row) => [
        row.collection,
        row.name,
        row.key,
        row.partialFilterExpression ?? null,
      ]),
    ).toEqual([
      [
        'favoriteoffers',
        'favorite_offer_user_offer_v1',
        { user_id: 1, offer_id: 1 },
        null,
      ],
      [
        'offers',
        'offer_provider_offer_id_source_v1',
        { provider_offer_id: 1, source: 1 },
        null,
      ],
      [
        'offers',
        'offer_provider_merchant_id_source_v1',
        { provider_merchant_id: 1, source: 1 },
        null,
      ],
      [
        'users',
        'referral_user_referred_by_v1',
        { referred_by: 1 },
        { referred_by: { $exists: true } },
      ],
      ['points', 'point_user_type_v1', { user_id: 1, type: 1 }, null],
      [
        'points',
        'point_action_type_created_at_v1',
        { action: 1, type: 1, createdAt: 1 },
        null,
      ],
      [
        'conversions',
        'user_id_1_conversion_status_1',
        { user_id: 1, conversion_status: 1 },
        null,
      ],
      [
        'conversions',
        'market_1_conversion_status_1',
        { market: 1, conversion_status: 1 },
        null,
      ],
    ]);
  });

  it('carries query evidence for every index', () => {
    for (const row of HOT_QUERY_INDEXES) {
      expect(row.evidence.length).toBeGreaterThan(20);
    }
  });
});

describe('schema declarations', () => {
  const declared = (
    schema: { indexes(): unknown[] },
    key: Record<string, number>,
  ) =>
    (schema.indexes() as Array<[Record<string, number>, Row | undefined]>).find(
      ([candidate]) => JSON.stringify(candidate) === JSON.stringify(key),
    );

  it.each([
    ['points', PointSchema],
    ['favoriteoffers', FavoriteOfferSchema],
    ['offers', OfferSchema],
  ])(
    'declares every planned %s index on its auto-indexed schema under the migration name',
    (collection, schema) => {
      expect(schema.get('autoIndex')).not.toBe(false);
      const planned = HOT_QUERY_INDEXES.filter(
        (row) => row.collection === collection,
      );
      expect(planned.length).toBeGreaterThan(0);
      for (const row of planned) {
        expect(row.declaration).toBe('schema');
        const found = declared(schema, row.key);
        expect(found).toBeDefined();
        // Same name, or the deploy-time autoIndex pass would hit an
        // IndexOptionsConflict against the migration-built index.
        expect(found?.[1]).toEqual({ name: row.name });
      }
    },
  );

  it('keeps the two conversions indexes declared on the autoIndex:false schema', () => {
    expect(ConversionSchema.get('autoIndex')).toBe(false);
    for (const row of HOT_QUERY_INDEXES.filter(
      (candidate) => candidate.collection === 'conversions',
    )) {
      expect(row.declaration).toBe('schema-inert');
      expect(declared(ConversionSchema, row.key)).toBeDefined();
      // Mongoose default name for an unnamed declaration.
      expect(row.name).toBe(
        Object.entries(row.key)
          .map(([field, direction]) => `${field}_${direction}`)
          .join('_'),
      );
    }
  });

  it('does not declare referred_by on the auto-indexed users schema (#2713)', () => {
    const row = definition('users', REFERRED_BY_INDEX.name);
    expect(row.declaration).toBe('migration-only');
    expect(declared(UserSchema, { referred_by: 1 })).toBeUndefined();
  });
});

describe('migrateHotQueryIndexes dry run', () => {
  it('prints collection, spec, name and existence for every index and creates nothing', async () => {
    const indexes = allPresent();
    // one ready, one equivalent under another name, the rest missing
    indexes.points = [
      { name: 'point_user_type_v1', key: { user_id: 1, type: 1 } },
    ];
    indexes.users = [
      {
        name: 'legacy_referred_by',
        key: { referred_by: 1 },
        partialFilterExpression: { referred_by: { $exists: true } },
      },
    ];
    delete indexes.offers;
    delete indexes.favoriteoffers;
    delete indexes.conversions;
    const { database, created } = createDatabase({
      indexes,
      counts: { conversions: 48_900 },
    });
    const lines: string[] = [];

    const report = await migrateHotQueryIndexes(database, {
      apply: false,
      log: (line) => lines.push(line),
    });

    expect(created).toEqual([]);
    expect(report).toMatchObject({ applied: false, ready: false });
    expect(lines[0]).toBe('Plan (dry run, nothing will be created):');
    expect(lines).toEqual(
      expect.arrayContaining([
        '  MISSING    favoriteoffers {"user_id":1,"offer_id":1} name=favorite_offer_user_offer_v1 | exists: no | ~0 docs',
        '  EQUIVALENT users {"referred_by":1} partial={"referred_by":{"$exists":true}} name=referral_user_referred_by_v1 | exists: yes, as legacy_referred_by | ~0 docs',
        '  READY      points {"user_id":1,"type":1} name=point_user_type_v1 | exists: yes | ~0 docs',
        '  MISSING    conversions {"user_id":1,"conversion_status":1} name=user_id_1_conversion_status_1 | exists: no | ~48900 docs',
      ]),
    );
    expect(lines.join('\n')).toMatch(/Build impact:/);
    expect(report.indexes.map((row) => row.status)).toEqual([
      'missing',
      'missing',
      'missing',
      'equivalent',
      'ready',
      'missing',
      'missing',
      'missing',
    ]);
  });

  it('reports an absent collection without failing', async () => {
    const { database } = createDatabase({ absent: ['favoriteoffers'] });
    const lines: string[] = [];
    const report = await migrateHotQueryIndexes(database, {
      apply: false,
      log: (line) => lines.push(line),
    });
    expect(report.indexes[0]).toMatchObject({
      collection: 'favoriteoffers',
      collectionExists: false,
      status: 'missing',
    });
    expect(lines[1]).toContain(
      'collection absent (createIndex would create it)',
    );
  });

  it('flags a taken name and a non-simple default collation', async () => {
    const { database, created } = createDatabase({
      indexes: {
        points: [
          { name: 'point_user_type_v1', key: { user_id: 1 }, unique: true },
        ],
      },
      collations: { offers: { locale: 'th', strength: 2 } },
    });
    const report = await migrateHotQueryIndexes(database, { apply: false });
    const status = Object.fromEntries(
      report.indexes.map((row) => [row.name, row.status]),
    );
    expect(status.point_user_type_v1).toBe('conflict');
    expect(status.offer_provider_offer_id_source_v1).toBe('blocked');
    expect(created).toEqual([]);
  });

  it('does not accept a partial, sparse, unique or reordered index as equivalent', async () => {
    const { database } = createDatabase({
      indexes: {
        points: [
          { name: 'a', key: { type: 1, user_id: 1 } },
          { name: 'b', key: { user_id: 1, type: 1 }, sparse: true },
          {
            name: 'c',
            key: { user_id: 1, type: 1 },
            partialFilterExpression: { type: 'add' },
          },
        ],
        users: [
          {
            name: 'd',
            key: { referred_by: 1 },
            partialFilterExpression: {
              referred_by: { $type: 'string', $gt: '' },
            },
          },
        ],
      },
    });
    const report = await migrateHotQueryIndexes(database, { apply: false });
    expect(
      report.indexes.find((row) => row.name === 'point_user_type_v1')?.status,
    ).toBe('missing');
    expect(
      report.indexes.find((row) => row.name === REFERRED_BY_INDEX.name)?.status,
    ).toBe('missing');
  });
});

describe('migrateHotQueryIndexes apply', () => {
  it('creates each missing index one at a time with progress, then a second run is a no-op', async () => {
    const { database, created, maxInFlight } = createDatabase();
    const lines: string[] = [];

    const first = await migrateHotQueryIndexes(database, {
      apply: true,
      log: (line) => lines.push(line),
    });

    expect(first).toMatchObject({ applied: true, ready: true });
    expect(first.indexes.every((row) => row.action === 'created')).toBe(true);
    expect(created.map((call) => [call.collection, call.options.name])).toEqual(
      HOT_QUERY_INDEXES.map((row) => [row.collection, row.name]),
    );
    expect(maxInFlight()).toBe(1);
    expect(created[3]).toEqual({
      collection: 'users',
      key: { referred_by: 1 },
      options: {
        name: 'referral_user_referred_by_v1',
        partialFilterExpression: { referred_by: { $exists: true } },
      },
    });
    // Only `name` (and the partial filter where planned) — never unique.
    for (const call of created) {
      expect(Object.keys(call.options).sort()).toEqual(
        call.options.partialFilterExpression
          ? ['name', 'partialFilterExpression']
          : ['name'],
      );
    }
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          /^\[1\/8\] creating favoriteoffers\.favorite_offer_user_offer_v1 /,
        ),
        expect.stringMatching(
          /^\[8\/8\] created conversions\.market_1_conversion_status_1 in \d+ ms$/,
        ),
      ]),
    );

    const secondLines: string[] = [];
    const second = await migrateHotQueryIndexes(database, {
      apply: true,
      log: (line) => secondLines.push(line),
    });
    expect(created).toHaveLength(8);
    expect(second.indexes.every((row) => row.action === 'ready')).toBe(true);
    expect(secondLines).toContain('Nothing to create: every index is present.');
  });

  it('refuses before creating anything when any row is a conflict', async () => {
    const { database, created } = createDatabase({
      indexes: {
        conversions: [
          {
            name: 'market_1_conversion_status_1',
            key: { market: 1 },
          },
        ],
      },
    });
    await expect(
      migrateHotQueryIndexes(database, { apply: true }),
    ).rejects.toThrow(
      /Refusing to apply: conversions\.market_1_conversion_status_1 is conflict\. Nothing was created/,
    );
    expect(created).toEqual([]);
  });

  it('refuses before creating anything when a collection has a non-simple collation', async () => {
    const { database, created } = createDatabase({
      collations: { users: { locale: 'en' } },
    });
    await expect(
      migrateHotQueryIndexes(database, { apply: true }),
    ).rejects.toThrow(/users\.referral_user_referred_by_v1 is blocked/);
    expect(created).toEqual([]);
  });

  it('skips an equivalent index instead of creating a duplicate key', async () => {
    const { database, created } = createDatabase({
      indexes: {
        favoriteoffers: [{ name: 'legacy', key: { user_id: 1, offer_id: 1 } }],
      },
    });
    const report = await migrateHotQueryIndexes(database, { apply: true });
    expect(report.indexes[0]).toMatchObject({
      action: 'equivalent',
      existingName: 'legacy',
    });
    expect(created.map((call) => call.options.name)).not.toContain(
      'favorite_offer_user_offer_v1',
    );
  });
});

describe('migrate-hot-query-indexes CLI arguments', () => {
  const uri =
    'mongodb://user:secret@db.example:27017/gogocash?authSource=admin';

  it('defaults to a dry run and derives a credential-free target', () => {
    expect(parseHotQueryIndexArgs([], uri)).toEqual({
      apply: false,
      target: 'db.example:27017/gogocash',
      database: 'gogocash',
    });
    expect(parseHotQueryIndexArgs(['--dry-run'], uri).apply).toBe(false);
  });

  it('applies only with the exact confirm target', () => {
    expect(
      parseHotQueryIndexArgs(
        ['--apply', '--confirm-target=db.example:27017/gogocash'],
        uri,
      ).apply,
    ).toBe(true);
  });

  it.each([
    [[], undefined, /MONGO_URI is required/],
    [
      ['--apply'],
      uri,
      /Apply requires --confirm-target=db\.example:27017\/gogocash\./,
    ],
    [
      ['--apply', '--confirm-target=db.example:27017/other'],
      uri,
      /Apply requires --confirm-target=/,
    ],
    [
      ['--apply', '--confirm-target=db.example:27017/test'],
      'mongodb://db.example:27017',
      /explicit database name/,
    ],
    [['--apply', '--dry-run'], uri, /either --apply or --dry-run/],
    [['--aply'], uri, /Unknown argument "--aply"/],
    [[], 'postgres://db.example/gogocash', /not a valid MongoDB URI/],
  ])('refuses %j', (argv, mongoUri, message) => {
    expect(() => parseHotQueryIndexArgs(argv, mongoUri)).toThrow(message);
  });

  it('never echoes credentials in a refusal', () => {
    expect(() => parseHotQueryIndexArgs(['--apply'], uri)).toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining('secret'),
      }),
    );
  });

  it('the CLI exits 1 on an unconfirmed apply without connecting', () => {
    const apiRoot = resolve(__dirname, '../..');
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/migrate-hot-query-indexes.ts',
        '--apply',
      ],
      {
        cwd: apiRoot,
        // Port 9 on a reserved host: a connection attempt would hang or fail
        // with a network error, not this message.
        env: {
          ...process.env,
          MONGO_URI: 'mongodb://user:secret@192.0.2.1:9/gogocash',
        },
        encoding: 'utf8',
        timeout: 60_000,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      'Apply requires --confirm-target=192.0.2.1:9/gogocash.',
    );
    expect(result.stderr).not.toContain('secret');
    expect(result.stdout).toBe('');
  });
});
