import mongoose from 'mongoose';
/**
 * Idempotent rollout of the "one Telegram identity → at most one user" unique
 * index (#620B).
 *
 * `id_telegram` is the ONLY thing a verified Telegram callback is resolved
 * against (see `finalizeTelegramLogin` in `src/auth/auth.service.ts`). Until
 * this index exists, two users can each hold the same Telegram id and a single
 * genuine login lands in whichever document Mongo returns first — an account
 * takeover that needs no forged signature. The schema declares the index for
 * fresh databases; this migration adds it to existing ones.
 *
 * A unique index can FAIL TO BUILD because of the data already in the
 * collection, so this reports conflicting users FIRST and refuses to attempt
 * the build while any exist: an operator needs to know which two users share an
 * identity (and decide who keeps it) rather than read an opaque E11000 from a
 * half-finished migration. Deliberately mirrors
 * `mycashback-link-index.migration.ts`.
 */

/**
 * The partial filter is load-bearing, not an optimisation. Accounts created
 * through Firebase/LINE/MiniPay leave `id_telegram` absent or set to the empty
 * string, so a plain `unique: true` would admit the first such user and reject
 * every one after it. `$type: 'string'` pins the field so a legacy non-string
 * value (which sorts above `''` in BSON order) cannot be pulled into the index
 * by `$gt` alone.
 */
export const TELEGRAM_ID_INDEX = {
  collection: 'users',
  name: 'uniq_user_id_telegram',
  key: { id_telegram: 1 },
  partialFilterExpression: {
    id_telegram: { $type: 'string', $gt: '' },
  },
} as const;

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  hidden?: boolean;
  sparse?: boolean;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type TelegramIdIndexCollection = {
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
    toArray(): Promise<Array<{ _id: unknown; userIds?: unknown[] }>>;
  };
};

export type TelegramIdIndexDatabase = {
  collection(name: string): TelegramIdIndexCollection;
};

type TelegramIdIndexAction =
  'ready' | 'missing' | 'created' | 'conflict' | 'blocked';

/** Two or more users bound to the same Telegram id — the takeover shape. */
export type TelegramIdConflict = {
  telegramId: string;
  userIds: string[];
};

function sameKey(
  actual: Record<string, number> | undefined,
  expected: Record<string, number>,
): boolean {
  return JSON.stringify(actual ?? {}) === JSON.stringify(expected);
}

/**
 * Only an index that actually enforces the guarantee counts as ready: the exact
 * key, `unique: true`, and the exact partial filter. A same-key non-unique index
 * (or one filtered differently) would silently leave the takeover open.
 */
function enforcesUniqueness(index: IndexRow): boolean {
  return (
    sameKey(index.key, TELEGRAM_ID_INDEX.key) &&
    index.unique === true &&
    JSON.stringify(index.partialFilterExpression ?? null) ===
      JSON.stringify(TELEGRAM_ID_INDEX.partialFilterExpression) &&
    index.expireAfterSeconds === undefined &&
    (index.collation === undefined || index.collation.locale === 'simple')
  );
}

async function collectionIndexes(collection: TelegramIdIndexCollection) {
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

/**
 * Every Telegram id held by more than one user. Runs in both dry-run and apply
 * so an operator always sees the blocking data before anything is attempted.
 */
export async function findTelegramIdConflicts(
  database: TelegramIdIndexDatabase,
): Promise<TelegramIdConflict[]> {
  const rows = await database
    .collection(TELEGRAM_ID_INDEX.collection)
    .aggregate([
      { $match: TELEGRAM_ID_INDEX.partialFilterExpression },
      {
        $group: {
          _id: '$id_telegram',
          userIds: mongoose.trusted({ $addToSet: '$_id' }),
        },
      },
      { $match: { 'userIds.1': mongoose.trusted({ $exists: true }) } },
      { $sort: { _id: 1 } },
    ])
    .toArray();

  return rows.map((row) => ({
    telegramId: String(row._id),
    userIds: (Array.isArray(row.userIds) ? row.userIds : [])
      .map((id) => String(id))
      .sort(),
  }));
}

/** Operator-readable rendering of the users that must be resolved by hand. */
export function formatTelegramIdConflicts(
  conflicts: TelegramIdConflict[],
): string {
  return conflicts
    .map(
      (conflict) =>
        `  id_telegram=${conflict.telegramId} held by users ${conflict.userIds.join(', ')}`,
    )
    .join('\n');
}

export async function migrateTelegramIdIndex(
  database: TelegramIdIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(TELEGRAM_ID_INDEX.collection);
  const conflicts = await findTelegramIdConflicts(database);
  const indexes = await collectionIndexes(collection);
  const existing = indexes.find(enforcesUniqueness);
  const named = indexes.find((index) => index.name === TELEGRAM_ID_INDEX.name);

  const report = (action: TelegramIdIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    conflicts,
    index: {
      collection: TELEGRAM_ID_INDEX.collection,
      name: TELEGRAM_ID_INDEX.name,
      ready,
      action,
    },
  });

  // Already enforced. Report the conflicts anyway if any exist: the index cannot
  // have admitted them, so they predate it and mean a stale duplicate index.
  if (existing) return report('ready', true);

  // Refuse to build over data that violates the guarantee. Blocking is the point
  // — an operator must decide which user keeps each identity, and the build would
  // fail with an opaque E11000 anyway.
  if (conflicts.length > 0) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${TELEGRAM_ID_INDEX.name}: ${conflicts.length} Telegram identity(ies) are bound to more than one user. A verified Telegram login would sign into an arbitrary one of them. Resolve each one (decide which user keeps the identity) before applying:\n${formatTelegramIdConflicts(conflicts)}`,
    );
  }

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${TELEGRAM_ID_INDEX.name} already exists on ${TELEGRAM_ID_INDEX.collection} with different options and does not enforce uniqueness; resolve it in a reviewed change window before applying.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(TELEGRAM_ID_INDEX.key, {
      name: TELEGRAM_ID_INDEX.name,
      unique: true,
      partialFilterExpression: TELEGRAM_ID_INDEX.partialFilterExpression,
    });
  } catch (error) {
    // A concurrent, identical runner may win the create race. Re-read below and
    // accept only an index that truly enforces uniqueness; anything else throws.
    createError = error;
  }

  const verified = (await collectionIndexes(collection)).find(
    enforcesUniqueness,
  );
  if (!verified) {
    if (createError) throw createError;
    throw new Error(
      `Index ${TELEGRAM_ID_INDEX.name} on ${TELEGRAM_ID_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
