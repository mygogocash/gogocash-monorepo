import { isDeepStrictEqual } from 'node:util';
import mongoose from 'mongoose';

/**
 * The index `GET /admin/referral-funnel/journeys` reads (#5359).
 *
 * `{ referral_code: 1, converted_at: -1, _id: -1 }`, partial on
 * `{ converted_at: { $exists: true } }`. The read matches one invite under
 * one or two `referral_code` values, ranges on `converted_at`, sorts
 * `{ converted_at: -1, _id: -1 }` and stops at a bound. Each part of the key
 * has a job (checked with `explain` on MongoDB 8.3.7): `referral_code` is the
 * equality prefix, `converted_at` is the range and the sort, and `_id` is the
 * sort's tiebreak. Leave `_id` off and the plan adds a blocking SORT that
 * reads every joined row in the window, whatever the bound.
 *
 * The partial keeps strangers out of the index: a visit gains `converted_at`
 * once, at sign-in, and every other visit would only add write and memory
 * cost. `$ne: null` cannot be a partial predicate (the server refuses the
 * index), and the range is on `converted_at`, so that is the field it is
 * partial on. `$gte` already implies `$exists`, so the read returns the same
 * rows with or without the `$exists: true` it repeats beside it; the repeat
 * keeps the hint from resting on the planner inferring one from the other.
 *
 * Not declared on `ReferralVisitSchema`, whose autoIndex is on, because a
 * deploy never builds a new index: this migration is the only path that
 * creates it. Until it exists the journey search answers 503
 * `INVITE_CODE_JOURNEYS_INDEX_NOT_READY`. It never hints a missing index and
 * never walks every visit for the code on `referral_visit_code_last_seen`.
 *
 * Additive only: it never drops `referral_visit_code_last_seen` or any
 * other index. The same name, or the same key in the same order with a
 * different partial, is a conflict for a reviewed repair.
 *
 *   npm run migrate:referral-visit-converted-index -w gogocash-api
 *   npm run migrate:referral-visit-converted-index -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 */
export const REFERRAL_VISITS_COLLECTION = 'referralvisits';

export const REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX =
  'referral_visit_code_converted_at';

export const REFERRAL_VISIT_CODE_CONVERTED_AT_KEY = {
  referral_code: 1,
  converted_at: -1,
  _id: -1,
} as const;

export const REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL = {
  converted_at: { $exists: true },
} as const;

/** The journey read's order: the index's own order after `referral_code`. */
export const INVITE_CODE_JOURNEY_VISIT_SORT = {
  converted_at: -1,
  _id: -1,
} as const;

/**
 * The journey read's filter: the invite's `referral_code` values, a stored
 * member, and a conversion inside the window. `$exists` beside `$gte` matches
 * the same rows as `$gte` alone.
 */
export function inviteCodeJourneyVisitFilter(
  values: readonly string[],
  since: Date,
): {
  referral_code: { $in: string[] };
  converted_user_id: { $ne: null };
  converted_at: { $gte: Date; $exists: true };
} {
  return {
    referral_code: mongoose.trusted({ $in: [...values] }),
    converted_user_id: mongoose.trusted({ $ne: null }),
    converted_at: mongoose.trusted({ $gte: since, $exists: true }),
  };
}

export type ReferralVisitIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

/** The same fields in the same order. Object equality ignores key order. */
function sameEntries(
  actual: Record<string, unknown> | undefined,
  required: Readonly<Record<string, unknown>>,
): boolean {
  return isDeepStrictEqual(
    Object.entries(actual ?? {}),
    Object.entries(required),
  );
}

/**
 * The hinted name, the key in order, and this partial. Anything that
 * narrows or hides the index is not the one the read hints.
 */
function referralVisitConvertedIndexMatches(
  index: ReferralVisitIndexInfo,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX &&
    sameEntries(index.key, REFERRAL_VISIT_CODE_CONVERTED_AT_KEY) &&
    sameEntries(
      index.partialFilterExpression,
      REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL,
    ) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}

export type ReferralVisitIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: {
      name: string;
      partialFilterExpression: typeof REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL;
    },
  ): Promise<unknown>;
  indexes(): Promise<ReferralVisitIndexInfo[]>;
};

export type ReferralVisitConvertedIndexDatabase = {
  collection(name: string): ReferralVisitIndexCollection;
};

export type ReferralVisitConvertedIndexRow = {
  action: 'conflict' | 'created' | 'missing' | 'ready';
  collection: string;
  name: string;
  ready: boolean;
};

function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

async function collectionIndexes(
  collection: Pick<ReferralVisitIndexCollection, 'indexes'>,
): Promise<ReferralVisitIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

function clashes(index: ReferralVisitIndexInfo): boolean {
  return (
    index.name === REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX ||
    sameEntries(index.key, REFERRAL_VISIT_CODE_CONVERTED_AT_KEY)
  );
}

/**
 * Dry run by default: reports `missing` or `conflict` without writing.
 * Apply creates the index only when that name and key are both absent,
 * then reads it back before calling it ready.
 */
export async function migrateReferralVisitConvertedIndex(
  database: ReferralVisitConvertedIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: ReferralVisitConvertedIndexRow[]; ready: boolean }> {
  const collection = database.collection(REFERRAL_VISITS_COLLECTION);
  const row = (
    action: ReferralVisitConvertedIndexRow['action'],
    ready: boolean,
  ): ReferralVisitConvertedIndexRow => ({
    action,
    collection: REFERRAL_VISITS_COLLECTION,
    name: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
    ready,
  });
  const indexes = await collectionIndexes(collection);
  if (indexes.some((index) => referralVisitConvertedIndexMatches(index))) {
    return { indexes: [row('ready', true)], ready: true };
  }
  if (indexes.some((index) => clashes(index))) {
    return { indexes: [row('conflict', false)], ready: false };
  }
  if (!options.apply) {
    return { indexes: [row('missing', false)], ready: false };
  }
  await collection.createIndex(
    { ...REFERRAL_VISIT_CODE_CONVERTED_AT_KEY },
    {
      name: REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX,
      partialFilterExpression: {
        ...REFERRAL_VISIT_CODE_CONVERTED_AT_PARTIAL,
      },
    },
  );
  const verified = (await collectionIndexes(collection)).some((index) =>
    referralVisitConvertedIndexMatches(index),
  );
  if (!verified) {
    throw new Error(
      `Index ${REFERRAL_VISIT_CODE_CONVERTED_AT_INDEX} on ${REFERRAL_VISITS_COLLECTION} could not be verified after creation.`,
    );
  }
  return { indexes: [row('created', true)], ready: true };
}

/**
 * True only when the hinted index is present. A collection that does not
 * exist yet is not ready. Any other index-list error is rethrown.
 */
export async function referralVisitConvertedIndexReady(collection: {
  indexes(): Promise<ReferralVisitIndexInfo[]>;
}): Promise<boolean> {
  const indexes = await collectionIndexes(collection);
  return indexes.some((index) => referralVisitConvertedIndexMatches(index));
}
