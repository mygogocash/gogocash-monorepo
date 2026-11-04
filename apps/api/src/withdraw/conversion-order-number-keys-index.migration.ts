import { isDeepStrictEqual } from 'node:util';

import { CONVERSION_ORDER_NUMBER_KEYS_INDEX } from './schemas/conversion.schema';

/**
 * Controlled rollout of the #3132 order-number key index on conversions.
 * ConversionSchema sets autoIndex: false, so the declaration is inert; this
 * migration is the only path that creates it. Dry run by default. Additive
 * only: a same-name or same-key index with other options is a conflict for a
 * reviewed repair, never replaced. Until it exists, the admin search's hinted
 * order-key read fails closed.
 *
 * The collection may not exist yet: `createIndex` on a missing collection
 * creates it. The shape follows `partner-order-notice-index.migration.ts`.
 */
const CONVERSIONS_COLLECTION = 'conversions';

export const CONVERSION_ORDER_NUMBER_KEYS_REQUIRED_INDEX = {
  name: CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  key: { order_number_keys: 1 },
} as const;

export type ConversionOrderNumberKeysIndexInfo = {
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
 * The exact index only: same name and key, the simple collation, and no
 * unique, sparse, partial, hidden or expiry option.
 */
export function conversionOrderNumberKeysIndexMatches(
  index: ConversionOrderNumberKeysIndexInfo,
): boolean {
  const required = CONVERSION_ORDER_NUMBER_KEYS_REQUIRED_INDEX;
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === required.name &&
    isDeepStrictEqual(index.key, required.key) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.partialFilterExpression === undefined &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}

export type ConversionOrderNumberKeysIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: { name: string },
  ): Promise<unknown>;
  indexes(): Promise<ConversionOrderNumberKeysIndexInfo[]>;
};

export type ConversionOrderNumberKeysIndexDatabase = {
  collection(name: string): ConversionOrderNumberKeysIndexCollection;
};

export type ConversionOrderNumberKeysIndexMigrationRow = {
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
  collection: ConversionOrderNumberKeysIndexCollection,
): Promise<ConversionOrderNumberKeysIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

/**
 * Dry-run by default: reports `missing` or `conflict` without writing. Apply
 * creates the index only when it is absent and does not collide with another
 * index, then reads it back before calling it ready.
 */
export async function migrateConversionOrderNumberKeysIndex(
  database: ConversionOrderNumberKeysIndexDatabase,
  options: { apply: boolean },
): Promise<{
  indexes: ConversionOrderNumberKeysIndexMigrationRow[];
  ready: boolean;
}> {
  const required = CONVERSION_ORDER_NUMBER_KEYS_REQUIRED_INDEX;
  const collection = database.collection(CONVERSIONS_COLLECTION);
  const row = (
    action: ConversionOrderNumberKeysIndexMigrationRow['action'],
    ready: boolean,
  ): ConversionOrderNumberKeysIndexMigrationRow => ({
    action,
    collection: CONVERSIONS_COLLECTION,
    name: required.name,
    ready,
  });

  const indexes = await collectionIndexes(collection);
  if (indexes.some((index) => conversionOrderNumberKeysIndexMatches(index))) {
    return { indexes: [row('ready', true)], ready: true };
  }
  const sameNameOrKey = indexes.some(
    (index) =>
      index.name === required.name ||
      isDeepStrictEqual(index.key, required.key),
  );
  if (sameNameOrKey) {
    return { indexes: [row('conflict', false)], ready: false };
  }
  if (!options.apply) {
    return { indexes: [row('missing', false)], ready: false };
  }

  await collection.createIndex({ ...required.key }, { name: required.name });
  const verified = (await collectionIndexes(collection)).some((index) =>
    conversionOrderNumberKeysIndexMatches(index),
  );
  if (!verified) {
    throw new Error(
      `Index ${required.name} on ${CONVERSIONS_COLLECTION} could not be verified after creation.`,
    );
  }
  return { indexes: [row('created', true)], ready: true };
}
