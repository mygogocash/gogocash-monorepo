import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  ConversionSchema,
} from './schemas/conversion.schema';
import {
  CONVERSION_ORDER_NUMBER_KEYS_REQUIRED_INDEX,
  conversionOrderNumberKeysIndexMatches,
  migrateConversionOrderNumberKeysIndex,
  type ConversionOrderNumberKeysIndexInfo,
} from './conversion-order-number-keys-index.migration';

/** An in-memory collection that behaves like the driver for these calls. */
function fakeDatabase(
  initial: ConversionOrderNumberKeysIndexInfo[] | 'missing' = 'missing',
) {
  let indexes: ConversionOrderNumberKeysIndexInfo[] | null =
    initial === 'missing' ? null : [...initial];
  const createIndex = jest.fn(
    (key: Record<string, 1 | -1>, options: Record<string, unknown>) => {
      indexes = [...(indexes ?? [{ name: '_id_', key: { _id: 1 } }])];
      indexes.push({ key, ...options } as ConversionOrderNumberKeysIndexInfo);
      return Promise.resolve(options.name);
    },
  );
  const collection = jest.fn(() => ({
    createIndex,
    indexes: () =>
      indexes === null
        ? Promise.reject(
            Object.assign(new Error('ns does not exist'), {
              code: 26,
              codeName: 'NamespaceNotFound',
            }),
          )
        : Promise.resolve(indexes),
  }));
  return { database: { collection }, collection, createIndex };
}

const asInfo = (): ConversionOrderNumberKeysIndexInfo => ({
  name: CONVERSION_ORDER_NUMBER_KEYS_REQUIRED_INDEX.name,
  key: { ...CONVERSION_ORDER_NUMBER_KEYS_REQUIRED_INDEX.key },
});

describe('conversions order-number key index (#3132)', () => {
  it('the schema declares exactly this index, and keeps it inert', () => {
    expect(
      ConversionSchema.indexes().filter(
        ([, options]) => options?.name === CONVERSION_ORDER_NUMBER_KEYS_INDEX,
      ),
    ).toEqual([
      [{ order_number_keys: 1 }, { name: CONVERSION_ORDER_NUMBER_KEYS_INDEX }],
    ]);
    expect(ConversionSchema.get('autoIndex')).toBe(false);
  });

  it('does not accept a unique, sparse, partial or hidden index of the same name and key', () => {
    expect(conversionOrderNumberKeysIndexMatches(asInfo())).toBe(true);
    expect(
      conversionOrderNumberKeysIndexMatches({ ...asInfo(), unique: true }),
    ).toBe(false);
    expect(
      conversionOrderNumberKeysIndexMatches({ ...asInfo(), sparse: true }),
    ).toBe(false);
    expect(
      conversionOrderNumberKeysIndexMatches({
        ...asInfo(),
        partialFilterExpression: { order_number_keys: { $exists: true } },
      }),
    ).toBe(false);
    expect(
      conversionOrderNumberKeysIndexMatches({ ...asInfo(), hidden: true }),
    ).toBe(false);
    // No TTL anywhere in this index: an expiring index of the same name is not it.
    expect(
      conversionOrderNumberKeysIndexMatches({
        ...asInfo(),
        expireAfterSeconds: 30,
      }),
    ).toBe(false);
  });

  it('refuses a same-name, same-key index with a collation as a conflict, never as ready', async () => {
    // The simple collation is the default one, so it still counts as the index.
    expect(
      conversionOrderNumberKeysIndexMatches({
        ...asInfo(),
        collation: { locale: 'simple' },
      }),
    ).toBe(true);
    for (const collation of [{ locale: 'th' }, { locale: 'en' }]) {
      const { database, createIndex } = fakeDatabase([
        { ...asInfo(), collation },
      ]);

      const report = await migrateConversionOrderNumberKeysIndex(database, {
        apply: true,
      });

      expect(report).toEqual({
        indexes: [
          {
            action: 'conflict',
            collection: 'conversions',
            name: CONVERSION_ORDER_NUMBER_KEYS_INDEX,
            ready: false,
          },
        ],
        ready: false,
      });
      expect(createIndex).not.toHaveBeenCalled();
    }
  });

  it('dry run reports the index missing and writes nothing', async () => {
    const { database, collection, createIndex } = fakeDatabase();

    const report = await migrateConversionOrderNumberKeysIndex(database, {
      apply: false,
    });

    expect(collection).toHaveBeenCalledWith('conversions');
    expect(report).toEqual({
      indexes: [
        {
          action: 'missing',
          collection: 'conversions',
          name: CONVERSION_ORDER_NUMBER_KEYS_INDEX,
          ready: false,
        },
      ],
      ready: false,
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('apply creates it with its exact options and reads it back', async () => {
    const { database, createIndex } = fakeDatabase();

    const report = await migrateConversionOrderNumberKeysIndex(database, {
      apply: true,
    });

    expect(createIndex).toHaveBeenCalledWith(
      { order_number_keys: 1 },
      { name: 'conversion_order_number_keys_v1' },
    );
    expect(report).toEqual({
      indexes: [
        {
          action: 'created',
          collection: 'conversions',
          name: 'conversion_order_number_keys_v1',
          ready: true,
        },
      ],
      ready: true,
    });
  });

  it('is idempotent: a second run finds it ready and writes nothing', async () => {
    const { database, createIndex } = fakeDatabase([
      { name: '_id_', key: { _id: 1 } },
      asInfo(),
    ]);

    const report = await migrateConversionOrderNumberKeysIndex(database, {
      apply: true,
    });

    expect(report).toEqual({
      indexes: [
        {
          action: 'ready',
          collection: 'conversions',
          name: 'conversion_order_number_keys_v1',
          ready: true,
        },
      ],
      ready: true,
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('reports a same-name index with other options as a conflict and never replaces it', async () => {
    const { database, createIndex } = fakeDatabase([
      {
        name: CONVERSION_ORDER_NUMBER_KEYS_INDEX,
        key: { order_number_keys: 1 },
        unique: true,
      },
    ]);

    const report = await migrateConversionOrderNumberKeysIndex(database, {
      apply: true,
    });

    expect(report.ready).toBe(false);
    expect(report.indexes[0]).toMatchObject({
      name: CONVERSION_ORDER_NUMBER_KEYS_INDEX,
      action: 'conflict',
      ready: false,
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('propagates an unexpected read error instead of reporting ready', async () => {
    const database = {
      collection: () => ({
        createIndex: jest.fn(),
        indexes: () => Promise.reject(new Error('not authorized')),
      }),
    };

    await expect(
      migrateConversionOrderNumberKeysIndex(database, { apply: true }),
    ).rejects.toThrow('not authorized');
  });

  it('is exposed as a dry-run-default CLI', () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command =
      packageJson.scripts['migrate:conversion-order-number-keys-index'];
    expect(command).toContain(
      'scripts/migrate-conversion-order-number-keys-index.ts',
    );
    expect(command).not.toContain('--apply');

    const script = resolve(
      __dirname,
      '../../scripts/migrate-conversion-order-number-keys-index.ts',
    );
    expect(existsSync(script)).toBe(true);
    const source = readFileSync(script, 'utf8');
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain("argument('confirm-target')");
  });
});
