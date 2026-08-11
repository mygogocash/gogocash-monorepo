/**
 * Controlled rollout of the non-unique identity index shared by three
 * money-path lookups (#1466). The index deliberately does not alter any
 * attribution predicate: it only makes their common owner/offer/merchant
 * prefix available to Mongo's planner.
 *
 * `DeeplinkSchema` has `autoIndex: false`, so declaring this index there is
 * inert for deployed collections. This migration is the sole controlled path
 * for existing production data.
 */
export const DEEPLINK_OWNER_OFFER_MERCHANT_INDEX = {
  collection: 'deeplinks',
  name: 'deeplink_owner_offer_merchant_v1',
  key: { user_id: 1, offer_id: 1, merchant_id: 1 },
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

type DeeplinkIdentityIndexCollection = {
  indexes(): Promise<IndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: { name: string },
  ): Promise<string>;
};

export type DeeplinkIdentityIndexDatabase = {
  collection(name: string): DeeplinkIdentityIndexCollection;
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

type DeeplinkIdentityIndexAction =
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
 * substitute for this plain, non-unique identity index.
 */
function isExpectedIndex(index: IndexRow): boolean {
  return (
    index.name === DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name &&
    sameKey(index.key, DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.key) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.partialFilterExpression === undefined &&
    index.expireAfterSeconds === undefined &&
    index.collation === undefined
  );
}

async function collectionIndexes(collection: DeeplinkIdentityIndexCollection) {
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
  database: DeeplinkIdentityIndexDatabase,
): Promise<boolean> {
  const rows = await database
    .listCollections(
      { name: DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.collection },
      { nameOnly: false },
    )
    .toArray();
  const collation = rows[0]?.options?.collation;
  return collation !== undefined && collation.locale !== 'simple';
}

export async function migrateDeeplinkOwnerOfferMerchantIndex(
  database: DeeplinkIdentityIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(
    DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.collection,
  );
  const indexes = await collectionIndexes(collection);
  const named = indexes.find(
    (index) => index.name === DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name,
  );

  const report = (action: DeeplinkIdentityIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    index: {
      collection: DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.collection,
      name: DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name,
      ready,
      action,
    },
  });

  if (named && isExpectedIndex(named)) return report('ready', true);

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name} already exists on ${DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.collection} with a different definition. Do not drop or replace it during this migration; resolve the conflict in a reviewed production window.`,
    );
  }

  // Indexes inherit the collection's default collation when createIndex omits
  // one. That would leave a forbidden named-but-collated index and make the
  // post-create verifier fail only after mutation. Detect it first and require
  // a separately reviewed collection/index plan instead.
  if (await collectionHasNonSimpleDefaultCollation(database)) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name}: ${DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.collection} has a non-simple default collation that the index would inherit. No index was created; resolve this in a reviewed production window.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.key, {
      name: DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name,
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
      `Index ${DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.name} on ${DEEPLINK_OWNER_OFFER_MERCHANT_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
