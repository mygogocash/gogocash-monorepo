import mongoose from 'mongoose';
/**
 * Idempotent rollout of the "one MyCashback account → at most one user" unique
 * index (#810 follow-up).
 *
 * `mycashback_linked_ids` is the ONLY thing authorising a MyCashback balance
 * deduction (see `mycashback-link.ts`). Until this index exists, two users can
 * each hold the same MyCashback id and each withdraw against the same balance —
 * the same real money paid out twice. The schema declares the index for fresh
 * databases; this migration adds it to existing ones.
 *
 * Unlike the dashboard read indexes, a unique index can FAIL TO BUILD because of
 * the data already in the collection. So this reports conflicting users FIRST and
 * refuses to attempt the build while any exist: an operator needs to know which
 * two users share an id (and decide who keeps the link) rather than read an
 * opaque E11000 from a half-finished migration.
 */

/**
 * The partial filter is load-bearing, not an optimisation. This is a multikey
 * unique index and MongoDB indexes an empty array as a single `undefined` key,
 * so a plain `unique: true` admits the first user with the `default: []` link
 * set and rejects every one after it. Indexing only documents that have at least
 * one element leaves unlinked users unconstrained. Verified against MongoDB
 * 8.0.4; `test/mycashback-link-index.e2e-spec.ts` pins the behaviour.
 */
export const MYCASHBACK_LINK_INDEX = {
  collection: 'users',
  name: 'uniq_user_mycashback_linked_id',
  key: { mycashback_linked_ids: 1 },
  partialFilterExpression: {
    'mycashback_linked_ids.0': { $exists: true },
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

type MyCashbackLinkIndexCollection = {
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

export type MyCashbackLinkIndexDatabase = {
  collection(name: string): MyCashbackLinkIndexCollection;
};

type MyCashbackLinkIndexAction =
  'ready' | 'missing' | 'created' | 'conflict' | 'blocked';

/** Two or more users holding the same MyCashback id — the double-spend shape. */
export type MyCashbackLinkConflict = {
  mycashbackId: string;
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
 * (or one filtered differently) would silently leave the double-spend open.
 */
function enforcesUniqueness(index: IndexRow): boolean {
  return (
    sameKey(index.key, MYCASHBACK_LINK_INDEX.key) &&
    index.unique === true &&
    JSON.stringify(index.partialFilterExpression ?? null) ===
      JSON.stringify(MYCASHBACK_LINK_INDEX.partialFilterExpression) &&
    index.expireAfterSeconds === undefined &&
    (index.collation === undefined || index.collation.locale === 'simple')
  );
}

async function collectionIndexes(collection: MyCashbackLinkIndexCollection) {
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
 * Every MyCashback id held by more than one user. Runs in both dry-run and apply
 * so an operator always sees the blocking data before anything is attempted.
 */
export async function findMyCashbackLinkConflicts(
  database: MyCashbackLinkIndexDatabase,
): Promise<MyCashbackLinkConflict[]> {
  const rows = await database
    .collection(MYCASHBACK_LINK_INDEX.collection)
    .aggregate([
      {
        $match: {
          'mycashback_linked_ids.0': mongoose.trusted({ $exists: true }),
        },
      },
      { $unwind: '$mycashback_linked_ids' },
      {
        $group: {
          _id: '$mycashback_linked_ids',
          userIds: mongoose.trusted({ $addToSet: '$_id' }),
        },
      },
      { $match: { 'userIds.1': mongoose.trusted({ $exists: true }) } },
      { $sort: { _id: 1 } },
    ])
    .toArray();

  return rows.map((row) => ({
    mycashbackId: String(row._id),
    userIds: (Array.isArray(row.userIds) ? row.userIds : [])
      .map((id) => String(id))
      .sort(),
  }));
}

/** Operator-readable rendering of the users that must be resolved by hand. */
export function formatMyCashbackLinkConflicts(
  conflicts: MyCashbackLinkConflict[],
): string {
  return conflicts
    .map(
      (conflict) =>
        `  mycashback_id=${conflict.mycashbackId} held by users ${conflict.userIds.join(', ')}`,
    )
    .join('\n');
}

export async function migrateMyCashbackLinkIndex(
  database: MyCashbackLinkIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(MYCASHBACK_LINK_INDEX.collection);
  const conflicts = await findMyCashbackLinkConflicts(database);
  const indexes = await collectionIndexes(collection);
  const existing = indexes.find(enforcesUniqueness);
  const named = indexes.find(
    (index) => index.name === MYCASHBACK_LINK_INDEX.name,
  );

  const report = (action: MyCashbackLinkIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    conflicts,
    index: {
      collection: MYCASHBACK_LINK_INDEX.collection,
      name: MYCASHBACK_LINK_INDEX.name,
      ready,
      action,
    },
  });

  // Already enforced. Report the conflicts anyway if any exist: the index cannot
  // have admitted them, so they predate it and mean a stale duplicate index.
  if (existing) return report('ready', true);

  // Refuse to build over data that violates the guarantee. Blocking is the point
  // — an operator must decide which user keeps each link, and the build would
  // fail with an opaque E11000 anyway.
  if (conflicts.length > 0) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${MYCASHBACK_LINK_INDEX.name}: ${conflicts.length} MyCashback account(s) are linked to more than one user. Money can be withdrawn twice against each. Resolve each one (decide which user keeps the link) before applying:\n${formatMyCashbackLinkConflicts(conflicts)}`,
    );
  }

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${MYCASHBACK_LINK_INDEX.name} already exists on ${MYCASHBACK_LINK_INDEX.collection} with different options and does not enforce uniqueness; resolve it in a reviewed change window before applying.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(MYCASHBACK_LINK_INDEX.key, {
      name: MYCASHBACK_LINK_INDEX.name,
      unique: true,
      partialFilterExpression: MYCASHBACK_LINK_INDEX.partialFilterExpression,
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
      `Index ${MYCASHBACK_LINK_INDEX.name} on ${MYCASHBACK_LINK_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
