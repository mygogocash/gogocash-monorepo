import { isDeepStrictEqual } from 'node:util';

import {
  SHOP_LINK_COLLECTION,
  SHOP_LINK_KEY_INDEX,
  SHOP_LINK_MARKET_INDEX,
  SHOP_LINK_OFFER_INDEX,
  SHOP_LINK_XTRA_SHOP_INDEX,
} from './schemas/shop-link.schema';

/**
 * Controlled rollout of the `shop_links` indexes (#2835).
 *
 * `ShopLinkSchema` sets `autoIndex: false`, the repo rule, so its `.index()`
 * declarations are inert for deployed collections. This migration is the only
 * path that creates them: `npm run migrate:shop-link-indexes`.
 *
 * The unique indexes are what make "this shop is already on the list" and
 * "one shop link per Xtra shop" hold under concurrent saves and imports, so
 * the admin writes refuse to run until they exist
 * (`shopLinkUniqueIndexesReady`). Reads work without them.
 *
 * The collection may not exist yet. `createIndex` on a missing collection
 * creates it, so the migration can safely run before the first shop is added.
 *
 * Additive only: it never drops or rewrites an index. A same-name or same-key
 * index with other options is reported as a conflict for a reviewed repair.
 */
export type RequiredShopLinkIndex = {
  name: string;
  key: Readonly<Record<string, 1 | -1>>;
  unique?: true;
  partialFilterExpression?: Readonly<Record<string, unknown>>;
};

export type ShopLinkIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

export const SHOP_LINK_REQUIRED_INDEXES: readonly RequiredShopLinkIndex[] = [
  { name: SHOP_LINK_KEY_INDEX, key: { shop_key: 1 }, unique: true },
  {
    name: SHOP_LINK_XTRA_SHOP_INDEX,
    key: { involve_shop_id: 1 },
    unique: true,
    partialFilterExpression: {
      source: 'involve_xtra',
      involve_shop_id: { $type: 'number' },
    },
  },
  {
    name: SHOP_LINK_MARKET_INDEX,
    key: { marketplace: 1, country: 1, enabled: 1 },
  },
  { name: SHOP_LINK_OFFER_INDEX, key: { offer_id: 1 } },
];

export function shopLinkIndexMatches(
  index: ShopLinkIndexInfo,
  required: RequiredShopLinkIndex,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === required.name &&
    isDeepStrictEqual(index.key, required.key) &&
    (index.unique === true) === (required.unique === true) &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.expireAfterSeconds === undefined &&
    isDeepStrictEqual(
      index.partialFilterExpression,
      required.partialFilterExpression,
    ) &&
    simpleCollation
  );
}

export type ShopLinkIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: {
      name: string;
      unique?: true;
      partialFilterExpression?: Record<string, unknown>;
    },
  ): Promise<unknown>;
  indexes(): Promise<ShopLinkIndexInfo[]>;
};

export type ShopLinkIndexDatabase = {
  collection(name: string): ShopLinkIndexCollection;
};

export type ShopLinkIndexMigrationRow = {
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
  collection: Pick<ShopLinkIndexCollection, 'indexes'>,
): Promise<ShopLinkIndexInfo[]> {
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
export async function migrateShopLinkIndexes(
  database: ShopLinkIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: ShopLinkIndexMigrationRow[]; ready: boolean }> {
  const collection = database.collection(SHOP_LINK_COLLECTION);
  const reports: ShopLinkIndexMigrationRow[] = [];
  const row = (
    required: RequiredShopLinkIndex,
    action: ShopLinkIndexMigrationRow['action'],
    ready: boolean,
  ): ShopLinkIndexMigrationRow => ({
    action,
    collection: SHOP_LINK_COLLECTION,
    name: required.name,
    ready,
  });

  for (const required of SHOP_LINK_REQUIRED_INDEXES) {
    const indexes = await collectionIndexes(collection);
    if (indexes.some((index) => shopLinkIndexMatches(index, required))) {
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
        ...(required.unique ? { unique: true as const } : {}),
        ...(required.partialFilterExpression
          ? {
              partialFilterExpression: { ...required.partialFilterExpression },
            }
          : {}),
      },
    );
    const verified = (await collectionIndexes(collection)).some((index) =>
      shopLinkIndexMatches(index, required),
    );
    if (!verified) {
      throw new Error(
        `Index ${required.name} on ${SHOP_LINK_COLLECTION} could not be verified after creation.`,
      );
    }
    reports.push(row(required, 'created', true));
  }

  return { indexes: reports, ready: reports.every((entry) => entry.ready) };
}

export const SHOP_LINK_INDEXES_NOT_READY =
  'Shops cannot be saved yet: the duplicate check is not set up. Run npm run migrate:shop-link-indexes first.';

/**
 * True when every unique `shop_links` index exists with its exact options.
 * Without them a duplicate shop could be saved twice, so writes wait for them.
 */
export async function shopLinkUniqueIndexesReady(
  collection: Pick<ShopLinkIndexCollection, 'indexes'>,
): Promise<boolean> {
  const indexes = await collectionIndexes(collection);
  return SHOP_LINK_REQUIRED_INDEXES.filter((required) => required.unique).every(
    (required) =>
      indexes.some((index) => shopLinkIndexMatches(index, required)),
  );
}
