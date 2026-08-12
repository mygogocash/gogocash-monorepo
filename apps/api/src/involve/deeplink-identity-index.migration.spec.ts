import { migrateDeeplinkOwnerOfferMerchantIndex } from './deeplink-identity-index.migration';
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
  name: 'deeplink_owner_offer_merchant_v1',
  key: { user_id: 1, offer_id: 1, merchant_id: 1 },
};

describe('deeplink owner/offer/merchant index migration', () => {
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
      toArray: async () => [{ name: 'deeplinks', options: collectionOptions }],
    }));
    return {
      database: {
        collection: jest.fn(() => collection),
        listCollections,
      },
      createIndex,
      listCollections,
    };
  }

  it('reports a missing index in dry-run without changing the collection', async () => {
    const { database, createIndex } = fixture();

    await expect(
      migrateDeeplinkOwnerOfferMerchantIndex(database as never, {
        apply: false,
      }),
    ).resolves.toEqual({
      applied: false,
      ready: false,
      index: {
        collection: 'deeplinks',
        name: 'deeplink_owner_offer_merchant_v1',
        ready: false,
        action: 'missing',
      },
    });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('creates the exact named non-unique, non-partial index and verifies it', async () => {
    const { database, createIndex } = fixture();

    const report = await migrateDeeplinkOwnerOfferMerchantIndex(
      database as never,
      { apply: true },
    );

    expect(createIndex).toHaveBeenCalledWith(
      { user_id: 1, offer_id: 1, merchant_id: 1 },
      { name: 'deeplink_owner_offer_merchant_v1' },
    );
    expect(report.index).toEqual({
      collection: 'deeplinks',
      name: 'deeplink_owner_offer_merchant_v1',
      ready: true,
      action: 'created',
    });
  });

  it('is idempotent when the exact named definition is already ready', async () => {
    const { database, createIndex } = fixture([
      { name: '_id_', key: { _id: 1 } },
      READY_INDEX,
    ]);

    await expect(
      migrateDeeplinkOwnerOfferMerchantIndex(database as never, {
        apply: true,
      }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'ready' } });
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('blocks before create when the collection would impose a non-simple default collation', async () => {
    const { database, createIndex, listCollections } = fixture(undefined, {
      collation: { locale: 'th', strength: 1 },
    });

    await expect(
      migrateDeeplinkOwnerOfferMerchantIndex(database as never, {
        apply: false,
      }),
    ).resolves.toMatchObject({
      applied: false,
      ready: false,
      index: { action: 'blocked' },
    });
    await expect(
      migrateDeeplinkOwnerOfferMerchantIndex(database as never, {
        apply: true,
      }),
    ).rejects.toThrow(/non-simple default collation/i);

    expect(listCollections).toHaveBeenCalledWith(
      { name: 'deeplinks' },
      { nameOnly: false },
    );
    expect(createIndex).not.toHaveBeenCalled();
  });

  it('allows the binary simple collection default', async () => {
    const { database, createIndex } = fixture(undefined, {
      collation: { locale: 'simple' },
    });

    await expect(
      migrateDeeplinkOwnerOfferMerchantIndex(database as never, {
        apply: true,
      }),
    ).resolves.toMatchObject({ ready: true, index: { action: 'created' } });
    expect(createIndex).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...READY_INDEX, key: { user_id: 1, merchant_id: 1, offer_id: 1 } },
    { ...READY_INDEX, unique: true },
    { ...READY_INDEX, sparse: true },
    { ...READY_INDEX, hidden: true },
    { ...READY_INDEX, partialFilterExpression: { source: 'involve' } },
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
        migrateDeeplinkOwnerOfferMerchantIndex(database as never, {
          apply: false,
        }),
      ).resolves.toMatchObject({ ready: false, index: { action: 'conflict' } });
      await expect(
        migrateDeeplinkOwnerOfferMerchantIndex(database as never, {
          apply: true,
        }),
      ).rejects.toThrow(/different definition/i);
      expect(createIndex).not.toHaveBeenCalled();
    },
  );

  it('is declared inertly on the schema and exposed through a dry-run-default CLI', () => {
    const schema = readFileSync(
      resolve(__dirname, 'schemas/deeplink.schema.ts'),
      'utf8',
    );
    expect(schema).toContain('DEEPLINK_OWNER_OFFER_MERCHANT_INDEX');
    expect(schema).toContain('autoIndex: false');

    const packageJson = JSON.parse(
      readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
    ) as {
      scripts: Record<string, string>;
    };
    expect(
      packageJson.scripts['migrate:deeplink-owner-offer-merchant-index'],
    ).toContain('scripts/migrate-deeplink-owner-offer-merchant-index.ts');
    expect(
      packageJson.scripts['migrate:deeplink-owner-offer-merchant-index'],
    ).not.toContain('--apply');
    const script = resolve(
      __dirname,
      '../../scripts/migrate-deeplink-owner-offer-merchant-index.ts',
    );
    expect(existsSync(script)).toBe(true);
    const source = readFileSync(script, 'utf8');
    expect(source).toContain("process.argv.includes('--apply')");
    expect(source).toContain("argument('confirm-target')");
    expect(source).toContain(
      "process.argv.includes('--confirm-rollback-plan')",
    );
    expect(source).toContain("report.index.action === 'blocked'");
  });
});
