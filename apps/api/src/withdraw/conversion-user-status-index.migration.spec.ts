import { migrateConversionUserStatusIndex } from './conversion-user-status-index.migration';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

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
  name: 'user_id_1_conversion_status_1',
  key: { user_id: 1, conversion_status: 1 },
};

/** The attested 2026-08-16 production single-field indexes this migration must never touch. */
const PROD_SINGLE_FIELD_INDEXES: IndexRow[] = [
  { name: 'user_id_1', key: { user_id: 1 } },
  { name: 'conversion_status_1', key: { conversion_status: 1 } },
];

describe('conversion user/status compound index migration', () => {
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
      migrateConversionUserStatusIndex(database as never, { apply: false }),
    ).resolves.toEqual({
      applied: false,
      ready: false,
      index: {
        collection: 'conversions',
        name: 'user_id_1_conversion_status_1',
        ready: false,
        action: 'missing',
      },
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('creates the exact named non-unique compound index and verifies it', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateConversionUserStatusIndex(database as never, {
      apply: true,
    });

    expect(createIndex).toHaveBeenCalledWith(
      { user_id: 1, conversion_status: 1 },
      { name: 'user_id_1_conversion_status_1' },
    );
    expect(report.index).toEqual({
      collection: 'conversions',
      name: 'user_id_1_conversion_status_1',
      ready: true,
      action: 'created',
    });
  });

  it('is additive-only: existing single-field indexes survive an apply untouched', async () => {
    const { database, rows, createIndex } = fixture([
      { name: '_id_', key: { _id: 1 } },
      ...PROD_SINGLE_FIELD_INDEXES,
    ]);

    await expect(
      migrateConversionUserStatusIndex(database as never, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'created' } });

    // The single-field user_id_1 / conversion_status_1 indexes serve other
    // queries; the module's collection contract has no drop method at all,
    // and both rows must still be present after apply.
    expect(createIndex).toHaveBeenCalledTimes(1);
    expect(rows).toEqual(
      expect.arrayContaining(
        PROD_SINGLE_FIELD_INDEXES.map((index) =>
          expect.objectContaining(index),
        ),
      ),
    );
    expect(rows).toHaveLength(4);
  });

  it('is idempotent when the exact named definition is already ready', async () => {
    const { database, createIndex } = fixture([
      { name: '_id_', key: { _id: 1 } },
      READY_INDEX,
    ]);

    await expect(
      migrateConversionUserStatusIndex(database as never, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('blocks before create when the collection would impose a non-simple default collation', async () => {
    const { database, createIndex, listCollections } = fixture(undefined, {
      collation: { locale: 'th', strength: 1 },
    });

    await expect(
      migrateConversionUserStatusIndex(database as never, { apply: false }),
    ).resolves.toMatchObject({
      applied: false,
      ready: false,
      index: { action: 'blocked' },
    });
    await expect(
      migrateConversionUserStatusIndex(database as never, { apply: true }),
    ).rejects.toThrow(/non-simple default collation/i);

    expect(listCollections).toHaveBeenCalledWith(
      { name: 'conversions' },
      { nameOnly: false },
    );
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('allows the binary simple collection default', async () => {
    const { database, createIndex } = fixture(undefined, {
      collation: { locale: 'simple' },
    });

    await expect(
      migrateConversionUserStatusIndex(database as never, { apply: true }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'created' } });
    expect(createIndex).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...READY_INDEX, key: { conversion_status: 1, user_id: 1 } },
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
        migrateConversionUserStatusIndex(database as never, { apply: false }),
      ).resolves.toMatchObject({ ready: false, index: { action: 'conflict' } });
      await expect(
        migrateConversionUserStatusIndex(database as never, { apply: true }),
      ).rejects.toThrow(/different definition/i);
      expect(createIndex).not.toHaveBeenCalled();
    },
  );

  it('is declared inertly on the schema and exposed through a dry-run-default CLI', () => {
    const schema = readFileSync(
      resolve(__dirname, 'schemas/conversion.schema.ts'),
      'utf8',
    );
    expect(schema).toContain('{ user_id: 1, conversion_status: 1 }');
    expect(schema).toContain('autoIndex: false');

    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as {
      scripts: Record<string, string>;
    };
    expect(
      packageJson.scripts['migrate:conversion-user-status-index'],
    ).toContain('scripts/migrate-conversion-user-status-index.ts');
    expect(
      packageJson.scripts['migrate:conversion-user-status-index'],
    ).not.toContain('--apply');
    const script = resolve(
      __dirname,
      '../../scripts/migrate-conversion-user-status-index.ts',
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
