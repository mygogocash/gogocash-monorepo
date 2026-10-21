import { isDeepStrictEqual } from 'node:util';

import {
  PARTNER_ORDER_NOTICE_COLLECTION,
  PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX,
  PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
  PARTNER_ORDER_NOTICE_TTL_INDEX,
} from './schemas/partner-order-notice.schema';

/**
 * Controlled rollout of the `partner_order_notices` indexes (#3133).
 *
 * `PartnerOrderNoticeSchema` sets `autoIndex: false`, so its `.index()`
 * declarations are inert for deployed collections. This migration is the only
 * path that creates them. Run it with the API release that starts logging
 * notices: the TTL index is what keeps rows for 365 days and no longer, so
 * until it exists, rows do not expire.
 *
 * The collection may not exist yet. `createIndex` on a missing collection
 * creates it, so the migration can safely run before the first notice.
 *
 * Additive only: it never drops or rewrites an index. A same-name or same-key
 * index with other options is reported as a conflict for a reviewed repair.
 * The same shape as `tracking-tap-index.migration.ts`.
 */
export type RequiredPartnerOrderNoticeIndex = {
  name: string;
  key: Readonly<Record<string, 1 | -1>>;
  expireAfterSeconds?: number;
};

export type PartnerOrderNoticeIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

export const PARTNER_ORDER_NOTICE_REQUIRED_INDEXES: readonly RequiredPartnerOrderNoticeIndex[] =
  [
    {
      name: PARTNER_ORDER_NOTICE_TTL_INDEX,
      key: { received_at: 1 },
      expireAfterSeconds: PARTNER_ORDER_NOTICE_RETENTION_SECONDS,
    },
    {
      name: PARTNER_ORDER_NOTICE_PARTNER_TIME_INDEX,
      key: { partner: 1, received_at: -1 },
    },
  ];

export function partnerOrderNoticeIndexMatches(
  index: PartnerOrderNoticeIndexInfo,
  required: RequiredPartnerOrderNoticeIndex,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === required.name &&
    isDeepStrictEqual(index.key, required.key) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.partialFilterExpression === undefined &&
    index.expireAfterSeconds === required.expireAfterSeconds &&
    simpleCollation
  );
}

export type PartnerOrderNoticeIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: { name: string; expireAfterSeconds?: number },
  ): Promise<unknown>;
  indexes(): Promise<PartnerOrderNoticeIndexInfo[]>;
};

export type PartnerOrderNoticeIndexDatabase = {
  collection(name: string): PartnerOrderNoticeIndexCollection;
};

export type PartnerOrderNoticeIndexMigrationRow = {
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
  collection: PartnerOrderNoticeIndexCollection,
): Promise<PartnerOrderNoticeIndexInfo[]> {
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
export async function migratePartnerOrderNoticeIndexes(
  database: PartnerOrderNoticeIndexDatabase,
  options: { apply: boolean },
): Promise<{
  indexes: PartnerOrderNoticeIndexMigrationRow[];
  ready: boolean;
}> {
  const collection = database.collection(PARTNER_ORDER_NOTICE_COLLECTION);
  const reports: PartnerOrderNoticeIndexMigrationRow[] = [];
  const row = (
    required: RequiredPartnerOrderNoticeIndex,
    action: PartnerOrderNoticeIndexMigrationRow['action'],
    ready: boolean,
  ): PartnerOrderNoticeIndexMigrationRow => ({
    action,
    collection: PARTNER_ORDER_NOTICE_COLLECTION,
    name: required.name,
    ready,
  });

  for (const required of PARTNER_ORDER_NOTICE_REQUIRED_INDEXES) {
    const indexes = await collectionIndexes(collection);
    if (
      indexes.some((index) => partnerOrderNoticeIndexMatches(index, required))
    ) {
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
      },
    );
    const verified = (await collectionIndexes(collection)).some((index) =>
      partnerOrderNoticeIndexMatches(index, required),
    );
    if (!verified) {
      throw new Error(
        `Index ${required.name} on ${PARTNER_ORDER_NOTICE_COLLECTION} could not be verified after creation.`,
      );
    }
    reports.push(row(required, 'created', true));
  }

  return { indexes: reports, ready: reports.every((entry) => entry.ready) };
}
