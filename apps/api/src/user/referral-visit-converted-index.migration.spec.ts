import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ReferralVisitSchema } from './schemas/referral-visit.schema';
import {
  REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
  REFERRAL_VISIT_CODE_CONVERTED_AT_KEY,
  REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL,
  REFERRAL_VISITS_COLLECTION,
  migrateReferralVisitConvertedIndex,
  referralVisitConvertedIndexReady,
  type ReferralVisitIndexInfo,
} from './referral-visit-converted-index.migration';

/**
 * #5359: the journey index is built by a migration, never by a deploy.
 * Additive only. The funnel's last-seen index stays.
 */

const KEY = { ...REFERRAL_VISIT_CODE_CONVERTED_AT_KEY };
const PARTIAL = { ...REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL };
const LAST_SEEN: ReferralVisitIndexInfo = {
  name: 'referral_visit_code_last_seen',
  key: { referral_code: 1, last_seen_at: -1 },
};

function readyIndex(
  overrides: Partial<ReferralVisitIndexInfo> = {},
): ReferralVisitIndexInfo {
  return {
    name: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
    key: { ...KEY },
    partialFilterExpression: { ...PARTIAL },
    ...overrides,
  };
}

/** In-memory collections that behave like the driver for these calls. */
function fakeDatabase(initial: ReferralVisitIndexInfo[] | 'missing' = []) {
  const store: { indexes: ReferralVisitIndexInfo[] | null } = {
    indexes: initial === 'missing' ? null : [...initial],
  };
  const createIndex = jest.fn(
    (
      key: Record<string, 1 | -1>,
      options: {
        name: string;
        partialFilterExpression: typeof REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL;
      },
    ) => {
      const indexes = store.indexes ?? [{ name: '_id_', key: { _id: 1 } }];
      store.indexes = [...indexes, { key, ...options }];
      return Promise.resolve(options.name);
    },
  );
  const database = {
    collection: jest.fn(() => ({
      createIndex,
      indexes: () => {
        if (store.indexes === null) {
          return Promise.reject(
            Object.assign(new Error('ns does not exist'), {
              code: 26,
              codeName: 'NamespaceNotFound',
            }),
          );
        }
        return Promise.resolve(store.indexes);
      },
    })),
  };
  return { database, createIndex, store };
}

describe('referral visit converted index (#5359)', () => {
  it('is not declared on ReferralVisitSchema, so a deploy does not build it', () => {
    const declared = ReferralVisitSchema.indexes().map(([key]) =>
      Object.keys(key),
    );
    expect(declared.some((fields) => fields.includes('converted_at'))).toBe(
      false,
    );
  });

  it("leaves the funnel's own index declared: this one is built beside it", () => {
    expect(ReferralVisitSchema.indexes()).toContainEqual([
      { referral_code: 1, last_seen_at: -1 },
      expect.objectContaining({ name: LAST_SEEN.name }),
    ]);
  });

  it('targets the collection ReferralVisitSchema names', () => {
    expect(ReferralVisitSchema.get('collection')).toBe(
      REFERRAL_VISITS_COLLECTION,
    );
  });

  it('is not ready when the key fields are in another order', async () => {
    const collection = {
      indexes: () =>
        Promise.resolve([
          readyIndex({
            key: { converted_at: -1, referral_code: 1, _id: -1 },
          }),
        ]),
    };
    await expect(referralVisitConvertedIndexReady(collection)).resolves.toBe(
      false,
    );
  });

  it('is false, not an error, when the collection does not exist yet', async () => {
    const missing = {
      indexes: () =>
        Promise.reject(
          Object.assign(new Error('ns does not exist'), { code: 26 }),
        ),
    };
    await expect(referralVisitConvertedIndexReady(missing)).resolves.toBe(
      false,
    );
  });

  it('rethrows an index-list error that is not a missing namespace', async () => {
    const database = {
      collection: () => ({
        indexes: () =>
          Promise.reject(
            Object.assign(new Error('not authorised'), { code: 13 }),
          ),
        createIndex: jest.fn(),
      }),
    };
    await expect(
      migrateReferralVisitConvertedIndex(database, { apply: true }),
    ).rejects.toThrow('not authorised');
  });

  it('dry-run reports missing and does not create the index', async () => {
    const { database, createIndex } = fakeDatabase([LAST_SEEN]);
    const report = await migrateReferralVisitConvertedIndex(database, {
      apply: false,
    });
    expect(report).toEqual({
      ready: false,
      indexes: [
        {
          action: 'missing',
          collection: REFERRAL_VISITS_COLLECTION,
          name: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
          ready: false,
        },
      ],
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('dry run on a collection that does not exist yet reports missing, not an error, and writes nothing', async () => {
    const { database, createIndex, store } = fakeDatabase('missing');
    const report = await migrateReferralVisitConvertedIndex(database, {
      apply: false,
    });
    expect(report.ready).toBe(false);
    expect(report.indexes[0]?.action).toBe('missing');
    expect(createIndex).not.toHaveBeenCalled();
    expect(store.indexes).toBeNull();
  });

  it('apply creates the partial index and leaves the last-seen index', async () => {
    const { database, createIndex, store } = fakeDatabase([LAST_SEEN]);
    const report = await migrateReferralVisitConvertedIndex(database, {
      apply: true,
    });
    expect(report.ready).toBe(true);
    expect(report.indexes[0]?.action).toBe('created');
    expect(createIndex).toHaveBeenCalledWith(
      { ...KEY },
      {
        name: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
        partialFilterExpression: { ...PARTIAL },
      },
    );
    expect(store.indexes?.map((index) => index.name)).toEqual([
      'referral_visit_code_last_seen',
      REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
    ]);
  });

  it('apply on a collection that does not exist yet builds the index, which creates the collection', async () => {
    const { database, createIndex } = fakeDatabase('missing');
    const report = await migrateReferralVisitConvertedIndex(database, {
      apply: true,
    });
    expect(report.ready).toBe(true);
    expect(report.indexes[0]?.action).toBe('created');
    expect(createIndex).toHaveBeenCalledTimes(1);
  });

  it('a second apply finds the built index ready and builds nothing more', async () => {
    const { database, createIndex } = fakeDatabase([LAST_SEEN]);
    await migrateReferralVisitConvertedIndex(database, { apply: true });
    const again = await migrateReferralVisitConvertedIndex(database, {
      apply: true,
    });
    expect(again.ready).toBe(true);
    expect(again.indexes[0]?.action).toBe('ready');
    expect(createIndex).toHaveBeenCalledTimes(1);
  });

  it('throws when the index it built cannot be read back', async () => {
    const createIndex = jest.fn().mockResolvedValue('built');
    const database = {
      collection: () => ({
        createIndex,
        indexes: () => Promise.resolve([LAST_SEEN]),
      }),
    };
    await expect(
      migrateReferralVisitConvertedIndex(database, { apply: true }),
    ).rejects.toThrow(
      `Index ${REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX} on ${REFERRAL_VISITS_COLLECTION} could not be verified after creation.`,
    );
    expect(createIndex).toHaveBeenCalledTimes(1);
  });

  it('does not create a second index when this one is already ready', async () => {
    const { database, createIndex } = fakeDatabase([LAST_SEEN, readyIndex()]);
    const report = await migrateReferralVisitConvertedIndex(database, {
      apply: true,
    });
    expect(report.ready).toBe(true);
    expect(report.indexes[0]?.action).toBe('ready');
    expect(createIndex).not.toHaveBeenCalled();
  });

  it.each([
    ['no partial', readyIndex({ partialFilterExpression: undefined })],
    [
      'a different partial',
      readyIndex({
        partialFilterExpression: { converted_user_id: { $exists: true } },
      }),
    ],
    ['sparse', readyIndex({ sparse: true })],
    ['hidden', readyIndex({ hidden: true })],
    ['unique', readyIndex({ unique: true })],
    ['a TTL', readyIndex({ expireAfterSeconds: 60 })],
    ['a non-simple collation', readyIndex({ collation: { locale: 'en' } })],
  ])('treats the same key with %s as a conflict', async (_label, index) => {
    const { database, createIndex } = fakeDatabase([index]);
    const report = await migrateReferralVisitConvertedIndex(database, {
      apply: true,
    });
    expect(report.ready).toBe(false);
    expect(report.indexes[0]?.action).toBe('conflict');
    expect(createIndex).not.toHaveBeenCalled();
    await expect(
      referralVisitConvertedIndexReady({
        indexes: () => Promise.resolve([index]),
      }),
    ).resolves.toBe(false);
  });

  it('a reversed key is not ready and is not a conflict, so apply creates the ordered index beside it', async () => {
    const reversed: ReferralVisitIndexInfo = {
      name: 'reversed',
      key: { _id: -1, converted_at: -1, referral_code: 1 },
    };
    const { database, createIndex, store } = fakeDatabase([reversed]);
    await expect(
      referralVisitConvertedIndexReady({
        indexes: () => Promise.resolve([reversed]),
      }),
    ).resolves.toBe(false);
    const report = await migrateReferralVisitConvertedIndex(database, {
      apply: true,
    });
    expect(report.ready).toBe(true);
    expect(report.indexes[0]?.action).toBe('created');
    expect(createIndex).toHaveBeenCalledTimes(1);
    expect(store.indexes?.map((index) => index.name)).toEqual([
      'reversed',
      REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
    ]);
  });

  it('ships a dry-run-first script behind npm run migrate:referral-visit-converted-index', () => {
    const apiRoot = resolve(__dirname, '../..');
    const scripts = (
      JSON.parse(readFileSync(resolve(apiRoot, 'package.json'), 'utf8')) as {
        scripts: Record<string, string>;
      }
    ).scripts;
    expect(scripts['migrate:referral-visit-converted-index']).toBe(
      'node -r ./scripts/register-swc-runtime.cjs scripts/migrate-referral-visit-converted-index.ts',
    );
    const script = resolve(
      apiRoot,
      'scripts/migrate-referral-visit-converted-index.ts',
    );
    expect(existsSync(script)).toBe(true);
    const text = readFileSync(script, 'utf8');
    expect(text).toContain("process.argv.includes('--apply')");
    expect(text).toContain('--confirm-target=');
    expect(text).toContain('migrateReferralVisitConvertedIndex');
  });
});

describe('migrate:referral-visit-converted-index CLI (#5359)', () => {
  const apiRoot = resolve(__dirname, '../..');
  // Port 9 has no server here, and the short selection timeout keeps a run
  // that wrongly gets past a refusal from waiting for one.
  const WRITER_URI =
    'mongodb://writer:secret@127.0.0.1:9/gogocash?serverSelectionTimeoutMS=500';
  const run = (argv: string[], mongoUri?: string) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DOTENV_CONFIG_PATH: resolve(apiRoot, '.env.does-not-exist'),
    };
    delete env.MONGO_URI;
    if (mongoUri) env.MONGO_URI = mongoUri;
    return spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/migrate-referral-visit-converted-index.ts',
        ...argv,
      ],
      { cwd: apiRoot, env, encoding: 'utf8', timeout: 20_000 },
    );
  };

  it.each([
    ['no --confirm-target', ['--apply']],
    [
      'a --confirm-target naming another target',
      ['--apply', '--confirm-target=127.0.0.1:9/other'],
    ],
  ])(
    'refuses to apply with %s before it connects, and never echoes the URI',
    (_case, argv) => {
      const result = run(argv, WRITER_URI);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        'Apply requires --confirm-target=127.0.0.1:9/gogocash.',
      );
      expect(`${result.stdout}${result.stderr}`).not.toContain('secret');
    },
  );

  it('refuses to apply when MONGO_URI names no database, before it connects', () => {
    const result = run(
      ['--apply', '--confirm-target=127.0.0.1:9/test'],
      'mongodb://writer:secret@127.0.0.1:9/?serverSelectionTimeoutMS=500',
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('explicit database name');
    expect(`${result.stdout}${result.stderr}`).not.toContain('secret');
  });

  it('loads under its runtime and stops at the missing MONGO_URI', () => {
    const result = run([]);

    expect(result.stderr).not.toContain('Cannot find module');
    expect(result.stderr).toContain('MONGO_URI is required.');
    expect(result.status).toBe(1);
  });
});
