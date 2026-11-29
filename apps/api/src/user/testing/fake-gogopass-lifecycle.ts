import { Types, type Schema } from 'mongoose';

/**
 * In-memory Membership, permit and billing stand-ins for
 * MongoGoGoPassAccountLifecycleAdapter.
 *
 * Equality does not cast: an ObjectId matches only an equal ObjectId.
 * The updates the erasure sends are `$set`, `$unset`, `$min` and
 * `$push` with `$each` and `$slice`.
 *
 * A collection made from a schema keeps that schema's unique indexes, as
 * `Model.createIndexes()` builds them on MongoDB: an insert that would give
 * two rows one key, inside the index's partial filter, is refused with
 * MongoDB's duplicate-key code and the index name, and stores nothing. Only
 * inserts are checked. The erasure writes no keyed field except to `$unset`
 * it, which takes a row out of a partial filter.
 */

export type FakeRow = Record<string, unknown> & { _id: Types.ObjectId };

/** MongoDB's duplicate-key refusal, as the driver raises it. */
class FakeDuplicateKeyError extends Error {
  readonly code = 11000;
  constructor(index: string) {
    super(`E11000 duplicate key error index: ${index}`);
    this.name = 'MongoServerError';
  }
}

type UniqueIndex = {
  name: string;
  keys: string[];
  partialFilter?: Record<string, unknown>;
};

function same(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    return left.equals(right);
  }
  return left === right;
}

/** Two stored values as a unique index compares them: missing is null. */
function sameKey(left: unknown, right: unknown): boolean {
  const l = left === undefined ? null : left;
  const r = right === undefined ? null : right;
  if (l instanceof Date && r instanceof Date) {
    return l.getTime() === r.getTime();
  }
  return same(l, r);
}

/**
 * Whether a row is inside an index's partial filter. Reads what the three
 * schemas use (`$type` 'objectId' or 'string', `$gt` within one type, `$in`
 * and an equality) and throws on anything else.
 */
function inPartialFilter(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    const value = row[field];
    const isOperators =
      condition !== null &&
      typeof condition === 'object' &&
      !Array.isArray(condition) &&
      !(condition instanceof Date) &&
      !(condition instanceof Types.ObjectId) &&
      Object.keys(condition).length > 0 &&
      Object.keys(condition).every((key) => key.startsWith('$'));
    const operators: Array<[string, unknown]> = isOperators
      ? Object.entries(condition as Record<string, unknown>)
      : [['$eq', condition]];
    return operators.every(([operator, operand]) => {
      if (operator === '$eq') return same(value, operand);
      if (operator === '$in' && Array.isArray(operand)) {
        return operand.some((option) => same(value, option));
      }
      if (operator === '$type' && operand === 'objectId') {
        return value instanceof Types.ObjectId;
      }
      if (operator === '$type' && operand === 'string') {
        return typeof value === 'string';
      }
      if (operator === '$gt' && typeof operand === 'string') {
        return typeof value === 'string' && value > operand;
      }
      if (operator === '$gt' && typeof operand === 'number') {
        return typeof value === 'number' && value > operand;
      }
      throw new Error(
        `the stand-in does not read ${operator} ${JSON.stringify(operand)} in a partial filter`,
      );
    });
  });
}

/** The schema's unique indexes, with their names and partial filters. */
function uniqueIndexesOf(schema: Schema | undefined): UniqueIndex[] {
  if (!schema) return [];
  return schema
    .indexes()
    .filter(([, options]) =>
      Array.isArray(options.unique) ? options.unique[0] : options.unique,
    )
    .map(([fields, options]) => ({
      // MongoDB names an unnamed index `<field>_<direction>`, joined by `_`.
      name:
        options.name ??
        Object.entries(fields)
          .map(([key, direction]) => `${key}_${String(direction)}`)
          .join('_'),
      keys: Object.keys(fields),
      partialFilter: options.partialFilterExpression as
        Record<string, unknown> | undefined,
    }));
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

export function createFakeCollection(schema?: Schema) {
  const rows: FakeRow[] = [];
  const uniqueIndexes = uniqueIndexesOf(schema);

  /** Throws when `candidate` repeats a stored row's key in one index. */
  const assertUnique = (candidate: FakeRow) => {
    for (const index of uniqueIndexes) {
      const keyed = (row: FakeRow) =>
        !index.partialFilter || inPartialFilter(row, index.partialFilter);
      if (!keyed(candidate)) continue;
      const clash = rows.some(
        (row) =>
          keyed(row) &&
          index.keys.every((key) => sameKey(row[key], candidate[key])),
      );
      if (clash) throw new FakeDuplicateKeyError(index.name);
    }
  };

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
      const candidate = { _id: new Types.ObjectId(), ...row };
      assertUnique(candidate);
      rows.push(candidate);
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
