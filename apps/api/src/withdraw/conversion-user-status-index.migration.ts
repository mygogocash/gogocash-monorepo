/**
 * Controlled rollout of the `conversions` compound read index
 * `(user_id, conversion_status)` (growth plan M0). The 2026-08-16 production
 * index attestation proved the schema-declared compound
 * (`conversion.schema.ts`) is ABSENT in production — only the single-field
 * `user_id_1` and `conversion_status_1` indexes exist there.
 *
 * `ConversionSchema` has `autoIndex: false`, so declaring the index there is
 * inert for deployed collections. This migration is the sole controlled path
 * for existing production data.
 *
 * Additive-only: this module can only CREATE the compound. It never drops the
 * single-field `user_id_1` / `conversion_status_1` indexes — they serve other
 * queries — and its collection contract deliberately exposes no drop method.
 *
 * The index name is the Mongoose default for the schema declaration
 * (`user_id_1_conversion_status_1`), so an environment where the declaration
 * ever auto-built the index reads `ready` here instead of failing with a
 * same-key/different-name IndexOptionsConflict.
 */
export const CONVERSION_USER_STATUS_INDEX = {
  collection: 'conversions',
  name: 'user_id_1_conversion_status_1',
  key: { user_id: 1, conversion_status: 1 },
} as const;

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  hidden?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  collation?: Record<string, unknown>;
};

type ConversionUserStatusIndexCollection = {
  indexes(): Promise<IndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: { name: string },
  ): Promise<string>;
};

export type ConversionUserStatusIndexDatabase = {
  collection(name: string): ConversionUserStatusIndexCollection;
  listCollections(
    filter: { name: string },
    options: { nameOnly: false },
  ): {
    toArray(): Promise<
      Array<{
        name?: string;
        options?: { collation?: Record<string, unknown> };
      }>
    >;
  };
};

type ConversionUserStatusIndexAction =
  'ready' | 'missing' | 'created' | 'conflict' | 'blocked';

function sameKey(
  actual: Record<string, number> | undefined,
  expected: Record<string, number>,
): boolean {
  return JSON.stringify(actual ?? {}) === JSON.stringify(expected);
}

/**
 * "Ready" means the operator-visible name and all index semantics are exact.
 * A partial, sparse, hidden, TTL, unique, reordered, or collated index can
 * change availability or planner eligibility, so it must not be accepted as a
 * substitute for this plain, non-unique compound index.
 */
function isExpectedIndex(index: IndexRow): boolean {
  return (
    index.name === CONVERSION_USER_STATUS_INDEX.name &&
    sameKey(index.key, CONVERSION_USER_STATUS_INDEX.key) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.partialFilterExpression === undefined &&
    index.expireAfterSeconds === undefined &&
    index.collation === undefined
  );
}

async function collectionIndexes(
  collection: ConversionUserStatusIndexCollection,
) {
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

async function collectionHasNonSimpleDefaultCollation(
  database: ConversionUserStatusIndexDatabase,
): Promise<boolean> {
  const rows = await database
    .listCollections(
      { name: CONVERSION_USER_STATUS_INDEX.collection },
      { nameOnly: false },
    )
    .toArray();
  const collation = rows[0]?.options?.collation;
  return collation !== undefined && collation.locale !== 'simple';
}

export async function migrateConversionUserStatusIndex(
  database: ConversionUserStatusIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(
    CONVERSION_USER_STATUS_INDEX.collection,
  );
  const indexes = await collectionIndexes(collection);
  const named = indexes.find(
    (index) => index.name === CONVERSION_USER_STATUS_INDEX.name,
  );

  const report = (action: ConversionUserStatusIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    index: {
      collection: CONVERSION_USER_STATUS_INDEX.collection,
      name: CONVERSION_USER_STATUS_INDEX.name,
      ready,
      action,
    },
  });

  if (named && isExpectedIndex(named)) return report('ready', true);

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${CONVERSION_USER_STATUS_INDEX.name} already exists on ${CONVERSION_USER_STATUS_INDEX.collection} with a different definition. Do not drop or replace it during this migration; resolve the conflict in a reviewed production window.`,
    );
  }

  // Indexes inherit the collection's default collation when createIndex omits
  // one. That would leave a forbidden named-but-collated index and make the
  // post-create verifier fail only after mutation. Detect it first and require
  // a separately reviewed collection/index plan instead.
  if (await collectionHasNonSimpleDefaultCollation(database)) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${CONVERSION_USER_STATUS_INDEX.name}: ${CONVERSION_USER_STATUS_INDEX.collection} has a non-simple default collation that the index would inherit. No index was created; resolve this in a reviewed production window.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(CONVERSION_USER_STATUS_INDEX.key, {
      name: CONVERSION_USER_STATUS_INDEX.name,
    });
  } catch (error) {
    // An identical concurrent apply may win. Only a post-create readback of
    // the exact definition is accepted; all other errors remain actionable.
    createError = error;
  }

  const verified = (await collectionIndexes(collection)).find(isExpectedIndex);
  if (!verified) {
    if (createError) throw createError;
    throw new Error(
      `Index ${CONVERSION_USER_STATUS_INDEX.name} on ${CONVERSION_USER_STATUS_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
