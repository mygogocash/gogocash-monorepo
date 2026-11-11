import { isDeepStrictEqual } from 'node:util';

import { NOTIFICATION_SKIP_COUNT_COLLECTION } from './schemas/notification-skip-count.schema';

/**
 * The unique key the skip counter needs (#5813): `{ day, event_key, channel,
 * reason }` on `notification_skip_counts`.
 *
 * Not declared on `NotificationSkipCountSchema`, whose `autoIndex` is off,
 * because a deploy never builds a new index (the repo rule): this migration is
 * the only path that creates it. It also stands in for a switch. Until the key
 * exists the skip counter writes nothing (it fails closed, see
 * `NotificationSkipCounterService`) and the counts route answers
 * `skips_recorded: false`, so running this in an environment is what starts
 * skips being counted there.
 *
 * The key is unique so that `$inc` on an upsert is one document per key even
 * when two first skips race: the loser's upsert is retried by the server and
 * increments the winner's document. Without it both could insert.
 *
 * Additive only: it never drops or rewrites an index, and it creates the
 * collection when it is absent. A same-name index on other fields, or the same
 * fields with other options (not unique, partial, sparse, ...), is a conflict
 * for a reviewed repair. The same shape as `email-count-index.migration.ts`.
 *
 *   npm run migrate:notification-skip-count-index -w gogocash-api   # dry run
 *   npm run migrate:notification-skip-count-index -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 */
export const NOTIFICATION_SKIP_COUNT_INDEX_NAME =
  'notification_skip_count_unique_v1';

/** Key order matters: the counts read leads with `day`, so it is the prefix. */
export const NOTIFICATION_SKIP_COUNT_INDEX_KEY: Readonly<
  Record<string, 1 | -1>
> = { day: 1, event_key: 1, channel: 1, reason: 1 };

export type NotificationSkipCountIndexInfo = {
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
 * The same fields in the same order. `isDeepStrictEqual` on the objects alone
 * ignores key order, and `{ event_key, day, ... }` cannot serve the read that
 * this key's `day` prefix serves.
 */
function sameKey(key: Record<string, unknown> | undefined): boolean {
  return isDeepStrictEqual(
    Object.entries(key ?? {}),
    Object.entries(NOTIFICATION_SKIP_COUNT_INDEX_KEY),
  );
}

/**
 * The unique key on exactly these fields in this order, with no option that
 * narrows, hides or expires it. Any name.
 */
function requiredIndex(index: NotificationSkipCountIndexInfo): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    sameKey(index.key) &&
    index.unique === true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.partialFilterExpression === undefined &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}

export type NotificationSkipCountIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: { name: string; unique: true },
  ): Promise<unknown>;
  /** `maxTimeMS` is an optional server-side limit on listing the indexes. */
  indexes(options?: {
    maxTimeMS?: number;
  }): Promise<NotificationSkipCountIndexInfo[]>;
};

export type NotificationSkipCountIndexDatabase = {
  collection(name: string): NotificationSkipCountIndexCollection;
};

export type NotificationSkipCountIndexMigrationRow = {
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

/**
 * A collection that does not exist yet has no indexes. Any other error is
 * real. With no `options` the indexes are listed with no argument at all, as
 * the migration always did; a caller that must not hold a connection (the skip
 * counter's writer) passes a `maxTimeMS`.
 */
async function collectionIndexes(
  collection: Pick<NotificationSkipCountIndexCollection, 'indexes'>,
  options?: { maxTimeMS?: number },
): Promise<NotificationSkipCountIndexInfo[]> {
  try {
    return await (options ? collection.indexes(options) : collection.indexes());
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

/**
 * Dry run by default: reports `missing` or `conflict` without writing. Apply
 * creates the key only when it is absent and collides with no other index,
 * then reads it back before calling it ready.
 */
export async function migrateNotificationSkipCountIndex(
  database: NotificationSkipCountIndexDatabase,
  options: { apply: boolean },
): Promise<{
  indexes: NotificationSkipCountIndexMigrationRow[];
  ready: boolean;
}> {
  const row = (
    action: NotificationSkipCountIndexMigrationRow['action'],
    ready: boolean,
  ): NotificationSkipCountIndexMigrationRow => ({
    action,
    collection: NOTIFICATION_SKIP_COUNT_COLLECTION,
    name: NOTIFICATION_SKIP_COUNT_INDEX_NAME,
    ready,
  });
  const collection = database.collection(NOTIFICATION_SKIP_COUNT_COLLECTION);
  const indexes = await collectionIndexes(collection);

  const report = (): NotificationSkipCountIndexMigrationRow => {
    if (indexes.some(requiredIndex)) return row('ready', true);
    const clash = indexes.some(
      (index) =>
        index.name === NOTIFICATION_SKIP_COUNT_INDEX_NAME || sameKey(index.key),
    );
    return clash ? row('conflict', false) : row('missing', false);
  };
  const found = report();
  if (found.action !== 'missing' || !options.apply) {
    return { indexes: [found], ready: found.ready };
  }

  await collection.createIndex(
    { ...NOTIFICATION_SKIP_COUNT_INDEX_KEY },
    { name: NOTIFICATION_SKIP_COUNT_INDEX_NAME, unique: true },
  );
  const verified = (await collectionIndexes(collection)).some(requiredIndex);
  if (!verified) {
    throw new Error(
      `Index ${NOTIFICATION_SKIP_COUNT_INDEX_NAME} on ${NOTIFICATION_SKIP_COUNT_COLLECTION} could not be verified after creation.`,
    );
  }
  return { indexes: [row('created', true)], ready: true };
}

/**
 * True when the collection holds the unique key, under any name. A collection
 * that does not exist yet has none. Any other error (a closed socket, a
 * timeout) is thrown, never read as "not set up". `options.maxTimeMS` puts a
 * server-side time limit on the listing (#6111 review).
 */
export async function notificationSkipCountIndexReady(
  collection: Pick<NotificationSkipCountIndexCollection, 'indexes'>,
  options?: { maxTimeMS?: number },
): Promise<boolean> {
  return (await collectionIndexes(collection, options)).some(requiredIndex);
}
