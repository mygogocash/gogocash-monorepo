import { migrateConversionAffSub1StatusIndex } from './conversion-aff-sub1-status-index.migration';
import {
  buildApprovedUserConversionsFilter,
  buildUserConversionScopeFilter,
} from './conversion-user-id.util';
import { ConversionSchema } from './schemas/conversion.schema';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Types } from 'mongoose';

type IndexRow = {
  name: string;
  key: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  hidden?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  collation?: Record<string, unknown>;
};

const READY_INDEX: IndexRow = {
  name: 'aff_sub1_1_conversion_status_1',
  key: { aff_sub1: 1, conversion_status: 1 },
};

/** Production indexes on `conversions` (docs/mongo-index-baseline.md) that this migration must never touch. */
const PROD_EXISTING_INDEXES: IndexRow[] = [
  { name: 'user_id_1', key: { user_id: 1 } },
  { name: 'conversion_status_1', key: { conversion_status: 1 } },
  { name: 'conversion_id_1', key: { conversion_id: 1 }, unique: true },
];

describe('conversion aff_sub1/status compound index migration', () => {
  function fixture(
    indexes: IndexRow[] = [{ name: '_id_', key: { _id: 1 } }],
    collectionOptions: Record<string, unknown> = {},
  ) {
    const rows = [...indexes];
    const createIndex = jest.fn(
      async (key: Record<string, number>, options: { name: string }) => {
        rows.push({ key, ...options });
        return options.name;
      },
    );
    const collection = { indexes: jest.fn(async () => rows), createIndex };
    const listCollections = jest.fn(() => ({
      toArray: async () => [
        { name: 'conversions', options: collectionOptions },
      ],
    }));
    return {
      database: {
        collection: jest.fn(() => collection),
        listCollections,
      },
      rows,
      createIndex,
      listCollections,
    };
  }

  it('reports a missing index in dry-run without changing the collection', async () => {
    const { database, createIndex } = fixture();

    await expect(
      migrateConversionAffSub1StatusIndex(database as never, { apply: false }),
    ).resolves.toEqual({
      applied: false,
      ready: false,
      index: {
        collection: 'conversions',
        name: 'aff_sub1_1_conversion_status_1',
        ready: false,
        action: 'missing',
      },
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('creates the exact named non-unique compound index and verifies it', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateConversionAffSub1StatusIndex(
      database as never,
      { apply: true },
    );

    expect(createIndex).toHaveBeenCalledWith(
      { aff_sub1: 1, conversion_status: 1 },
      { name: 'aff_sub1_1_conversion_status_1' },
    );
    expect(report).toEqual({
      applied: true,
      ready: true,
      index: {
        collection: 'conversions',
        name: 'aff_sub1_1_conversion_status_1',
        ready: true,
        action: 'created',
      },
    });
  });

  it('is additive-only: existing indexes survive an apply untouched', async () => {
    const { database, rows, createIndex } = fixture([
      { name: '_id_', key: { _id: 1 } },
      ...PROD_EXISTING_INDEXES,
    ]);

    await expect(
      migrateConversionAffSub1StatusIndex(database as never, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'created' } });

    expect(createIndex).toHaveBeenCalledTimes(1);
    expect(rows).toEqual(
      expect.arrayContaining(
        PROD_EXISTING_INDEXES.map((index) => expect.objectContaining(index)),
      ),
    );
    expect(rows).toHaveLength(PROD_EXISTING_INDEXES.length + 2);
  });

  it('is idempotent when the exact named definition is already ready', async () => {
    const { database, createIndex } = fixture([
      { name: '_id_', key: { _id: 1 } },
      READY_INDEX,
    ]);

    await expect(
      migrateConversionAffSub1StatusIndex(database as never, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('accepts a concurrent identical apply that wins the create race', async () => {
    const { database, rows, createIndex } = fixture();
    createIndex.mockImplementationOnce(async () => {
      rows.push(READY_INDEX);
      throw Object.assign(new Error('index build already in progress'), {
        code: 85,
      });
    });

    await expect(
      migrateConversionAffSub1StatusIndex(database as never, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
  });

  it('surfaces the create error when the index cannot be verified afterwards', async () => {
    const { database, createIndex } = fixture();
    createIndex.mockRejectedValueOnce(new Error('not authorized'));

    await expect(
      migrateConversionAffSub1StatusIndex(database as never, { apply: true }),
    ).rejects.toThrow('not authorized');
  });

  it('blocks before create when the collection would impose a non-simple default collation', async () => {
    const { database, createIndex, listCollections } = fixture(undefined, {
      collation: { locale: 'th', strength: 1 },
    });

    await expect(
      migrateConversionAffSub1StatusIndex(database as never, { apply: false }),
    ).resolves.toMatchObject({
      applied: false,
      ready: false,
      index: { action: 'blocked' },
    });
    await expect(
      migrateConversionAffSub1StatusIndex(database as never, { apply: true }),
    ).rejects.toThrow(/non-simple default collation/i);

    expect(listCollections).toHaveBeenCalledWith(
      { name: 'conversions' },
      { nameOnly: false },
    );
    expect(createIndex).not.toHaveBeenCalled();
  });

  it.each([
    { ...READY_INDEX, key: { conversion_status: 1, aff_sub1: 1 } },
    { ...READY_INDEX, unique: true },
    { ...READY_INDEX, sparse: true },
    { ...READY_INDEX, hidden: true },
    { ...READY_INDEX, partialFilterExpression: { conversion_status: 'paid' } },
    { ...READY_INDEX, expireAfterSeconds: 0 },
    { ...READY_INDEX, collation: { locale: 'th' } },
  ])(
    'fails closed for a same-name conflicting definition',
    async (conflict) => {
      const { database, createIndex } = fixture([
        { name: '_id_', key: { _id: 1 } },
        conflict,
      ]);

      await expect(
        migrateConversionAffSub1StatusIndex(database as never, {
          apply: false,
        }),
      ).resolves.toMatchObject({ ready: false, index: { action: 'conflict' } });
      await expect(
        migrateConversionAffSub1StatusIndex(database as never, { apply: true }),
      ).rejects.toThrow(/different definition/i);
      expect(createIndex).not.toHaveBeenCalled();
    },
  );

  // MongoDB plans an $or without a collection scan only when every branch can
  // use an index. Both wallet filters put aff_sub1 in a branch of its own, and
  // each branch's identity field (user_id or aff_sub1) comes first.
  it('declares an index led by the identity field of every wallet $or branch', () => {
    const declaredPrefixes = ConversionSchema.indexes().map(
      ([key]) => Object.keys(key)[0],
    );
    const userId = new Types.ObjectId();
    const identityFields = [
      buildUserConversionScopeFilter(userId),
      buildApprovedUserConversionsFilter(userId),
    ].flatMap((filter) => filter.$or.map((branch) => Object.keys(branch)[0]));

    expect(identityFields).toEqual([
      'user_id',
      'aff_sub1',
      'user_id',
      'aff_sub1',
    ]);
    for (const field of identityFields) {
      expect(declaredPrefixes).toContain(field);
    }
  });

  it('is declared inertly on the schema and exposed through a dry-run-default CLI', () => {
    const schema = readFileSync(
      resolve(__dirname, 'schemas/conversion.schema.ts'),
      'utf8',
    );
    expect(schema).toContain('{ aff_sub1: 1, conversion_status: 1 }');
    expect(schema).toContain('autoIndex: false');

    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as {
      scripts: Record<string, string>;
    };
    const command =
      packageJson.scripts['migrate:conversion-aff-sub1-status-index'];
    expect(command).toContain(
      'scripts/migrate-conversion-aff-sub1-status-index.ts',
    );
    expect(command).not.toContain('--apply');
    const script = resolve(
      __dirname,
      '../../scripts/migrate-conversion-aff-sub1-status-index.ts',
    );
    expect(existsSync(script)).toBe(true);
    const source = readFileSync(script, 'utf8');
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain(
      "process.argv.includes('--confirm-audit-reviewed')",
    );
    expect(source).toContain("argument('confirm-target')");
    expect(source).toContain("report.index.action === 'blocked'");
  });
});
