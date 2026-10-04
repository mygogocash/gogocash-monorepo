import {
  BRAND_AFFILIATE_INDEX_MIGRATION_ID,
  BRAND_AFFILIATE_INDEX_READINESS_COLLECTION,
  BRAND_AFFILIATE_REQUIRED_INDEXES,
  migrateBrandAffiliateIndexes,
} from './brand-affiliate-index.migration';

type IndexRow = {
  name: string;
  key: Record<string, number>;
  unique?: boolean;
};

describe('Brand affiliate index migration', () => {
  function fixture(options?: {
    offers?: IndexRow[];
    routeConflicts?: Array<{ _id: unknown; ids: unknown[] }>;
    importConflicts?: Array<{ _id: unknown; ids: unknown[] }>;
  }) {
    const stores = new Map<string, IndexRow[]>([
      [
        'offers',
        options?.offers ?? [
          {
            name: 'brand_id_1_countries_1',
            key: { brand_id: 1, countries: 1 },
            unique: true,
          },
        ],
      ],
      ['brand_routes', []],
      ['affiliate_product_imports', []],
      [BRAND_AFFILIATE_INDEX_READINESS_COLLECTION, []],
    ]);
    const updates: unknown[] = [];
    const collections = new Map<string, ReturnType<typeof collection>>();

    function collection(name: string) {
      const rows = stores.get(name) ?? [];
      const conflictRows =
        name === 'brand_routes'
          ? (options?.routeConflicts ?? [])
          : name === 'affiliate_product_imports'
            ? (options?.importConflicts ?? [])
            : [];
      return {
        indexes: jest.fn(async () => rows),
        createIndex: jest.fn(async (key, indexOptions) => {
          rows.push({ key, ...indexOptions });
          return indexOptions.name;
        }),
        dropIndex: jest.fn(async (indexName: string) => {
          const index = rows.findIndex((row) => row.name === indexName);
          if (index >= 0) rows.splice(index, 1);
        }),
        aggregate: jest.fn(() => ({ toArray: async () => conflictRows })),
        updateOne: jest.fn(async (...args: unknown[]) => {
          updates.push(args);
          return { acknowledged: true };
        }),
      };
    }

    const database = {
      collection: jest.fn((name: string) => {
        const existing = collections.get(name);
        if (existing) return existing;
        const created = collection(name);
        collections.set(name, created);
        return created;
      }),
    };
    return { database, collections, updates };
  }

  it('dry-runs the old unique-index replacement without mutation', async () => {
    const { database, collections, updates } = fixture();

    const report = await migrateBrandAffiliateIndexes(database as never, {
      apply: false,
    });

    expect(report).toMatchObject({ applied: false, ready: false });
    expect(report.actions).toContain('drop_legacy_offer_brand_country_unique');
    expect(collections.get('offers')!.dropIndex).not.toHaveBeenCalled();
    expect(updates).toEqual([]);
  });

  it('replaces only the legacy unique Offer index, verifies new indexes, and records readiness', async () => {
    const { database, collections, updates } = fixture();

    const report = await migrateBrandAffiliateIndexes(database as never, {
      apply: true,
    });

    expect(report).toMatchObject({ applied: true, ready: true, conflicts: [] });
    expect(collections.get('offers')!.dropIndex).toHaveBeenCalledWith(
      'brand_id_1_countries_1',
    );
    expect(collections.get('offers')!.createIndex).toHaveBeenCalledWith(
      { brand_id: 1, countries: 1 },
      { name: 'brand_country_lookup' },
    );
    expect(updates[0]).toEqual([
      { _id: BRAND_AFFILIATE_INDEX_MIGRATION_ID },
      expect.objectContaining({
        $set: expect.objectContaining({ ready: true }),
      }),
      { upsert: true },
    ]);
  });

  it('creates each owned index with only its name and, when unique, unique: true', async () => {
    const { database, collections } = fixture({ offers: [] });

    await migrateBrandAffiliateIndexes(database as never, { apply: true });

    const created = [
      'offers',
      'brand_routes',
      'affiliate_product_imports',
    ].flatMap((name) =>
      collections
        .get(name)!
        .createIndex.mock.calls.map(([key, indexOptions]) => [
          name,
          key,
          indexOptions,
        ]),
    );
    expect(created).toEqual([
      [
        'offers',
        { brand_id: 1, countries: 1 },
        { name: 'brand_country_lookup' },
      ],
      [
        'brand_routes',
        { brand_id: 1, country: 1, integration_id: 1 },
        { name: 'brand_route_country_integration_unique', unique: true },
      ],
      [
        'brand_routes',
        { brand_id: 1, country: 1, enabled: 1, priority: 1, createdAt: 1 },
        { name: 'brand_route_resolver_priority' },
      ],
      [
        'affiliate_product_imports',
        { brand_id: 1, integration_id: 1, external_product_id: 1 },
        {
          name: 'affiliate_product_import_external_identity_unique',
          unique: true,
        },
      ],
      [
        'affiliate_product_imports',
        { brand_id: 1, status: 1, updatedAt: -1 },
        { name: 'affiliate_product_import_brand_status_updated' },
      ],
    ]);
    // The exported table is what the index diff reads, so it must be exactly
    // what apply builds.
    expect(created).toEqual(
      BRAND_AFFILIATE_REQUIRED_INDEXES.map((definition) => [
        definition.collection,
        definition.key,
        {
          name: definition.name,
          ...(definition.unique ? { unique: true } : {}),
        },
      ]),
    );
  });

  it('blocks apply on duplicate route identities without dropping any index', async () => {
    const { database, collections } = fixture({
      routeConflicts: [
        { _id: { brand_id: 'b', country: 'TH' }, ids: ['1', '2'] },
      ],
    });

    await expect(
      migrateBrandAffiliateIndexes(database as never, { apply: true }),
    ).rejects.toThrow(/duplicate identity conflict/i);
    expect(collections.get('offers')!.dropIndex).not.toHaveBeenCalled();
  });

  it('replaces the previous two-field product-import identity index under the same owned name', async () => {
    const { database } = fixture();
    const imports = database.collection(
      'affiliate_product_imports',
    ) as ReturnType<typeof database.collection>;
    const indexRows = await imports.indexes();
    indexRows.push({
      name: 'affiliate_product_import_external_identity_unique',
      key: { integration_id: 1, external_product_id: 1 },
      unique: true,
    });

    const report = await migrateBrandAffiliateIndexes(database as never, {
      apply: true,
    });

    expect(report.ready).toBe(true);
    expect(imports.dropIndex).toHaveBeenCalledWith(
      'affiliate_product_import_external_identity_unique',
    );
    expect(imports.createIndex).toHaveBeenCalledWith(
      { brand_id: 1, integration_id: 1, external_product_id: 1 },
      {
        name: 'affiliate_product_import_external_identity_unique',
        unique: true,
      },
    );
  });
});
