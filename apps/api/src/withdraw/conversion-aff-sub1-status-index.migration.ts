/**
 * Controlled rollout of the `conversions` compound read index
 * `(aff_sub1, conversion_status)`.
 *
 * The wallet reads (`POST /withdraw/check`, `POST /withdraw/list-check` and
 * their admin twins) match a member's conversions with
 * `$or: [{ user_id }, { aff_sub1 }]` (`conversion-user-id.util.ts`). MongoDB
 * plans an `$or` from indexes only when EVERY branch has one, and production
 * has no index starting with `aff_sub1` (docs/mongo-index-baseline.md), so each
 * wallet read scans the whole collection. This index gives the legacy branch
 * its own seek: an exact `aff_sub1` prefix, then the approved-status `$in`.
 *
 * `ConversionSchema` has `autoIndex: false`, so declaring the index there is
 * inert for deployed collections. This migration is the sole controlled path
 * for existing production data.
 *
 * Additive-only: this module can only CREATE the compound. Its collection
 * contract deliberately exposes no drop method.
 *
 * The index name is the Mongoose default for the schema declaration
 * (`aff_sub1_1_conversion_status_1`), so an environment where the declaration
 * ever auto-built the index reads `ready` here instead of failing with a
 * same-key/different-name IndexOptionsConflict.
 */
const CONVERSION_AFF_SUB1_STATUS_INDEX = {
  collection: 'conversions',
  name: 'aff_sub1_1_conversion_status_1',
  key: { aff_sub1: 1, conversion_status: 1 },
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

type ConversionAffSub1StatusIndexCollection = {
  indexes(): Promise<IndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: { name: string },
  ): Promise<string>;
};

export type ConversionAffSub1StatusIndexDatabase = {
  collection(name: string): ConversionAffSub1StatusIndexCollection;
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

type ConversionAffSub1StatusIndexAction =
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
    index.name === CONVERSION_AFF_SUB1_STATUS_INDEX.name &&
    sameKey(index.key, CONVERSION_AFF_SUB1_STATUS_INDEX.key) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.partialFilterExpression === undefined &&
    index.expireAfterSeconds === undefined &&
    index.collation === undefined
  );
}

async function collectionIndexes(
  collection: ConversionAffSub1StatusIndexCollection,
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
  database: ConversionAffSub1StatusIndexDatabase,
): Promise<boolean> {
  const rows = await database
    .listCollections(
      { name: CONVERSION_AFF_SUB1_STATUS_INDEX.collection },
      { nameOnly: false },
    )
    .toArray();
  const collation = rows[0]?.options?.collation;
  return collation !== undefined && collation.locale !== 'simple';
}

export async function migrateConversionAffSub1StatusIndex(
  database: ConversionAffSub1StatusIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(
    CONVERSION_AFF_SUB1_STATUS_INDEX.collection,
  );
  const indexes = await collectionIndexes(collection);
  const named = indexes.find(
    (index) => index.name === CONVERSION_AFF_SUB1_STATUS_INDEX.name,
  );

  const report = (
    action: ConversionAffSub1StatusIndexAction,
    ready: boolean,
  ) => ({
    applied: options.apply,
    ready,
    index: {
      collection: CONVERSION_AFF_SUB1_STATUS_INDEX.collection,
      name: CONVERSION_AFF_SUB1_STATUS_INDEX.name,
      ready,
      action,
    },
  });

  if (named && isExpectedIndex(named)) return report('ready', true);

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${CONVERSION_AFF_SUB1_STATUS_INDEX.name} already exists on ${CONVERSION_AFF_SUB1_STATUS_INDEX.collection} with a different definition. Do not drop or replace it during this migration; resolve the conflict in a reviewed production window.`,
    );
  }

  // Indexes inherit the collection's default collation when createIndex omits
  // one. That would leave a forbidden named-but-collated index and make the
  // post-create verifier fail only after mutation. Detect it first and require
  // a separately reviewed collection/index plan instead.
  if (await collectionHasNonSimpleDefaultCollation(database)) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${CONVERSION_AFF_SUB1_STATUS_INDEX.name}: ${CONVERSION_AFF_SUB1_STATUS_INDEX.collection} has a non-simple default collation that the index would inherit. No index was created; resolve this in a reviewed production window.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(CONVERSION_AFF_SUB1_STATUS_INDEX.key, {
      name: CONVERSION_AFF_SUB1_STATUS_INDEX.name,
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
      `Index ${CONVERSION_AFF_SUB1_STATUS_INDEX.name} on ${CONVERSION_AFF_SUB1_STATUS_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
