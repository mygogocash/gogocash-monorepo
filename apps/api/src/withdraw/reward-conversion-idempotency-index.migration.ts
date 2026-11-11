import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { REWARD_CONVERSION_IDEMPOTENCY_INDEX } from './schemas/conversion.schema';

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type RewardIdempotencyCollection = {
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
    toArray(): Promise<Array<{ _id?: unknown; conversionIds?: unknown[] }>>;
  };
};

export type RewardIdempotencyIndexDatabase = {
  collection(name: string): RewardIdempotencyCollection;
};

function sameDocument(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual ?? null) === JSON.stringify(expected);
}

function enforcesRewardIdempotency(index: IndexRow): boolean {
  return (
    sameDocument(index.key, REWARD_CONVERSION_IDEMPOTENCY_INDEX.key) &&
    index.unique === true &&
    sameDocument(
      index.partialFilterExpression,
      REWARD_CONVERSION_IDEMPOTENCY_INDEX.partialFilterExpression,
    ) &&
    index.sparse !== true &&
    index.expireAfterSeconds === undefined &&
    (index.collation === undefined || index.collation.locale === 'simple')
  );
}

async function listIndexes(
  collection: RewardIdempotencyCollection,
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

export async function auditRewardConversionIdempotencyIndex(
  database: RewardIdempotencyIndexDatabase,
) {
  const rows = await database
    .collection(REWARD_CONVERSION_IDEMPOTENCY_INDEX.collection)
    .aggregate([
      {
        $match: REWARD_CONVERSION_IDEMPOTENCY_INDEX.partialFilterExpression,
      },
      {
        $group: {
          _id: '$reward_idempotency_key',
          conversionIds: mongoose.trusted({ $addToSet: '$_id' }),
        },
      },
      { $match: { 'conversionIds.1': mongoose.trusted({ $exists: true }) } },
      { $sort: { _id: 1 } },
    ])
    .toArray();

  return rows.map((row) => ({
    keyHash: createHash('sha256')
      .update(String(row._id ?? ''))
      .digest('hex'),
    conversionIds: (Array.isArray(row.conversionIds) ? row.conversionIds : [])
      .map(String)
      .sort(),
  }));
}

export async function migrateRewardConversionIdempotencyIndex(
  database: RewardIdempotencyIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(
    REWARD_CONVERSION_IDEMPOTENCY_INDEX.collection,
  );
  const duplicates = await auditRewardConversionIdempotencyIndex(database);
  const indexes = await listIndexes(collection);
  const enforcing = indexes.find(enforcesRewardIdempotency);
  const named = indexes.find(
    (index) => index.name === REWARD_CONVERSION_IDEMPOTENCY_INDEX.name,
  );
  const report = (
    action: 'ready' | 'missing' | 'created' | 'blocked' | 'conflict',
    ready: boolean,
  ) => ({
    applied: options.apply,
    ready,
    duplicates,
    index: {
      collection: REWARD_CONVERSION_IDEMPOTENCY_INDEX.collection,
      name: REWARD_CONVERSION_IDEMPOTENCY_INDEX.name,
      action,
      ready,
    },
  });

  if (enforcing) return report('ready', true);
  if (duplicates.length > 0) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${REWARD_CONVERSION_IDEMPOTENCY_INDEX.name}: ${duplicates.length} duplicate reward command key(s) require manual review; no records were changed.`,
    );
  }
  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${REWARD_CONVERSION_IDEMPOTENCY_INDEX.name} already exists with different options; review it before applying.`,
    );
  }
  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(REWARD_CONVERSION_IDEMPOTENCY_INDEX.key, {
      name: REWARD_CONVERSION_IDEMPOTENCY_INDEX.name,
      unique: true,
      partialFilterExpression:
        REWARD_CONVERSION_IDEMPOTENCY_INDEX.partialFilterExpression,
    });
  } catch (error) {
    createError = error;
  }
  const verified = (await listIndexes(collection)).find(
    enforcesRewardIdempotency,
  );
  if (!verified) {
    if (createError) throw createError;
    throw new Error(
      `Index ${REWARD_CONVERSION_IDEMPOTENCY_INDEX.name} could not be verified after creation.`,
    );
  }
  return report(createError ? 'ready' : 'created', true);
}
