import mongoose from 'mongoose';
import {
  QUEST_TASK_V2_REQUIRED_INDEXES,
  questTaskIndexMatches,
} from './quest-task-index.contract';

export const CONVERSION_PROVIDER_IDENTITY_INDEX =
  'uniq_conversion_provider_identity';
export const CONVERSION_RAW_ID_INDEX = 'conversion_id_1';

type IndexInfo = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

const providerIndexContract = QUEST_TASK_V2_REQUIRED_INDEXES.find(
  (index) =>
    index.collection === 'conversions' &&
    index.name === CONVERSION_PROVIDER_IDENTITY_INDEX,
)!;

export type ConversionMigrationCollection = {
  countDocuments(filter: Record<string, unknown>): Promise<number>;
  aggregate<T>(pipeline: unknown[]): { toArray(): Promise<T[]> };
  indexes(): Promise<IndexInfo[]>;
  updateMany(
    filter: Record<string, unknown>,
    update: unknown[],
  ): Promise<{ modifiedCount: number }>;
  createIndex(
    key: Record<string, number>,
    options: Record<string, unknown>,
  ): Promise<string>;
  dropIndex(name: string): Promise<unknown>;
};

export type ConversionProviderIndexMigrationReport = {
  total: number;
  needs_backfill: number;
  /** True when more duplicate identities exist than `duplicate_identities` lists. */
  duplicate_identities_truncated: boolean;
  duplicate_identities: Array<{
    _id: {
      source: string;
      provider_account: string;
      provider_conversion_id: string;
    };
    count: number;
  }>;
  modified: number;
  provider_index_ready: boolean;
  legacy_unique_index_present: boolean;
  applied: boolean;
};

const providerKey = {
  source: 1,
  provider_account: 1,
  provider_conversion_id: 1,
};

function sameKey(
  actual: Record<string, number> | undefined,
  expected: Record<string, number>,
): boolean {
  return JSON.stringify(actual ?? {}) === JSON.stringify(expected);
}

async function collectionIndexes(
  collection: ConversionMigrationCollection,
): Promise<IndexInfo[]> {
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

const effectiveIdentityProjection = {
  source: mongoose.trusted({ $ifNull: ['$source', 'involve'] }),
  provider_account: mongoose.trusted({
    $ifNull: [
      '$provider_account',
      { $ifNull: ['$network_account', 'default'] },
    ],
  }),
  provider_conversion_id: mongoose.trusted({
    $ifNull: ['$provider_conversion_id', { $toString: '$conversion_id' }],
  }),
};

const IDENTITY_FIELDS = [
  'source',
  'provider_account',
  'provider_conversion_id',
];
const DUPLICATE_IDENTITY_SAMPLE_LIMIT = 25;

/**
 * The identity each conversion will carry in the unique index once apply has
 * run. Apply backfills only documents missing a field, and it writes all three
 * effective values there; every other document keeps its stored values, and
 * the partial filter leaves out rows whose account or id is not a string.
 * Counting anything else would report collisions the index build never hits.
 */
const postBackfillIdentityPipeline = [
  {
    $addFields: {
      __needs_backfill: {
        $or: IDENTITY_FIELDS.map((field) =>
          mongoose.trusted({
            $eq: [{ $type: `$${field}` }, 'missing'],
          }),
        ),
      },
    },
  },
  {
    $project: Object.fromEntries(
      IDENTITY_FIELDS.map((field) => [
        field,
        {
          $cond: [
            '$__needs_backfill',
            effectiveIdentityProjection[
              field as keyof typeof effectiveIdentityProjection
            ],
            { $ifNull: [`$${field}`, null] },
          ],
        },
      ]),
    ),
  },
  { $match: providerIndexContract.partialFilterExpression },
];

async function duplicateIdentities(collection: ConversionMigrationCollection) {
  return collection
    .aggregate<
      ConversionProviderIndexMigrationReport['duplicate_identities'][number]
    >([
      ...postBackfillIdentityPipeline,
      {
        $group: {
          _id: {
            source: '$source',
            provider_account: '$provider_account',
            provider_conversion_id: '$provider_conversion_id',
          },
          count: mongoose.trusted({ $sum: 1 }),
        },
      },
      { $match: { count: mongoose.trusted({ $gt: 1 }) } },
      // One past the sample size, so the report can tell "25" from "25+".
      { $limit: DUPLICATE_IDENTITY_SAMPLE_LIMIT + 1 },
    ])
    .toArray();
}

export async function migrateConversionProviderIdentity(
  collection: ConversionMigrationCollection,
  options: { apply: boolean },
): Promise<ConversionProviderIndexMigrationReport> {
  const missingFilter = {
    $or: [
      { source: mongoose.trusted({ $exists: false }) },
      { provider_account: mongoose.trusted({ $exists: false }) },
      { provider_conversion_id: mongoose.trusted({ $exists: false }) },
    ],
  };
  const [total, needsBackfill, sampledDuplicates, initialIndexes] =
    await Promise.all([
      collection.countDocuments({}),
      collection.countDocuments(missingFilter),
      duplicateIdentities(collection),
      collectionIndexes(collection),
    ]);
  const duplicates = sampledDuplicates.slice(
    0,
    DUPLICATE_IDENTITY_SAMPLE_LIMIT,
  );
  const duplicatesTruncated =
    sampledDuplicates.length > DUPLICATE_IDENTITY_SAMPLE_LIMIT;
  // Dry-run reports collisions so the preflight can list them as a blocker;
  // apply refuses before its first write.
  if (options.apply && duplicates.length > 0) {
    throw new Error(
      `Conversion provider identity migration found ${duplicates.length} duplicate canonical identities; resolve them before index changes.`,
    );
  }

  const initialProviderIndex = initialIndexes.find(
    (index) => index.name === CONVERSION_PROVIDER_IDENTITY_INDEX,
  );
  if (!options.apply) {
    return {
      total,
      needs_backfill: needsBackfill,
      duplicate_identities_truncated: duplicatesTruncated,
      duplicate_identities: duplicates,
      modified: 0,
      provider_index_ready: Boolean(
        initialProviderIndex?.unique &&
        sameKey(initialProviderIndex.key, providerKey),
      ),
      legacy_unique_index_present: initialIndexes.some(
        (index) =>
          index.unique === true && sameKey(index.key, { conversion_id: 1 }),
      ),
      applied: false,
    };
  }

  const backfill = await collection.updateMany(missingFilter, [
    { $set: effectiveIdentityProjection },
  ]);
  const duplicatesAfterBackfill = await duplicateIdentities(collection);
  if (duplicatesAfterBackfill.length > 0) {
    throw new Error(
      'Conversion provider identity migration produced duplicate canonical identities; no index was changed.',
    );
  }

  let indexes = await collectionIndexes(collection);
  const providerIndex = indexes.find(
    (index) => index.name === CONVERSION_PROVIDER_IDENTITY_INDEX,
  );
  // Replace a same-name index that fails the task-v2 contract in any way
  // (uniqueness, key, sparse or partial filter). Leaving one in place would
  // make the task-v2 index step throw after this collection was changed.
  if (
    providerIndex &&
    !questTaskIndexMatches(providerIndex, providerIndexContract)
  ) {
    await collection.dropIndex(CONVERSION_PROVIDER_IDENTITY_INDEX);
    indexes = await collectionIndexes(collection);
  }
  if (
    !indexes.some(
      (index) => index.unique === true && sameKey(index.key, providerKey),
    )
  ) {
    await collection.createIndex(providerKey, {
      name: CONVERSION_PROVIDER_IDENTITY_INDEX,
      unique: true,
      partialFilterExpression: providerIndexContract.partialFilterExpression,
    });
  }

  indexes = await collectionIndexes(collection);
  const rawUnique = indexes.find(
    (index) =>
      index.unique === true && sameKey(index.key, { conversion_id: 1 }),
  );
  if (rawUnique?.name) await collection.dropIndex(rawUnique.name);
  indexes = await collectionIndexes(collection);
  if (!indexes.some((index) => sameKey(index.key, { conversion_id: 1 }))) {
    await collection.createIndex(
      { conversion_id: 1 },
      { name: CONVERSION_RAW_ID_INDEX },
    );
  }

  const finalIndexes = await collectionIndexes(collection);
  return {
    total,
    needs_backfill: needsBackfill,
    duplicate_identities_truncated: false,
    duplicate_identities: duplicatesAfterBackfill,
    modified: backfill.modifiedCount,
    provider_index_ready: finalIndexes.some(
      (index) => index.unique === true && sameKey(index.key, providerKey),
    ),
    legacy_unique_index_present: finalIndexes.some(
      (index) =>
        index.unique === true && sameKey(index.key, { conversion_id: 1 }),
    ),
    applied: true,
  };
}
