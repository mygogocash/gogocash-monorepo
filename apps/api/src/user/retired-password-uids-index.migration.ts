import mongoose from 'mongoose';
import { isDeepStrictEqual } from 'node:util';

/**
 * #4430: the read index registration needs before it may ask
 * `users.retired_password_uids`.
 *
 * An email change keeps the old address's password login in that list when
 * the same uid is also the account's main or linked Google or Facebook login
 * (`oldPasswordLoginsOf`). Unlinking Google or Facebook later removes only
 * that field, so the uid can be left only in the list, and registration must
 * refuse it there too. Without this index that clause would scan `users` on
 * every registration.
 *
 * DELIBERATELY NOT DECLARED ON `UserSchema`, which is auto-indexed: a
 * declaration would build it during a deploy with no operator holding the
 * switch (same rule as `referred-by-index.migration.ts`). This migration is
 * the only path that creates it. Registration asks the list only while
 * RETIRED_PASSWORD_UIDS_INDEX_READY is exactly `true`, hinted to this index by
 * NAME, so only the exact name counts as ready here.
 */
export const RETIRED_PASSWORD_UIDS_INDEX = {
  collection: 'users',
  name: 'user_retired_password_uids_v1',
  /** Multikey: the field is an array of uids. */
  key: { retired_password_uids: 1 },
  /**
   * Both writers (`replaceVerifiedEmail` and the admin contact save) store
   * only non-empty uid strings through `$addToSet`, so every retired row has
   * a string element and is indexed; the many members without the field are
   * not. The registration filter carries the same `$type: 'string'`, so the
   * planner can use this partial index.
   */
  partialFilterExpression: {
    retired_password_uids: { $type: 'string' },
  },
} as const;

/**
 * Operator attestation that {@link RETIRED_PASSWORD_UIDS_INDEX} exists in
 * this database and the registration lookup runs on it. Set exactly `true`
 * only after `migrate:retired-password-uids-index` reports `ready: true` for
 * the same target.
 */
const RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG =
  'RETIRED_PASSWORD_UIDS_INDEX_READY';

export function isRetiredPasswordUidsIndexReady(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return env[RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG] === 'true';
}

/**
 * The registration lookup's filter: `$eq` with `$type: 'string'`, the shape
 * of `firebaseLoginClauses`. The `$type` is the index's partial filter, which
 * a bare equality does not imply.
 */
export function retiredPasswordUidFilter(firebaseUid: string) {
  return {
    retired_password_uids: mongoose.trusted({
      $eq: firebaseUid,
      $type: 'string' as const,
    }),
  };
}

export type RetiredPasswordUidsIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

/**
 * The exact index only: same name, key and partial filter, the simple
 * collation, and no unique, sparse, hidden or expiry option. The lookup hints
 * it by name, so an equivalent index under another name does not count.
 */
export function retiredPasswordUidsIndexMatches(
  index: RetiredPasswordUidsIndexInfo,
): boolean {
  const required = RETIRED_PASSWORD_UIDS_INDEX;
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === required.name &&
    isDeepStrictEqual(index.key, required.key) &&
    isDeepStrictEqual(
      index.partialFilterExpression,
      required.partialFilterExpression,
    ) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}

export type RetiredPasswordUidsIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: { name: string; partialFilterExpression: Record<string, unknown> },
  ): Promise<unknown>;
  findOne(
    filter: Record<string, unknown>,
    options: { hint: string; projection: { _id: 1 } },
  ): Promise<unknown>;
  indexes(): Promise<RetiredPasswordUidsIndexInfo[]>;
};

export type RetiredPasswordUidsIndexDatabase = {
  collection(name: string): RetiredPasswordUidsIndexCollection;
};

export type RetiredPasswordUidsIndexReport = {
  applied: boolean;
  ready: boolean;
  index: {
    action: 'conflict' | 'created' | 'missing' | 'ready' | 'unusable';
    collection: string;
    name: string;
    ready: boolean;
  };
};

/** No Firebase uid contains `#`, so this matches no index key. */
const PROBE_UID = '#4430-index-probe';

function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

async function collectionIndexes(
  collection: RetiredPasswordUidsIndexCollection,
): Promise<RetiredPasswordUidsIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

/**
 * Runs the registration lookup once, with the filter and hint registration
 * sends and a uid no account holds. It resolves only when the server plans
 * that query on this index, so `ready` is measured in this database.
 */
async function registrationLookupRuns(
  collection: RetiredPasswordUidsIndexCollection,
): Promise<boolean> {
  try {
    await collection.findOne(retiredPasswordUidFilter(PROBE_UID), {
      hint: RETIRED_PASSWORD_UIDS_INDEX.name,
      projection: { _id: 1 },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Dry run by default: reports `missing` or `conflict` without writing. Apply
 * creates the index only when it is absent and no index has its name or key,
 * then reads it back. Either way an existing or new index is `ready` only
 * after the registration lookup runs on it; otherwise it is `unusable`.
 * Additive only: it never drops or replaces an index on `users`.
 */
export async function migrateRetiredPasswordUidsIndex(
  database: RetiredPasswordUidsIndexDatabase,
  options: { apply: boolean },
): Promise<RetiredPasswordUidsIndexReport> {
  const required = RETIRED_PASSWORD_UIDS_INDEX;
  const collection = database.collection(required.collection);
  const report = (
    action: RetiredPasswordUidsIndexReport['index']['action'],
    ready: boolean,
  ): RetiredPasswordUidsIndexReport => ({
    applied: options.apply,
    ready,
    index: {
      action,
      collection: required.collection,
      name: required.name,
      ready,
    },
  });

  const indexes = await collectionIndexes(collection);
  if (indexes.some((index) => retiredPasswordUidsIndexMatches(index))) {
    return (await registrationLookupRuns(collection))
      ? report('ready', true)
      : report('unusable', false);
  }
  const sameNameOrKey = indexes.some(
    (index) =>
      index.name === required.name ||
      isDeepStrictEqual(index.key, required.key),
  );
  if (sameNameOrKey) return report('conflict', false);
  if (!options.apply) return report('missing', false);

  await collection.createIndex(
    { ...required.key },
    {
      name: required.name,
      partialFilterExpression: required.partialFilterExpression,
    },
  );
  const verified = (await collectionIndexes(collection)).some((index) =>
    retiredPasswordUidsIndexMatches(index),
  );
  if (!verified) {
    throw new Error(
      `Index ${required.name} on ${required.collection} could not be verified after creation.`,
    );
  }
  return (await registrationLookupRuns(collection))
    ? report('created', true)
    : report('unusable', false);
}

/**
 * The receipt the migrate CLI prints, and its exit code: 1 unless the index is
 * `ready`, or `missing` on a dry run (nothing to refuse yet).
 */
export function retiredPasswordUidsIndexActivation(
  report: RetiredPasswordUidsIndexReport,
  target: string,
): { readiness_flag: string; instruction: string; exitCode: 0 | 1 } {
  return {
    readiness_flag: RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG,
    instruction: report.ready
      ? `Index verified in ${target}. Set ${RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG}=true on gogocash-api for this target only.`
      : `Not ready: do not set ${RETIRED_PASSWORD_UIDS_INDEX_READY_FLAG}.`,
    exitCode: report.ready || report.index.action === 'missing' ? 0 : 1,
  };
}
