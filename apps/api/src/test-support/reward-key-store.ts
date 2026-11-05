import { Types } from 'mongoose';

/**
 * #5484: in-memory doubles of the two reward key collections
 * (`reward_key_refusals`, `reward_key_releases`) that honour their unique
 * index on `idempotency_key`: an upsert never overwrites the first record
 * (`$setOnInsert`), and a second release of a key fails with Mongo's
 * duplicate key error (11000). Reads answer however the caller finishes the
 * query (`.session()`, `.lean()`, `.exec()`), and record whether they ran in
 * a session, so a spec can prove a grant reads the release inside its
 * transaction.
 */

type Row = Record<string, unknown>;

type KeyQuery = {
  lean: () => KeyQuery;
  session: (session: unknown) => KeyQuery;
  exec: () => Promise<Row | null>;
};

export type RewardKeyRead = { key: unknown; inSession: boolean };

function duplicateKeyError(): Error {
  return Object.assign(new Error('E11000 duplicate key error'), {
    code: 11000,
  });
}

function keyQuery(
  rows: Row[],
  filter: Row,
  options: { session?: unknown } | undefined,
  reads: RewardKeyRead[],
): KeyQuery {
  let inSession = options?.session != null;
  const chain: KeyQuery = {
    lean: () => chain,
    session: (session) => {
      inSession = session != null;
      return chain;
    },
    exec: async () => {
      reads.push({ key: filter.idempotency_key, inSession });
      const hit = rows.find(
        (row) => row.idempotency_key === filter.idempotency_key,
      );
      return hit ? { ...hit } : null;
    },
  };
  return chain;
}

export function fakeRewardKeyStore() {
  const refusals: Row[] = [];
  const releases: Row[] = [];
  const releaseReads: RewardKeyRead[] = [];
  const refusalReads: RewardKeyRead[] = [];
  const failures: {
    /** The next refusal upsert rejects with this. */
    refusalWrite?: unknown;
    /** createIndexes on the refusal collection rejects with this. */
    refusalIndexes?: unknown;
  } = {};
  const refusalWrites: Array<{ filter: Row; update: Row; options: Row }> = [];
  /** The session each release was written in, so a rollback undoes only its own. */
  const releaseSessions = new WeakMap<Row, unknown>();

  const refusalModel = {
    createIndexes: async () => {
      if (failures.refusalIndexes !== undefined) {
        const error = failures.refusalIndexes;
        failures.refusalIndexes = undefined;
        throw error;
      }
    },
    updateOne: (filter: Row, update: Row, options: Row) => ({
      exec: async () => {
        refusalWrites.push({ filter, update, options });
        if (failures.refusalWrite !== undefined) {
          const error = failures.refusalWrite;
          failures.refusalWrite = undefined;
          throw error;
        }
        const existing = refusals.find(
          (row) => row.idempotency_key === filter.idempotency_key,
        );
        if (existing) return { matchedCount: 1, upsertedCount: 0 };
        if (options?.upsert !== true) {
          return { matchedCount: 0, upsertedCount: 0 };
        }
        const onInsert = (update.$setOnInsert ?? {}) as Row;
        refusals.push({
          _id: new Types.ObjectId(),
          idempotency_key: filter.idempotency_key,
          ...onInsert,
        });
        return { matchedCount: 0, upsertedCount: 1 };
      },
    }),
    findOne: (filter: Row, _projection?: unknown, options?: Row) =>
      keyQuery(refusals, filter, options, refusalReads),
  };

  const releaseModel = {
    createIndexes: async () => undefined,
    findOne: (filter: Row, _projection?: unknown, options?: Row) =>
      keyQuery(releases, filter, options, releaseReads),
    create: async (docs: Row[], options?: { session?: unknown }) => {
      const doc = docs[0];
      if (releases.some((row) => row.idempotency_key === doc.idempotency_key)) {
        throw duplicateKeyError();
      }
      const row = { _id: new Types.ObjectId(), ...doc };
      releases.push(row);
      releaseSessions.set(row, options?.session);
      return [{ ...row, toObject: () => ({ ...row }) }];
    },
  };

  /** Undoes the releases one aborted transaction wrote, and only those. */
  const rollbackReleases = (session: unknown) => {
    for (let index = releases.length - 1; index >= 0; index -= 1) {
      if (releaseSessions.get(releases[index]) === session) {
        releases.splice(index, 1);
      }
    }
  };

  /** A key a money approver already released. */
  const seedRelease = (key: string, userId: string): Row => {
    const row = {
      _id: new Types.ObjectId(),
      idempotency_key: key,
      user_id: new Types.ObjectId(userId),
      refusal_code: 'account_closed',
      asked_by_id: 'admin-asker',
      asked_by: 'Admin Asker',
      released_by_id: 'acct-1',
      released_by: 'Accountant',
      reason: 'Closed account, never reopens',
      released_at: new Date('2026-11-04T00:00:00.000Z'),
    };
    releases.push(row);
    return row;
  };

  /** A refused send the server recorded. */
  const seedRefusal = (key: string, userId: string, fields: Row = {}): Row => {
    const row = {
      _id: new Types.ObjectId(),
      idempotency_key: key,
      user_id: new Types.ObjectId(userId),
      actor_id: 'admin-asker',
      actor_label: 'Admin Asker',
      code: 'account_closed',
      source: 'single',
      createdAt: new Date('2026-11-04T00:00:00.000Z'),
      ...fields,
    };
    refusals.push(row);
    return row;
  };

  return {
    refusals,
    releases,
    releaseReads,
    refusalReads,
    refusalWrites,
    failures,
    refusalModel,
    releaseModel,
    seedRelease,
    seedRefusal,
    rollbackReleases,
  };
}
