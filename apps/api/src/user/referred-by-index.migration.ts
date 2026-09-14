/**
 * Read index for "who was invited, and by whom" (#2713).
 *
 * Five reads filter `users.referred_by` and every one of them scans the whole
 * collection today:
 *
 *   admin/referrals/referrals.service.ts  findAll       `$exists` + `$nin`
 *   admin/referrals/referrals.service.ts  friendTotals  equality
 *   admin/referrals/referrals.service.ts  getInsights   `$exists` + `$nin`
 *   admin/credit-scores/credit-scores.service.ts        equality
 *   point/point.service.ts                              equality
 *
 * The last one is customer-facing, not an admin screen, which is why the key is
 * `referred_by` alone. The three admin reads also pin `market`, so a compound
 * `{ market: 1, referred_by: 1 }` would serve them slightly better — and would
 * leave the customer read, which has no `market` clause, scanning.
 *
 * DELIBERATELY NOT DECLARED ON `UserSchema`. That schema is `@Schema({
 * timestamps: true })` with `autoIndex` left on, so a declaration would build
 * this against the live collection during a deploy with no operator holding the
 * switch. Migration-only is the same shape `dashboard-index.migration.ts` uses
 * for its non-unique read indexes on this collection.
 */
export const REFERRED_BY_INDEX = {
  collection: 'users',
  name: 'referral_user_referred_by_v1',
  key: { referred_by: 1 },
  /**
   * Bare `$exists: true`, NOT the `{ $type: 'string', $gt: '' }` filter this
   * repo's unique indexes on `users` use.
   *
   * MongoDB only uses a partial index when the query predicate contains the
   * filter expression or a subset of it. `findAll` and `getInsights` filter
   * `{ $exists: true, $nin: [null, ''] }`, which contains `$exists: true`
   * literally but does not imply `$type: 'string'` — a number would satisfy the
   * `$nin` and fail the `$type`. Under the stricter filter those two reads
   * would keep scanning while the index sat there looking correct.
   *
   * The filter still keeps the index off the majority of members: registration
   * omits the field entirely for anyone who arrived without an inviter
   * (`account-registration.service.ts` writes `referred_by: undefined`), so
   * they are absent rather than null and fall outside `$exists`.
   */
  partialFilterExpression: { referred_by: { $exists: true } },
} as const;

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  hidden?: boolean;
  sparse?: boolean;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type ReferredByIndexCollection = {
  indexes(): Promise<IndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: {
      name: string;
      partialFilterExpression: Record<string, unknown>;
    },
  ): Promise<string>;
};

export type ReferredByIndexDatabase = {
  collection(name: string): ReferredByIndexCollection;
};

type ReferredByIndexAction = 'ready' | 'missing' | 'created' | 'conflict';

function sameDocument(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual ?? null) === JSON.stringify(expected);
}

/**
 * Whether an existing index actually serves the five reads.
 *
 * The partial filter must match exactly rather than merely be present: an index
 * over a narrower population cannot answer a query over a wider one, so a
 * `$type`/`$gt` variant is a different index wearing the same key and must not
 * be mistaken for this one. `unique` is rejected because many members share one
 * inviter — such an index could not exist here, and if it somehow did, treating
 * it as ready would hide a corrupt catalog.
 */
function servesReferralReads(index: IndexRow): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation.locale === 'simple';
  return (
    sameDocument(index.key, REFERRED_BY_INDEX.key) &&
    sameDocument(
      index.partialFilterExpression,
      REFERRED_BY_INDEX.partialFilterExpression,
    ) &&
    index.hidden !== true &&
    index.sparse !== true &&
    index.unique !== true &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}

async function collectionIndexes(
  collection: ReferredByIndexCollection,
): Promise<IndexRow[]> {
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

/**
 * Idempotent rollout of {@link REFERRED_BY_INDEX}. Performs no backfill, reads
 * no documents, and touches no other index on the collection — `users` carries
 * unique identity indexes whose loss would be a security event, so this stays
 * strictly additive.
 */
export async function migrateReferredByIndex(
  database: ReferredByIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(REFERRED_BY_INDEX.collection);
  const indexes = await collectionIndexes(collection);
  const existing = indexes.find(servesReferralReads);
  const named = indexes.find((index) => index.name === REFERRED_BY_INDEX.name);

  const report = (action: ReferredByIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    index: {
      collection: REFERRED_BY_INDEX.collection,
      name: REFERRED_BY_INDEX.name,
      ready,
      action,
    },
  });

  if (existing) return report('ready', true);

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${REFERRED_BY_INDEX.name} already exists on ${REFERRED_BY_INDEX.collection} with different options; review it in a change window before applying.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(REFERRED_BY_INDEX.key, {
      name: REFERRED_BY_INDEX.name,
      partialFilterExpression: REFERRED_BY_INDEX.partialFilterExpression,
    });
  } catch (error) {
    // A concurrent, identical runner may win the create race. Re-read below and
    // accept only an index that serves the reads; every other failure rethrows.
    createError = error;
  }

  const verified = (await collectionIndexes(collection)).find(
    servesReferralReads,
  );
  if (!verified) {
    if (createError) throw createError;
    throw new Error(
      `Index ${REFERRED_BY_INDEX.name} on ${REFERRED_BY_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
