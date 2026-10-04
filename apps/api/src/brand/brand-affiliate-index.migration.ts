/**
 * Controlled index migration for Brand-owned affiliate routing.
 *
 * New priority routes require multiple integrations for one Brand/country,
 * which is incompatible with the historical unique Offer index. The migration
 * never changes catalog records: it audits duplicate identities, replaces only
 * that index, creates the new contracts, and records a readiness receipt.
 */
export const BRAND_AFFILIATE_INDEX_MIGRATION_ID = 'brand-affiliate-indexes-v1';
export const BRAND_AFFILIATE_INDEX_READINESS_COLLECTION =
  'brand_catalog_migrations';

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
};

type IndexCollection = {
  indexes(): Promise<IndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: { name: string; unique?: boolean },
  ): Promise<string>;
  dropIndex(name: string): Promise<void>;
  aggregate(pipeline: Record<string, unknown>[]): {
    toArray(): Promise<Array<{ _id?: unknown; ids?: unknown[] }>>;
  };
  updateOne?(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: { upsert: true },
  ): Promise<unknown>;
};

export type BrandAffiliateIndexDatabase = {
  collection(name: string): IndexCollection;
};

type IndexDefinition = {
  collection: string;
  key: Record<string, number>;
  name: string;
  unique?: boolean;
};

const OFFER_BRAND_COUNTRY_KEY = { brand_id: 1, countries: 1 };
/**
 * The indexes this migration owns. Exported so the code-vs-live index diff
 * (#3044) reads them as a migration table: each entry states its options in
 * full, because the runner below passes its name and `unique` and nothing
 * else.
 */
export const BRAND_AFFILIATE_REQUIRED_INDEXES: readonly IndexDefinition[] = [
  {
    collection: 'offers',
    key: OFFER_BRAND_COUNTRY_KEY,
    name: 'brand_country_lookup',
  },
  {
    collection: 'brand_routes',
    key: { brand_id: 1, country: 1, integration_id: 1 },
    name: 'brand_route_country_integration_unique',
    unique: true,
  },
  {
    collection: 'brand_routes',
    key: { brand_id: 1, country: 1, enabled: 1, priority: 1, createdAt: 1 },
    name: 'brand_route_resolver_priority',
  },
  {
    collection: 'affiliate_product_imports',
    key: { brand_id: 1, integration_id: 1, external_product_id: 1 },
    name: 'affiliate_product_import_external_identity_unique',
    unique: true,
  },
  {
    collection: 'affiliate_product_imports',
    key: { brand_id: 1, status: 1, updatedAt: -1 },
    name: 'affiliate_product_import_brand_status_updated',
  },
];

export type BrandAffiliateIndexConflict = {
  collection: string;
  identity: string;
  ids: string[];
};

function sameDocument(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function exactIndex(index: IndexRow, definition: IndexDefinition): boolean {
  return (
    sameDocument(index.key, definition.key) &&
    Boolean(index.unique) === Boolean(definition.unique) &&
    index.sparse !== true
  );
}

function legacyUniqueOfferCountryIndex(index: IndexRow): boolean {
  return (
    sameDocument(index.key, OFFER_BRAND_COUNTRY_KEY) && index.unique === true
  );
}

async function indexes(collection: IndexCollection): Promise<IndexRow[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    const mongoError = error as { code?: number; codeName?: string };
    if (mongoError.code === 26 || mongoError.codeName === 'NamespaceNotFound') {
      return [];
    }
    throw error;
  }
}

async function uniqueConflicts(
  collection: IndexCollection,
  definition: IndexDefinition,
): Promise<BrandAffiliateIndexConflict[]> {
  if (!definition.unique) return [];
  const fields = Object.keys(definition.key);
  const rows = await collection
    .aggregate([
      {
        $match: Object.fromEntries(
          fields.map((field) => [field, { $exists: true, $ne: null }]),
        ),
      },
      {
        $group: {
          _id: Object.fromEntries(fields.map((field) => [field, `$${field}`])),
          ids: { $addToSet: '$_id' },
        },
      },
      { $match: { 'ids.1': { $exists: true } } },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  return rows.map((row) => ({
    collection: definition.collection,
    identity: JSON.stringify(row._id ?? {}),
    ids: (Array.isArray(row.ids) ? row.ids : []).map(String).sort(),
  }));
}

export async function migrateBrandAffiliateIndexes(
  database: BrandAffiliateIndexDatabase,
  options: { apply: boolean },
) {
  const byCollection = new Map<string, IndexDefinition[]>();
  for (const definition of BRAND_AFFILIATE_REQUIRED_INDEXES) {
    const rows = byCollection.get(definition.collection) ?? [];
    rows.push(definition);
    byCollection.set(definition.collection, rows);
  }

  const current = new Map<string, IndexRow[]>();
  const conflicts: BrandAffiliateIndexConflict[] = [];
  for (const [collectionName, definitions] of byCollection) {
    const collection = database.collection(collectionName);
    current.set(collectionName, await indexes(collection));
    for (const definition of definitions) {
      conflicts.push(...(await uniqueConflicts(collection, definition)));
    }
  }
  if (conflicts.length > 0) {
    if (options.apply) {
      throw new Error(
        `Brand affiliate indexes cannot be applied: ${conflicts.length} duplicate identity conflict(s) require manual review. No records or indexes were changed.`,
      );
    }
    return { applied: false, ready: false, conflicts, actions: ['blocked'] };
  }

  const legacyUnique = (current.get('offers') ?? []).filter(
    legacyUniqueOfferCountryIndex,
  );
  const legacyImportIdentity = (
    current.get('affiliate_product_imports') ?? []
  ).filter(
    (index) =>
      index.name === 'affiliate_product_import_external_identity_unique' &&
      !exactIndex(index, BRAND_AFFILIATE_REQUIRED_INDEXES[3]!),
  );
  const actions: string[] = [];
  if (!options.apply) {
    if (legacyUnique.length > 0)
      actions.push('drop_legacy_offer_brand_country_unique');
    if (legacyImportIdentity.length > 0) {
      actions.push('replace_legacy_affiliate_product_import_identity');
    }
    for (const definition of BRAND_AFFILIATE_REQUIRED_INDEXES) {
      const known = (current.get(definition.collection) ?? []).some((index) =>
        exactIndex(index, definition),
      );
      if (!known) actions.push(`create:${definition.name}`);
    }
    return {
      applied: false,
      ready: actions.length === 0 && legacyUnique.length === 0,
      conflicts,
      actions: actions.length > 0 ? actions : ['ready'],
    };
  }

  for (const index of legacyUnique) {
    if (!index.name) {
      throw new Error(
        'Found an unnamed legacy unique Brand/country index; aborting for manual review.',
      );
    }
    await database.collection('offers').dropIndex(index.name);
    actions.push(`dropped:${index.name}`);
  }
  for (const index of legacyImportIdentity) {
    if (!index.name) {
      throw new Error(
        'Found an unnamed legacy affiliate product identity index; aborting for manual review.',
      );
    }
    await database
      .collection('affiliate_product_imports')
      .dropIndex(index.name);
    actions.push(`dropped:${index.name}`);
  }

  for (const definition of BRAND_AFFILIATE_REQUIRED_INDEXES) {
    const collection = database.collection(definition.collection);
    const known = (await indexes(collection)).some((index) =>
      exactIndex(index, definition),
    );
    if (known) continue;
    await collection.createIndex(definition.key, {
      name: definition.name,
      ...(definition.unique ? { unique: true } : {}),
    });
    const verified = (await indexes(collection)).some((index) =>
      exactIndex(index, definition),
    );
    if (!verified) {
      throw new Error(
        `Index ${definition.name} could not be verified after creation.`,
      );
    }
    actions.push(`created:${definition.name}`);
  }

  const readiness = database.collection(
    BRAND_AFFILIATE_INDEX_READINESS_COLLECTION,
  );
  if (!readiness.updateOne) {
    throw new Error(
      'Migration readiness collection does not support updateOne.',
    );
  }
  await readiness.updateOne(
    { _id: BRAND_AFFILIATE_INDEX_MIGRATION_ID },
    {
      $set: {
        ready: true,
        applied_at: new Date(),
        migration_id: BRAND_AFFILIATE_INDEX_MIGRATION_ID,
      },
    },
    { upsert: true },
  );
  return { applied: true, ready: true, conflicts, actions };
}

export function formatBrandAffiliateIndexConflicts(
  conflicts: BrandAffiliateIndexConflict[],
): string {
  return conflicts
    .map(
      (conflict) =>
        `  collection=${conflict.collection} identity=${conflict.identity} ids=${conflict.ids.join(', ')}`,
    )
    .join('\n');
}
