import { Types } from 'mongoose';

/**
 * In-memory stand-ins for the five Spend models, for running
 * MongoSpendDataErasureAdapter in CI (#6404 Part 7).
 *
 * They answer only what the adapter sends, and throw on anything else:
 * `find(filter, projection).lean().exec()`, `updateMany(filter, update)` with
 * `$set` and `$unset`, and `deleteMany(filter)`. A filter holds equalities
 * and `$in`. Values compare within one type, as MongoDB compares them: an
 * ObjectId matches only an equal ObjectId, never its hex text. Every Spend
 * schema has `timestamps: true`, so an update stamps `updatedAt` on the rows
 * it changes, as Mongoose adds it to `$set`. A `find` without `lean()`
 * answers document-like objects, not plain rows.
 */

type Row = Record<string, unknown> & { _id: Types.ObjectId };
type Filter = Record<string, unknown>;

function same(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return (
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right)
    );
  }
  return left === right;
}

function isOperatorObject(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Types.ObjectId) &&
    !(value instanceof Date) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every((key) => key.startsWith('$'))
  );
}

function matches(row: Row, filter: Filter): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (field.startsWith('$')) {
      throw new Error(`the fake does not read the filter operator ${field}`);
    }
    const value = row[field];
    if (!isOperatorObject(condition)) return same(value, condition);
    return Object.entries(condition).every(([operator, operand]) => {
      if (operator === '$in' && Array.isArray(operand)) {
        return operand.some((option) => same(value, option));
      }
      throw new Error(`the fake does not read ${operator} in a filter`);
    });
  });
}

function project(row: Row, projection?: Record<string, unknown>): Row {
  if (projection === undefined) return { ...row };
  const fields = Object.entries(projection);
  if (!fields.every(([, include]) => include === 1)) {
    throw new Error('the fake reads only an inclusion projection');
  }
  const answer: Row = { _id: row._id };
  for (const [field] of fields) {
    if (field in row) answer[field] = row[field];
  }
  return answer;
}

/** What a `find` without `lean()` answers: not a plain row. */
class FakeSpendDocument {
  constructor(row: Row) {
    Object.assign(this, row);
  }
}

export class FakeSpendModel {
  readonly rows: Row[] = [];

  find(filter: Filter, projection?: Record<string, unknown>) {
    let lean = false;
    const query = {
      lean: () => {
        lean = true;
        return query;
      },
      exec: async () =>
        this.rows
          .filter((row) => matches(row, filter))
          .map((row) => project(row, projection))
          .map((row) => (lean ? row : new FakeSpendDocument(row))),
    };
    return query;
  }

  async updateMany(filter: Filter, update: Record<string, unknown>) {
    const unknown = Object.keys(update).filter(
      (key) => key !== '$set' && key !== '$unset',
    );
    if (unknown.length > 0) {
      throw new Error(`the fake does not apply ${unknown.join(', ')}`);
    }
    const set = (update.$set ?? {}) as Record<string, unknown>;
    const unset = (update.$unset ?? {}) as Record<string, unknown>;
    const updatedAt = new Date();
    let modifiedCount = 0;
    for (const row of this.rows) {
      if (!matches(row, filter)) continue;
      Object.assign(row, set, { updatedAt });
      for (const field of Object.keys(unset)) delete row[field];
      modifiedCount += 1;
    }
    return { matchedCount: modifiedCount, modifiedCount };
  }

  async deleteMany(filter: Filter) {
    const kept = this.rows.filter((row) => !matches(row, filter));
    const deletedCount = this.rows.length - kept.length;
    this.rows.splice(0, this.rows.length, ...kept);
    return { deletedCount };
  }
}

/**
 * A model whose store is down: every call hands `failure` to `raised` as the
 * store raises it, then rejects with that same object.
 */
export function failingSpendModel(
  failure: Error,
  raised: (error: Error) => void,
) {
  const fail = async () => {
    raised(failure);
    throw failure;
  };
  return {
    find: () => {
      const query = { lean: () => query, exec: fail };
      return query;
    },
    updateMany: fail,
    deleteMany: fail,
  };
}
