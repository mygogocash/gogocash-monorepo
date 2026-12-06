/**
 * The rollout of "one active cart per member" (#6464, fix before Part K6).
 *
 * `CommerceService.getOrCreateActiveCart` reads the member's active cart and
 * inserts one when it finds none. Without a unique index two first reads at the
 * same moment both insert, and the member is left with two active carts. This
 * partial unique index makes the second insert fail with a duplicate-key error,
 * and the service then returns the cart that won.
 *
 * The index is NOT declared in `cart.schema.ts`. `MongooseModule.forRoot` in
 * `app.module.ts` leaves Mongoose `autoIndex` on, so a schema index is built by
 * every API start. A unique build over live data that already holds a duplicate
 * fails at boot where nobody reads it. The release order is: count the
 * duplicates (this migration's dry run), clean them up, then apply.
 *
 * Unlike a plain read index, a unique index can fail to build because of the
 * data. So this migration lists the members with more than one active cart
 * first, and refuses to build while any exist.
 */
export const ACTIVE_CART_INDEX = {
  collection: 'commerce_carts',
  name: 'uniq_commerce_cart_active_user',
  key: { user_id: 1 },
  partialFilterExpression: { status: 'active' },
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

type ActiveCartIndexCollection = {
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
    toArray(): Promise<Array<{ _id: unknown; cartIds?: unknown[] }>>;
  };
};

export type ActiveCartIndexDatabase = {
  collection(name: string): ActiveCartIndexCollection;
};

type ActiveCartIndexAction =
  'ready' | 'missing' | 'created' | 'conflict' | 'blocked';

/** A member who holds more than one active cart: the shape the index forbids. */
export type DuplicateActiveCarts = {
  userId: string;
  cartIds: string[];
};

function sameKey(
  actual: Record<string, number> | undefined,
  expected: Record<string, number>,
): boolean {
  return JSON.stringify(actual ?? {}) === JSON.stringify(expected);
}

/**
 * Only an index that enforces the rule counts as ready: the exact key,
 * `unique: true`, the exact partial filter, no TTL, no special collation, and
 * not hidden. A same-key index without these leaves the race open.
 */
function enforcesOneActiveCart(index: IndexRow): boolean {
  return (
    sameKey(index.key, ACTIVE_CART_INDEX.key) &&
    index.unique === true &&
    index.hidden !== true &&
    JSON.stringify(index.partialFilterExpression ?? null) ===
      JSON.stringify(ACTIVE_CART_INDEX.partialFilterExpression) &&
    index.expireAfterSeconds === undefined &&
    (index.collation === undefined || index.collation.locale === 'simple')
  );
}

async function collectionIndexes(collection: ActiveCartIndexCollection) {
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
 * Every member with more than one active cart, with the ids of those carts
 * (oldest first by `_id`). Read-only. Runs in both the dry run and apply, so an
 * operator always sees the blocking data before anything is attempted.
 */
async function findDuplicateActiveCarts(
  database: ActiveCartIndexDatabase,
): Promise<DuplicateActiveCarts[]> {
  const rows = await database
    .collection(ACTIVE_CART_INDEX.collection)
    .aggregate([
      { $match: { status: 'active' } },
      { $sort: { _id: 1 } },
      { $group: { _id: '$user_id', cartIds: { $push: '$_id' } } },
      { $match: { 'cartIds.1': { $exists: true } } },
      { $sort: { _id: 1 } },
    ])
    .toArray();

  return rows.map((row) => ({
    userId: String(row._id),
    cartIds: (Array.isArray(row.cartIds) ? row.cartIds : []).map((id) =>
      String(id),
    ),
  }));
}

/** Operator-readable lines for the members whose carts must be cleaned up. */
export function formatDuplicateActiveCarts(
  duplicates: DuplicateActiveCarts[],
): string {
  return duplicates
    .map(
      (duplicate) =>
        `  user_id=${duplicate.userId} active carts ${duplicate.cartIds.join(', ')}`,
    )
    .join('\n');
}

export async function migrateActiveCartIndex(
  database: ActiveCartIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(ACTIVE_CART_INDEX.collection);
  const duplicates = await findDuplicateActiveCarts(database);
  const indexes = await collectionIndexes(collection);
  const existing = indexes.find(enforcesOneActiveCart);
  const named = indexes.find((index) => index.name === ACTIVE_CART_INDEX.name);

  const report = (action: ActiveCartIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    membersWithDuplicateActiveCarts: duplicates.length,
    duplicates,
    index: {
      collection: ACTIVE_CART_INDEX.collection,
      name: ACTIVE_CART_INDEX.name,
      ready,
      action,
    },
  });

  // Already enforced. The index cannot have admitted duplicates, so there are
  // none to report.
  if (existing) return report('ready', true);

  // Refuse to build over data that breaks the rule. The build would fail with
  // an opaque E11000 anyway; the operator must clean up each member first.
  if (duplicates.length > 0) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${ACTIVE_CART_INDEX.name}: ${duplicates.length} member(s) hold more than one active cart. Clean up each one before applying:\n${formatDuplicateActiveCarts(duplicates)}`,
    );
  }

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${ACTIVE_CART_INDEX.name} already exists on ${ACTIVE_CART_INDEX.collection} with different options and does not enforce one active cart per member; resolve it in a reviewed change window before applying.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(ACTIVE_CART_INDEX.key, {
      name: ACTIVE_CART_INDEX.name,
      unique: true,
      partialFilterExpression: ACTIVE_CART_INDEX.partialFilterExpression,
    });
  } catch (error) {
    // A cart inserted between the duplicate count and the build, or a second
    // runner, can make the create fail. Re-read and accept only an index that
    // enforces the rule; anything else throws.
    createError = error;
  }

  const verified = (await collectionIndexes(collection)).find(
    enforcesOneActiveCart,
  );
  if (!verified) {
    if (createError) throw createError;
    throw new Error(
      `Index ${ACTIVE_CART_INDEX.name} on ${ACTIVE_CART_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
