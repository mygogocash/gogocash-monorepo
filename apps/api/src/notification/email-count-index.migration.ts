import { isDeepStrictEqual } from 'node:util';

/**
 * The indexes Transactional emails' 30-day counts read (#5723 slice 2.3,
 * `GET /admin/emails/counts`).
 *
 * - `notificationdeliveries` `{ event_key: 1, channel: 1, createdAt: -1 }`:
 *   new. Not declared on `NotificationDeliverySchema`, whose autoIndex is on,
 *   because a deploy never builds a new index (the repo rule): this migration
 *   is the only path that creates it. Until it exists the counts route
 *   answers 503 `EMAIL_COUNTS_INDEX_NOT_READY` instead of scanning the ledger.
 * - `opsalertdeliveries` `{ event_key: 1, createdAt: -1 }`: declared on
 *   `OpsAlertDeliverySchema` and built at deploy; checked here, and built
 *   under Mongoose's own name when it is somehow missing.
 *
 * Additive only: it never drops or rewrites an index. A same-name index on
 * other fields, or the same fields with other options, is a conflict for a
 * reviewed repair. The same shape as `partner-order-notice-index.migration.ts`.
 *
 *   npm run migrate:email-count-index -w gogocash-api            # dry run
 *   npm run migrate:email-count-index -w gogocash-api -- --apply \
 *     --confirm-target=<hosts>/<database>
 */
export type RequiredEmailCountIndex = {
  collection: string;
  name: string;
  key: Readonly<Record<string, 1 | -1>>;
};

export type EmailCountIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

export const EMAIL_COUNT_REQUIRED_INDEXES: readonly RequiredEmailCountIndex[] =
  [
    {
      collection: 'notificationdeliveries',
      name: 'event_key_1_channel_1_createdAt_-1',
      key: { event_key: 1, channel: 1, createdAt: -1 },
    },
    {
      collection: 'opsalertdeliveries',
      name: 'event_key_1_createdAt_-1',
      key: { event_key: 1, createdAt: -1 },
    },
  ];

const [MEMBER_INDEX, OPS_INDEX] = EMAIL_COUNT_REQUIRED_INDEXES;

/**
 * The same fields in the same order. `isDeepStrictEqual` on the objects alone
 * ignores key order, and `{ channel, event_key, createdAt }` cannot serve a
 * read that this index's prefix serves.
 */
function sameKey(
  key: Record<string, unknown> | undefined,
  required: Readonly<Record<string, 1 | -1>>,
): boolean {
  return isDeepStrictEqual(Object.entries(key ?? {}), Object.entries(required));
}

/** The fields in this order, with no option that narrows or hides the index. Any name. */
function plainIndexOn(
  index: EmailCountIndexInfo,
  required: RequiredEmailCountIndex,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    sameKey(index.key, required.key) &&
    index.unique !== true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.partialFilterExpression === undefined &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}

export type EmailCountIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: { name: string },
  ): Promise<unknown>;
  indexes(): Promise<EmailCountIndexInfo[]>;
};

export type EmailCountIndexDatabase = {
  collection(name: string): EmailCountIndexCollection;
};

export type EmailCountIndexMigrationRow = {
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
  collection: Pick<EmailCountIndexCollection, 'indexes'>,
): Promise<EmailCountIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

/**
 * Dry run by default: reports `missing` or `conflict` without writing. Apply
 * creates only an index that is absent and collides with no other, then
 * reads it back before calling it ready.
 */
export async function migrateEmailCountIndexes(
  database: EmailCountIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: EmailCountIndexMigrationRow[]; ready: boolean }> {
  const reports: EmailCountIndexMigrationRow[] = [];
  for (const required of EMAIL_COUNT_REQUIRED_INDEXES) {
    const row = (
      action: EmailCountIndexMigrationRow['action'],
      ready: boolean,
    ): EmailCountIndexMigrationRow => ({
      action,
      collection: required.collection,
      name: required.name,
      ready,
    });
    const collection = database.collection(required.collection);
    const indexes = await collectionIndexes(collection);
    if (indexes.some((index) => plainIndexOn(index, required))) {
      reports.push(row('ready', true));
      continue;
    }
    const clash = indexes.some(
      (index) =>
        index.name === required.name || sameKey(index.key, required.key),
    );
    if (clash) {
      reports.push(row('conflict', false));
      continue;
    }
    if (!options.apply) {
      reports.push(row('missing', false));
      continue;
    }
    await collection.createIndex({ ...required.key }, { name: required.name });
    const verified = (await collectionIndexes(collection)).some((index) =>
      plainIndexOn(index, required),
    );
    if (!verified) {
      throw new Error(
        `Index ${required.name} on ${required.collection} could not be verified after creation.`,
      );
    }
    reports.push(row('created', true));
  }
  return { indexes: reports, ready: reports.every((entry) => entry.ready) };
}

/**
 * True when the member ledger holds its count index, under any name. A
 * collection that does not exist yet has none.
 */
export async function memberCountIndexReady(
  collection: Pick<EmailCountIndexCollection, 'indexes'>,
): Promise<boolean> {
  return (await collectionIndexes(collection)).some((index) =>
    plainIndexOn(index, MEMBER_INDEX),
  );
}

/** The same for the ops alert ledger's event index. */
export async function opsCountIndexReady(
  collection: Pick<EmailCountIndexCollection, 'indexes'>,
): Promise<boolean> {
  return (await collectionIndexes(collection)).some((index) =>
    plainIndexOn(index, OPS_INDEX),
  );
}

/**
 * True when both ledgers hold their count index, under any name. A
 * collection that does not exist yet has none.
 */
export async function emailCountIndexesReady(collections: {
  member: Pick<EmailCountIndexCollection, 'indexes'>;
  ops: Pick<EmailCountIndexCollection, 'indexes'>;
}): Promise<boolean> {
  const [member, ops] = await Promise.all([
    memberCountIndexReady(collections.member),
    opsCountIndexReady(collections.ops),
  ]);
  return member && ops;
}
