import mongoose from 'mongoose';
import { USER_IDENTITY_UNIQUE_INDEX } from './schemas/user-identity.schema';

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type UserIdentityIndexCollection = {
  indexes(): Promise<IndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: {
      name: string;
      unique: true;
      partialFilterExpression: Record<string, unknown>;
    },
  ): Promise<string>;
  aggregate(pipeline: Record<string, unknown>[]): {
    toArray(): Promise<
      Array<{
        _id?: { provider?: unknown; external_user_id?: unknown };
        identityIds?: unknown[];
        userIds?: unknown[];
      }>
    >;
  };
};

export type UserIdentityIndexDatabase = {
  collection(name: string): UserIdentityIndexCollection;
};

type UserIdentityIndexAction =
  'ready' | 'missing' | 'created' | 'conflict' | 'blocked';

export type UserIdentityConflict = {
  provider: string;
  externalUserId: string;
  identityIds: string[];
  userIds: string[];
};

function sameDocument(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual ?? null) === JSON.stringify(expected);
}

function enforcesIdentity(index: IndexRow): boolean {
  return (
    sameDocument(index.key, USER_IDENTITY_UNIQUE_INDEX.key) &&
    index.unique === true &&
    sameDocument(
      index.partialFilterExpression,
      USER_IDENTITY_UNIQUE_INDEX.partialFilterExpression,
    ) &&
    index.sparse !== true &&
    index.expireAfterSeconds === undefined &&
    (index.collation === undefined || index.collation.locale === 'simple')
  );
}

async function collectionIndexes(
  collection: UserIdentityIndexCollection,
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

export async function findUserIdentityConflicts(
  database: UserIdentityIndexDatabase,
): Promise<UserIdentityConflict[]> {
  const rows = await database
    .collection(USER_IDENTITY_UNIQUE_INDEX.collection)
    .aggregate([
      { $match: USER_IDENTITY_UNIQUE_INDEX.partialFilterExpression },
      {
        $group: {
          _id: {
            provider: '$provider',
            external_user_id: '$external_user_id',
          },
          identityIds: mongoose.trusted({ $addToSet: '$_id' }),
          userIds: mongoose.trusted({ $addToSet: '$user_id' }),
        },
      },
      { $match: { 'identityIds.1': mongoose.trusted({ $exists: true }) } },
      { $sort: { '_id.provider': 1, '_id.external_user_id': 1 } },
    ])
    .toArray();

  return rows.map((row) => ({
    provider: String(row._id?.provider ?? ''),
    externalUserId: String(row._id?.external_user_id ?? ''),
    identityIds: (Array.isArray(row.identityIds) ? row.identityIds : [])
      .map((id) => String(id))
      .sort(),
    userIds: (Array.isArray(row.userIds) ? row.userIds : [])
      .map((id) => String(id))
      .sort(),
  }));
}

export function formatUserIdentityConflicts(
  conflicts: UserIdentityConflict[],
): string {
  return conflicts
    .map(
      (conflict) =>
        `  provider=${conflict.provider} external=${conflict.externalUserId} identities=${conflict.identityIds.join(', ')} users=${conflict.userIds.join(', ')}`,
    )
    .join('\n');
}

/**
 * Prepare the `user_identities` collection to enforce {@link
 * USER_IDENTITY_UNIQUE_INDEX}. Same shape as
 * `migrateWithdrawMethodIdentityIndex` — deliberately mirrored so operators
 * don't have to relearn behaviour per collection.
 *
 * Never chooses a winner, merges rows, or auto-releases duplicates:
 * `user_identities` is a money-adjacent ownership record (#1060) and merging
 * ownership under the migration is a category error. The runbook is to release
 * one row by hand under change management, then re-run.
 */
export async function migrateUserIdentityIndex(
  database: UserIdentityIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(USER_IDENTITY_UNIQUE_INDEX.collection);
  const conflicts = await findUserIdentityConflicts(database);
  const indexes = await collectionIndexes(collection);
  const existing = indexes.find(enforcesIdentity);
  const named = indexes.find(
    (index) => index.name === USER_IDENTITY_UNIQUE_INDEX.name,
  );

  const report = (action: UserIdentityIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    conflicts,
    index: {
      collection: USER_IDENTITY_UNIQUE_INDEX.collection,
      name: USER_IDENTITY_UNIQUE_INDEX.name,
      ready,
      action,
    },
  });

  if (existing) return report('ready', true);

  if (conflicts.length > 0) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${USER_IDENTITY_UNIQUE_INDEX.name}: ${conflicts.length} active user_identity duplicate(s) require manual review. No records were changed:\n${formatUserIdentityConflicts(conflicts)}`,
    );
  }

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${USER_IDENTITY_UNIQUE_INDEX.name} already exists on ${USER_IDENTITY_UNIQUE_INDEX.collection} with different options; review it in a change window before applying.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(USER_IDENTITY_UNIQUE_INDEX.key, {
      name: USER_IDENTITY_UNIQUE_INDEX.name,
      unique: true,
      partialFilterExpression:
        USER_IDENTITY_UNIQUE_INDEX.partialFilterExpression,
    });
  } catch (error) {
    createError = error;
  }

  const verified = (await collectionIndexes(collection)).find(enforcesIdentity);
  if (!verified) {
    if (createError) throw createError;
    throw new Error(
      `Index ${USER_IDENTITY_UNIQUE_INDEX.name} on ${USER_IDENTITY_UNIQUE_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
