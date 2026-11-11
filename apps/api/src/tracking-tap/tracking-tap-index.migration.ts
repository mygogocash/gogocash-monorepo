import mongoose from 'mongoose';
import { isDeepStrictEqual } from 'node:util';

import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_LEGACY_TTL_INDEX,
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
  TRACKING_TAP_RETENTION_SECONDS,
  TRACKING_TAP_TTL_INDEX,
} from './schemas/tracking-tap.schema';

/**
 * Controlled rollout of the `tracking_taps` indexes (#2873, #3096, #3109).
 *
 * `TrackingTapSchema` sets `autoIndex: false`, so its `.index()` declarations
 * are inert for deployed collections. This migration is the only path that
 * creates them. Run it with the API release that records taps: until the TTL
 * index exists, rows do not expire.
 *
 * The collection may not exist yet. `createIndex` on a missing collection
 * creates it, so the migration can safely run before the first tap.
 *
 * #3109 — retention by order status. The TTL now deletes a row once its
 * `expires_at` has passed, and a row linked to a Pending order has none. Apply
 * does three things, in this order, and each only after the one before it:
 *  1. creates the missing indexes and reads them back;
 *  2. stamps `expires_at = occurred_at + 90 days` on rows written before the
 *     field existed (no order list, no hold), which is the retention they
 *     already had. A row older than 90 days is deleted by Mongo within about a
 *     minute of its stamp; the dry run reports how many;
 *  3. drops the old `tracking_tap_retention_90d_v1` TTL (90 days after
 *     `occurred_at`), which would otherwise delete a tap whose order is still
 *     Pending. This is the only index it ever drops, and only by that name.
 * Any other same-name or same-key index with other options is reported as a
 * conflict for a reviewed repair and nothing after step 1 runs.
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
      key: { expires_at: 1 },
      expireAfterSeconds: 0,
      partialFilterExpression: {
        expires_at: { $exists: true },
      },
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

const RETENTION_MS = TRACKING_TAP_RETENTION_SECONDS * 1000;

/**
 * Rows with no retention deadline that no order has touched: everything
 * written before #3109. A row linked to an order (`retention_orders`) or held
 * (`retention_hold`) is left alone, because its missing deadline means keep.
 */
export function legacyRetentionStampFilter(): Record<string, unknown> {
  return {
    expires_at: mongoose.trusted({ $exists: false }),
    retention_orders: mongoose.trusted({ $exists: false }),
    retention_hold: mongoose.trusted({ $exists: false }),
  };
}

/**
 * The deadline from the TAP, never from now: `$$NOW + 90d` would give every
 * old row a fresh 90 days. `occurred_at` is required on every row; the
 * fallback only keeps a malformed row from staying for good.
 */
export function buildLegacyRetentionStampPipeline(): Record<string, unknown>[] {
  return [
    {
      $set: {
        expires_at: mongoose.trusted({
          $add: [{ $ifNull: ['$occurred_at', '$$NOW'] }, RETENTION_MS],
        }),
      },
    },
  ];
}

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
  dropIndex(name: string): Promise<unknown>;
  countDocuments(filter: Record<string, unknown>): Promise<number>;
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>[],
  ): Promise<{ modifiedCount?: number }>;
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

export type TrackingTapLegacyRetentionReport = {
  /** Rows still without a deadline (before this run's stamp, if any). */
  unstampedRows: number;
  /** Of those, rows older than 90 days: Mongo deletes them once stamped. */
  deletedOnStamp: number;
  /** Rows this run stamped. */
  stampedRows: number;
  legacyTtlIndex: 'absent' | 'present' | 'dropped';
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
 * Dry-run by default: reports `missing` / `conflict`, the rows to stamp and
 * whether the old TTL is still there, without writing. Apply creates only
 * indexes that are absent and do not collide with another index, reads them
 * back, and only then stamps the old rows and drops the old TTL.
 */
export async function migrateTrackingTapIndexes(
  database: TrackingTapIndexDatabase,
  options: { apply: boolean; now?: Date },
): Promise<{
  indexes: TrackingTapIndexMigrationRow[];
  legacyRetention: TrackingTapLegacyRetentionReport;
  ready: boolean;
}> {
  const now = options.now ?? new Date();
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
  const indexesReady = reports.every((entry) => entry.ready);

  const unstampedRows = await collection.countDocuments(
    legacyRetentionStampFilter(),
  );
  const deletedOnStamp =
    unstampedRows === 0
      ? 0
      : await collection.countDocuments({
          ...legacyRetentionStampFilter(),
          occurred_at: mongoose.trusted({
            $lt: new Date(now.getTime() - RETENTION_MS),
          }),
        });
  let legacyPresent = (await collectionIndexes(collection)).some(
    (index) => index.name === TRACKING_TAP_LEGACY_TTL_INDEX,
  );

  let stampedRows = 0;
  let dropped = false;
  // Never stamp or drop before the new TTL is verified: a stamped row without
  // the new index would not expire, and a dropped old TTL without it would
  // leave every row in place for good.
  if (options.apply && indexesReady) {
    if (unstampedRows > 0) {
      const result = await collection.updateMany(
        legacyRetentionStampFilter(),
        buildLegacyRetentionStampPipeline(),
      );
      stampedRows = result.modifiedCount ?? 0;
    }
    const stillUnstamped =
      unstampedRows > 0
        ? await collection.countDocuments(legacyRetentionStampFilter())
        : 0;
    if (legacyPresent && stillUnstamped === 0) {
      await collection.dropIndex(TRACKING_TAP_LEGACY_TTL_INDEX);
      legacyPresent = (await collectionIndexes(collection)).some(
        (index) => index.name === TRACKING_TAP_LEGACY_TTL_INDEX,
      );
      if (legacyPresent) {
        throw new Error(
          `Index ${TRACKING_TAP_LEGACY_TTL_INDEX} on ${TRACKING_TAP_COLLECTION} is still present after the drop.`,
        );
      }
      dropped = true;
    }
    const legacyRetention: TrackingTapLegacyRetentionReport = {
      unstampedRows,
      deletedOnStamp,
      stampedRows,
      legacyTtlIndex: dropped
        ? 'dropped'
        : legacyPresent
          ? 'present'
          : 'absent',
      ready: stillUnstamped === 0 && !legacyPresent,
    };
    return {
      indexes: reports,
      legacyRetention,
      ready: indexesReady && legacyRetention.ready,
    };
  }

  const legacyRetention: TrackingTapLegacyRetentionReport = {
    unstampedRows,
    deletedOnStamp,
    stampedRows,
    legacyTtlIndex: legacyPresent ? 'present' : 'absent',
    ready: unstampedRows === 0 && !legacyPresent,
  };
  return {
    indexes: reports,
    legacyRetention,
    ready: indexesReady && legacyRetention.ready,
  };
}
