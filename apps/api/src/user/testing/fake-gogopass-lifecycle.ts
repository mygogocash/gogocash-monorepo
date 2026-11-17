import { Types } from 'mongoose';

/**
 * In-memory Membership, permit and billing stand-ins for
 * MongoGoGoPassAccountLifecycleAdapter.
 *
 * Equality does not cast: an ObjectId matches only an equal ObjectId.
 * The updates the erasure sends are `$set`, `$unset`, `$min` and
 * `$push` with `$each` and `$slice`.
 */

export type FakeRow = Record<string, unknown> & { _id: Types.ObjectId };

function same(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  return left === right;
}

function matches(row: FakeRow, filter: Record<string, unknown>): boolean {
  const clauses = Array.isArray(filter.$or)
    ? (filter.$or as Array<Record<string, unknown>>)
    : null;
  if (clauses) return clauses.some((clause) => matches(row, clause));
  return Object.entries(filter).every(([key, expected]) =>
    same(row[key], expected),
  );
}

function applyUpdate(row: FakeRow, update: Record<string, unknown>): void {
  const min = update.$min as Record<string, unknown> | undefined;
  const set = update.$set as Record<string, unknown> | undefined;
  const push = update.$push as
    Record<string, { $each?: unknown[]; $slice?: number }> | undefined;
  const unset = update.$unset as Record<string, unknown> | undefined;
  if (min) {
    for (const [key, value] of Object.entries(min)) {
      const current = row[key];
      if (
        current instanceof Date &&
        value instanceof Date &&
        value.getTime() >= current.getTime()
      ) {
        continue;
      }
      row[key] = value;
    }
  }
  if (set) Object.assign(row, set);
  if (push) {
    for (const [key, spec] of Object.entries(push)) {
      const list = Array.isArray(row[key]) ? [...(row[key] as unknown[])] : [];
      list.push(...(spec.$each ?? []));
      row[key] =
        typeof spec.$slice === 'number' && spec.$slice < 0
          ? list.slice(spec.$slice)
          : list;
    }
  }
  if (unset) {
    for (const key of Object.keys(unset)) delete row[key];
  }
}

export function createFakeCollection() {
  const rows: FakeRow[] = [];

  const model = {
    async updateOne(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ) {
      const row = rows.find((candidate) => matches(candidate, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      applyUpdate(row, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    async updateMany(
      filter: Record<string, unknown>,
      update: Record<string, unknown>,
    ) {
      let modifiedCount = 0;
      for (const row of rows) {
        if (!matches(row, filter)) continue;
        applyUpdate(row, update);
        modifiedCount += 1;
      }
      return { modifiedCount };
    },
  };

  return {
    model,
    get rows() {
      return rows;
    },
    reset() {
      rows.length = 0;
    },
    insert(row: Record<string, unknown>) {
      rows.push({ _id: new Types.ObjectId(), ...row });
    },
  };
}

/** A model whose writes throw, as a database that is down. */
export function brokenLifecycleModel(): unknown {
  const fail = async () => {
    throw new Error('database unavailable');
  };
  return { updateOne: fail, updateMany: fail };
}
