import mongoose from 'mongoose';
import { PUSH_DEVICE_TOKEN_INDEX } from './schemas/push-device.schema';

export { PUSH_DEVICE_TOKEN_INDEX };

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type PushDeviceIndexCollection = {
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
      Array<{ _id?: { token?: unknown }; deviceIds?: unknown[] }>
    >;
  };
};

export type PushDeviceIndexDatabase = {
  collection(name: string): PushDeviceIndexCollection;
};

type PushDeviceIndexAction =
  'ready' | 'missing' | 'created' | 'conflict' | 'blocked';

/**
 * Two or more device rows sharing one token.
 *
 * `token` is redacted to a length-preserving mask. A push token is a bearer
 * credential for one installation — printing it into an operator log or a CI
 * artefact would hand anyone reading that log the ability to send a
 * notification to a member's phone.
 */
export type PushDeviceTokenConflict = {
  maskedToken: string;
  deviceIds: string[];
};

function sameDocument(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual ?? null) === JSON.stringify(expected);
}

function enforcesTokenIdentity(index: IndexRow): boolean {
  return (
    sameDocument(index.key, PUSH_DEVICE_TOKEN_INDEX.key) &&
    index.unique === true &&
    sameDocument(
      index.partialFilterExpression,
      PUSH_DEVICE_TOKEN_INDEX.partialFilterExpression,
    ) &&
    index.sparse !== true &&
    index.expireAfterSeconds === undefined &&
    (index.collation === undefined || index.collation.locale === 'simple')
  );
}

async function collectionIndexes(
  collection: PushDeviceIndexCollection,
): Promise<IndexRow[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    const mongoError = error as { code?: number; codeName?: string };
    // A collection that does not exist yet simply has no indexes; a first-time
    // apply then creates it.
    if (mongoError.code === 26 || mongoError.codeName === 'NamespaceNotFound') {
      return [];
    }
    throw error;
  }
}

function maskToken(value: unknown): string {
  const token = typeof value === 'string' ? value : '';
  const suffix = token.length > 6 ? token.slice(-6) : '';
  return `${'*'.repeat(Math.max(0, token.length - suffix.length))}${suffix}`;
}

async function findPushDeviceTokenConflicts(
  database: PushDeviceIndexDatabase,
): Promise<PushDeviceTokenConflict[]> {
  const rows = await database
    .collection(PUSH_DEVICE_TOKEN_INDEX.collection)
    .aggregate([
      { $match: PUSH_DEVICE_TOKEN_INDEX.partialFilterExpression },
      {
        $group: {
          _id: { token: '$token' },
          deviceIds: mongoose.trusted({ $addToSet: '$_id' }),
        },
      },
      { $match: { 'deviceIds.1': mongoose.trusted({ $exists: true }) } },
      { $sort: { '_id.token': 1 } },
    ])
    .toArray();

  return rows.map((row) => ({
    maskedToken: maskToken(row._id?.token),
    deviceIds: (Array.isArray(row.deviceIds) ? row.deviceIds : [])
      .map((id) => String(id))
      .sort(),
  }));
}

export function formatPushDeviceTokenConflicts(
  conflicts: PushDeviceTokenConflict[],
): string {
  return conflicts
    .map(
      (conflict) =>
        `  token=${conflict.maskedToken} devices=${conflict.deviceIds.join(', ')}`,
    )
    .join('\n');
}

/**
 * Audit, then optionally create, the unique `token` index on `pushdevices`.
 *
 * `autoIndex: false` on `PushDevice` means a deploy never builds this index, so
 * an operator must run this. Dry-run is the default and changes nothing.
 *
 * Duplicate tokens are reported and never resolved here: choosing which of two
 * rows owns a device decides who receives that device's notifications, which is
 * an operator decision, not a migration's. In practice the collection is new,
 * so the audit should come back empty — the check exists so a re-run after a
 * period of writing WITHOUT the index still cannot silently pick a winner.
 */
export async function migratePushDeviceTokenIndex(
  database: PushDeviceIndexDatabase,
  options: { apply: boolean },
) {
  const collection = database.collection(PUSH_DEVICE_TOKEN_INDEX.collection);
  const conflicts = await findPushDeviceTokenConflicts(database);
  const indexes = await collectionIndexes(collection);
  const existing = indexes.find(enforcesTokenIdentity);
  const named = indexes.find(
    (index) => index.name === PUSH_DEVICE_TOKEN_INDEX.name,
  );

  const report = (action: PushDeviceIndexAction, ready: boolean) => ({
    applied: options.apply,
    ready,
    conflicts,
    index: {
      collection: PUSH_DEVICE_TOKEN_INDEX.collection,
      name: PUSH_DEVICE_TOKEN_INDEX.name,
      ready,
      action,
    },
  });

  if (existing) return report('ready', true);

  if (conflicts.length > 0) {
    if (!options.apply) return report('blocked', false);
    throw new Error(
      `Cannot create ${PUSH_DEVICE_TOKEN_INDEX.name}: ${conflicts.length} duplicate push device token(s) require manual review. No records were changed:\n${formatPushDeviceTokenConflicts(conflicts)}`,
    );
  }

  if (named) {
    if (!options.apply) return report('conflict', false);
    throw new Error(
      `Index ${PUSH_DEVICE_TOKEN_INDEX.name} already exists on ${PUSH_DEVICE_TOKEN_INDEX.collection} with different options; review it in a change window before applying.`,
    );
  }

  if (!options.apply) return report('missing', false);

  let createError: unknown;
  try {
    await collection.createIndex(PUSH_DEVICE_TOKEN_INDEX.key, {
      name: PUSH_DEVICE_TOKEN_INDEX.name,
      unique: true,
      partialFilterExpression: PUSH_DEVICE_TOKEN_INDEX.partialFilterExpression,
    });
  } catch (error) {
    createError = error;
  }

  // Accept a concurrent identical runner only after the catalog proves the
  // exact unique contract now exists.
  const verified = (await collectionIndexes(collection)).find(
    enforcesTokenIdentity,
  );
  if (!verified) {
    if (createError) throw createError;
    throw new Error(
      `Index ${PUSH_DEVICE_TOKEN_INDEX.name} on ${PUSH_DEVICE_TOKEN_INDEX.collection} could not be verified after creation.`,
    );
  }

  return report(createError ? 'ready' : 'created', true);
}
