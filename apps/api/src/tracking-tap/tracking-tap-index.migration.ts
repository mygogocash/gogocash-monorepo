import { isDeepStrictEqual } from 'node:util';

import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
  TRACKING_TAP_RETENTION_SECONDS,
  TRACKING_TAP_TTL_INDEX,
} from './schemas/tracking-tap.schema';

/**
 * Controlled rollout of the `tracking_taps` indexes (#2873, #3096).
 *
 * `TrackingTapSchema` sets `autoIndex: false`, so its `.index()` declarations
 * are inert for deployed collections. This migration is the only path that
 * creates them. Run it before (or right after) the API release that starts
 * recording taps: the TTL index is what keeps rows for 90 days and no longer,
 * so until it exists, rows do not expire.
 *
 * The collection may not exist yet. `createIndex` on a missing collection
 * creates it, so the migration can safely run before the first tap.
 *
 * Additive only: it never drops or rewrites an index. A same-name or same-key
 * index with other options is reported as a conflict for a reviewed repair.
 *
 * Exact names are load-bearing: the claim tracer hints two of them
 * (missing-order-partner-tracer.service.ts).
 */
export type RequiredTrackingTapIndex = {
  name: string;
  key: Readonly<Record<string, 1 | -1>>;
  expireAfterSeconds?: number;
  partialFilterExpression?: Readonly<Record<string, unknown>>;
};

export type TrackingTapIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

export const TRACKING_TAP_REQUIRED_INDEXES: readonly RequiredTrackingTapIndex[] =
  [
    {
      name: TRACKING_TAP_TTL_INDEX,
      key: { occurred_at: 1 },
      expireAfterSeconds: TRACKING_TAP_RETENTION_SECONDS,
    },
    {
      name: TRACKING_TAP_RESULT_TIME_INDEX,
      key: { result: 1, occurred_at: 1 },
    },
    {
      name: TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
      key: { user_id: 1, offer_id: 1, occurred_at: -1 },
      partialFilterExpression: { user_id: { $exists: true } },
    },
  ];

export function trackingTapIndexMatches(
  index: TrackingTapIndexInfo,
  required: RequiredTrackingTapIndex,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === required.name &&
    isDeepStrictEqual(index.key, required.key) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.expireAfterSeconds === required.expireAfterSeconds &&
    isDeepStrictEqual(
      index.partialFilterExpression,
      required.partialFilterExpression,
    ) &&
    simpleCollation
  );
}

export type TrackingTapIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: {
      name: string;
      expireAfterSeconds?: number;
      partialFilterExpression?: Record<string, unknown>;
    },
  ): Promise<unknown>;
  indexes(): Promise<TrackingTapIndexInfo[]>;
};

export type TrackingTapIndexDatabase = {
  collection(name: string): TrackingTapIndexCollection;
};

export type TrackingTapIndexMigrationRow = {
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
  collection: TrackingTapIndexCollection,
): Promise<TrackingTapIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

/**
 * Dry-run by default: reports `missing` / `conflict` without writing. Apply
 * creates only indexes that are absent and do not collide with another index,
 * then reads them back before calling them ready.
 */
export async function migrateTrackingTapIndexes(
  database: TrackingTapIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: TrackingTapIndexMigrationRow[]; ready: boolean }> {
  const collection = database.collection(TRACKING_TAP_COLLECTION);
  const reports: TrackingTapIndexMigrationRow[] = [];
  const row = (
    required: RequiredTrackingTapIndex,
    action: TrackingTapIndexMigrationRow['action'],
    ready: boolean,
  ): TrackingTapIndexMigrationRow => ({
    action,
    collection: TRACKING_TAP_COLLECTION,
    name: required.name,
    ready,
  });

  for (const required of TRACKING_TAP_REQUIRED_INDEXES) {
    const indexes = await collectionIndexes(collection);
    if (indexes.some((index) => trackingTapIndexMatches(index, required))) {
      reports.push(row(required, 'ready', true));
      continue;
    }
    const sameNameOrKey = indexes.some(
      (index) =>
        index.name === required.name ||
        isDeepStrictEqual(index.key, required.key),
    );
    if (sameNameOrKey) {
      reports.push(row(required, 'conflict', false));
      continue;
    }
    if (!options.apply) {
      reports.push(row(required, 'missing', false));
      continue;
    }
    await collection.createIndex(
      { ...required.key },
      {
        name: required.name,
        ...(required.expireAfterSeconds !== undefined
          ? { expireAfterSeconds: required.expireAfterSeconds }
          : {}),
        ...(required.partialFilterExpression
          ? {
              partialFilterExpression: { ...required.partialFilterExpression },
            }
          : {}),
      },
    );
    const verified = (await collectionIndexes(collection)).some((index) =>
      trackingTapIndexMatches(index, required),
    );
    if (!verified) {
      throw new Error(
        `Index ${required.name} on ${TRACKING_TAP_COLLECTION} could not be verified after creation.`,
      );
    }
    reports.push(row(required, 'created', true));
  }

  return { indexes: reports, ready: reports.every((entry) => entry.ready) };
}
