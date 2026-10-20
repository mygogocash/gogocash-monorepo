import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  SHOP_LINK_COLLECTION,
  SHOP_LINK_KEY_INDEX,
  ShopLinkSchema,
} from './schemas/shop-link.schema';
import {
  SHOP_LINK_REQUIRED_INDEXES,
  migrateShopLinkIndexes,
  shopLinkIndexMatches,
  shopLinkUniqueIndexesReady,
  type ShopLinkIndexInfo,
} from './shop-link-index.migration';

/** An in-memory collection that behaves like the driver for these calls. */
function fakeDatabase(initial: ShopLinkIndexInfo[] | 'missing' = 'missing') {
  let indexes: ShopLinkIndexInfo[] | null =
    initial === 'missing' ? null : [...initial];
  const createIndex = jest.fn(
    (key: Record<string, 1 | -1>, options: Record<string, unknown>) => {
      indexes = [...(indexes ?? [{ name: '_id_', key: { _id: 1 } }])];
      indexes.push({ key, ...options } as ShopLinkIndexInfo);
      return Promise.resolve(options.name);
    },
  );
  const handle = {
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
  };
  const collection = jest.fn(() => handle);
  return { database: { collection }, collection, createIndex, handle };
}

const asInfo = (
  required: (typeof SHOP_LINK_REQUIRED_INDEXES)[number],
): ShopLinkIndexInfo => ({
  name: required.name,
  key: { ...required.key },
  ...(required.unique ? { unique: true } : {}),
  ...(required.partialFilterExpression
    ? { partialFilterExpression: { ...required.partialFilterExpression } }
    : {}),
});

describe('shop_links index contract (#2835)', () => {
  it('matches every index the schema declares, name for name', () => {
    const declared = ShopLinkSchema.indexes().map(([key, options]) => ({
      name: options?.name,
      key,
      ...(options?.unique ? { unique: true } : {}),
      ...(options?.partialFilterExpression
        ? { partialFilterExpression: options.partialFilterExpression }
        : {}),
    }));
    expect(declared).toEqual(SHOP_LINK_REQUIRED_INDEXES);
  });

  it('does not accept the shop key index without its unique option', () => {
    const key = SHOP_LINK_REQUIRED_INDEXES.find(
      ({ name }) => name === SHOP_LINK_KEY_INDEX,
    )!;
    expect(shopLinkIndexMatches(asInfo(key), key)).toBe(true);
    const { unique: _dropped, ...plain } = asInfo(key);
    expect(shopLinkIndexMatches(plain, key)).toBe(false);
  });
});

describe('migrateShopLinkIndexes (#2835)', () => {
  it('dry-run on a missing collection reports every index missing and writes nothing', async () => {
    const { database, collection, createIndex } = fakeDatabase();

    const report = await migrateShopLinkIndexes(database, { apply: false });

    expect(collection).toHaveBeenCalledWith(SHOP_LINK_COLLECTION);
    expect(report.ready).toBe(false);
    expect(report.indexes.map(({ name, action }) => [name, action])).toEqual(
      SHOP_LINK_REQUIRED_INDEXES.map(({ name }) => [name, 'missing']),
    );
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('apply creates each index with its exact options and reads it back', async () => {
    const { database, createIndex } = fakeDatabase();

    const report = await migrateShopLinkIndexes(database, { apply: true });

    expect(report.ready).toBe(true);
    expect(report.indexes.every(({ action }) => action === 'created')).toBe(
      true,
    );
    expect(createIndex.mock.calls).toEqual(
      SHOP_LINK_REQUIRED_INDEXES.map((required) => [
        { ...required.key },
        {
          name: required.name,
          ...(required.unique ? { unique: true } : {}),
          ...(required.partialFilterExpression
            ? { partialFilterExpression: required.partialFilterExpression }
            : {}),
        },
      ]),
    );
  });

  it('is idempotent: a second run finds every index ready and writes nothing', async () => {
    const { database, createIndex } = fakeDatabase([
      { name: '_id_', key: { _id: 1 } },
      ...SHOP_LINK_REQUIRED_INDEXES.map(asInfo),
    ]);

    const report = await migrateShopLinkIndexes(database, { apply: true });

    expect(report.ready).toBe(true);
    expect(report.indexes.every(({ action }) => action === 'ready')).toBe(true);
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('reports a same-key index without the unique option as a conflict and never replaces it', async () => {
    const { database, createIndex } = fakeDatabase([
      { name: 'shop_key_1', key: { shop_key: 1 } },
    ]);

    const report = await migrateShopLinkIndexes(database, { apply: true });

    expect(report.ready).toBe(false);
    expect(report.indexes[0]).toMatchObject({
      name: SHOP_LINK_KEY_INDEX,
      action: 'conflict',
      ready: false,
    });
    expect(createIndex).not.toHaveBeenCalledWith(
      { shop_key: 1 },
      expect.anything(),
    );
  });

  it('propagates an unexpected read error instead of reporting ready', async () => {
    const database = {
      collection: () => ({
        createIndex: jest.fn(),
        indexes: () => Promise.reject(new Error('not authorized')),
      }),
    };

    await expect(
      migrateShopLinkIndexes(database, { apply: true }),
    ).rejects.toThrow('not authorized');
  });
});

describe('shopLinkUniqueIndexesReady (#2835)', () => {
  it('is false before the migration ran, including on a missing collection', async () => {
    expect(await shopLinkUniqueIndexesReady(fakeDatabase().handle)).toBe(false);
    expect(
      await shopLinkUniqueIndexesReady(
        fakeDatabase([{ name: '_id_', key: { _id: 1 } }]).handle,
      ),
    ).toBe(false);
  });

  it('is true once every unique index exists with its exact options', async () => {
    const unique = SHOP_LINK_REQUIRED_INDEXES.filter((index) => index.unique);
    expect(unique.length).toBeGreaterThan(0);
    expect(
      await shopLinkUniqueIndexesReady(fakeDatabase(unique.map(asInfo)).handle),
    ).toBe(true);
  });
});

describe('shop_links index rollout wiring (#2835)', () => {
  it('keeps the schema inert and exposes a dry-run-default CLI', () => {
    // An API deploy must never build these indexes; the migration owns them.
    expect(ShopLinkSchema.get('autoIndex')).toBe(false);

    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../../package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const command = packageJson.scripts['migrate:shop-link-indexes'];
    expect(command).toContain('scripts/migrate-shop-link-indexes.ts');
    expect(command).not.toContain('--apply');

    const script = resolve(
      __dirname,
      '../../../scripts/migrate-shop-link-indexes.ts',
    );
    expect(existsSync(script)).toBe(true);
    const source = readFileSync(script, 'utf8');
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain("argument('confirm-target')");
  });
});
