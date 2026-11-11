import mongoose from 'mongoose';
import { WITHDRAW_METHOD_IDENTITY_INDEX } from './schemas/withdrawMethod.schema';

export { WITHDRAW_METHOD_IDENTITY_INDEX };

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type WithdrawMethodIndexCollection = {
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
    toArray(): Promise<
      Array<{
        _id?: { user_id?: unknown; account_no?: unknown };
        methodIds?: unknown[];
      }>
    >;
  };
};

export type WithdrawMethodIndexDatabase = {
  collection(name: string): WithdrawMethodIndexCollection;
};

type WithdrawMethodIndexAction =
  'ready' | 'missing' | 'created' | 'conflict' | 'blocked';

export type WithdrawMethodIdentityConflict = {
  userId: string;
  maskedAccountNo: string;
  methodIds: string[];
};

function sameDocument(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual ?? null) === JSON.stringify(expected);
}

function enforcesIdentity(index: IndexRow): boolean {
  return (
    sameDocument(index.key, WITHDRAW_METHOD_IDENTITY_INDEX.key) &&
    index.unique === true &&
    sameDocument(
      index.partialFilterExpression,
      WITHDRAW_METHOD_IDENTITY_INDEX.partialFilterExpression,
    ) &&
    index.sparse !== true &&
    index.expireAfterSeconds === undefined &&
    (index.collation === undefined || index.collation.locale === 'simple')
  );
}

async function collectionIndexes(
  collection: WithdrawMethodIndexCollection,
): Promise<IndexRow[]> {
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

function maskAccountNumber(value: unknown): string {
  const accountNo = typeof value === 'string' ? value : '';
  const suffix = accountNo.length > 4 ? accountNo.slice(-4) : '';
  return `${'*'.repeat(Math.max(0, accountNo.length - suffix.length))}${suffix}`;
}

export async function findWithdrawMethodIdentityConflicts(
  database: WithdrawMethodIndexDatabase,
): Promise<WithdrawMethodIdentityConflict[]> {
  const rows = await database
    .collection(WITHDRAW_METHOD_IDENTITY_INDEX.collection)
    .aggregate([
      { $match: WITHDRAW_METHOD_IDENTITY_INDEX.partialFilterExpression },
      {
        $group: {
          _id: { user_id: '$user_id', account_no: '$account_no' },
          methodIds: mongoose.trusted({ $addToSet: '$_id' }),
        },
      },
      { $match: { 'methodIds.1': mongoose.trusted({ $exists: true }) } },
      { $sort: { '_id.user_id': 1, '_id.account_no': 1 } },
    ])
    .toArray();

  return rows.map((row) => ({
    userId: String(row._id?.user_id ?? ''),
    maskedAccountNo: maskAccountNumber(row._id?.account_no),
    methodIds: (Array.isArray(row.methodIds) ? row.methodIds : [])
      .map((id) => String(id))
      .sort(),
  }));
}

export function formatWithdrawMethodIdentityConflicts(
  conflicts: WithdrawMethodIdentityConflict[],
): string {
  return conflicts
    .map(
      (conflict) =>
        `  user=${conflict.userId} account=${conflict.maskedAccountNo} methods=${conflict.methodIds.join(', ')}`,
    )
    .join('\n');
}

export async function migrateWithdrawMethodIdentityIndex(
  database: WithdrawMethodIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(
    WITHDRAW_METHOD_IDENTITY_INDEX.collection,
  );
  const conflicts = await findWithdrawMethodIdentityConflicts(database);
  const indexes = await collectionIndexes(collection);
  const existing = indexes.find(enforcesIdentity);
  const named = indexes.find(
    (index) => index.name === WITHDRAW_METHOD_IDENTITY_INDEX.name,
  );

  const report = (action: WithdrawMethodIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    conflicts,
    index: {
      collection: WITHDRAW_METHOD_IDENTITY_INDEX.collection,
      name: WITHDRAW_METHOD_IDENTITY_INDEX.name,
      ready,
      action,
    },
  });

  if (existing) return report('ready', true);

  // Audit only: duplicate ownership is a money-sensitive product decision.
  // Never choose a winner, merge, update, or delete payout methods here.
  if (conflicts.length > 0) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${WITHDRAW_METHOD_IDENTITY_INDEX.name}: ${conflicts.length} duplicate per-user payout method identity conflict(s) require manual review. No records were changed:\n${formatWithdrawMethodIdentityConflicts(conflicts)}`,
    );
  }

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${WITHDRAW_METHOD_IDENTITY_INDEX.name} already exists on ${WITHDRAW_METHOD_IDENTITY_INDEX.collection} with different options; review it in a change window before applying.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(WITHDRAW_METHOD_IDENTITY_INDEX.key, {
      name: WITHDRAW_METHOD_IDENTITY_INDEX.name,
      unique: true,
      partialFilterExpression:
        WITHDRAW_METHOD_IDENTITY_INDEX.partialFilterExpression,
    });
  } catch (error) {
    createError = error;
  }

  // Accept a concurrent identical runner only after the catalog proves the
  // exact unique contract now exists.
  const verified = (await collectionIndexes(collection)).find(enforcesIdentity);
  if (!verified) {
    if (createError) throw createError;
    throw new Error(
      `Index ${WITHDRAW_METHOD_IDENTITY_INDEX.name} on ${WITHDRAW_METHOD_IDENTITY_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
