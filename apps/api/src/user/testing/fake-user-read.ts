import { Types } from 'mongoose';

import { mongoFilterMatches } from '../../test-support/mongo-filter-match';

/**
 * An in-memory `users` stand-in for `MongoUserReadAdapter` (#6399 Part 0).
 *
 * `_id` is an ObjectId path, so a 24-character hex string matches an equal
 * ObjectId, the way Mongoose casts that path. Nothing else is cast: a
 * string matches only an equal string. A dropped projection returns every
 * stored field, so a widened read fails the contract in CI.
 */

export type FakeUserRow = Record<string, unknown> & { _id: Types.ObjectId };

function sameObjectId(left: unknown, right: unknown): boolean {
  return (
    left instanceof Types.ObjectId &&
    right instanceof Types.ObjectId &&
    left.equals(right)
  );
}

/** Mongoose's ObjectId cast for `_id`: a 24-hex string, or an ObjectId. */
export function castUserId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value)) {
    return new Types.ObjectId(value);
  }
  return null;
}

function castError(value: unknown): Error {
  const error = new Error(
    `Cast to ObjectId failed for value "${String(value)}" (type ${typeof value}) at path "_id" for model "User"`,
  );
  error.name = 'CastError';
  return error;
}

function asProjection(
  next: Record<string, number> | string,
): Record<string, number> {
  if (typeof next !== 'string') return next;
  const fields: Record<string, number> = {};
  for (const field of next.split(/\s+/)) {
    if (!field) continue;
    if (field.startsWith('-')) fields[field.slice(1)] = 0;
    else fields[field] = 1;
  }
  return fields;
}

function project(
  row: FakeUserRow,
  fields: Record<string, number> | null,
): Record<string, unknown> {
  if (!fields) return { ...row };
  const out: Record<string, unknown> = {};
  if (fields._id !== 0) out._id = row._id;
  for (const [key, flag] of Object.entries(fields)) {
    if (key === '_id' || flag !== 1) continue;
    if (Object.prototype.hasOwnProperty.call(row, key)) out[key] = row[key];
  }
  return out;
}

/** A stand-in for a Mongoose document: not a plain row. */
const DOCUMENT_PROTO = { constructor: { name: 'model' } };

/**
 * A list read. Copies before sort so the stored rows stay in insert order.
 * A `{ _id: -1 }` sort is newest ObjectId first. A missing projection
 * returns every stored field.
 */
function listQuery(matched: FakeUserRow[]) {
  let fields: Record<string, number> | null = null;
  let asPlain = false;
  let descendingId = false;
  let limit: number | null = null;
  const resolve = () => {
    const copy = matched.map((row) => ({ ...row }));
    if (descendingId) {
      copy.sort((left, right) => {
        const a = left._id.toHexString();
        const b = right._id.toHexString();
        if (a === b) return 0;
        return a < b ? 1 : -1;
      });
    }
    const sliced = limit === null ? copy : copy.slice(0, limit);
    return sliced.map((row) => {
      const projected = project(row, fields);
      if (asPlain) return projected;
      return Object.setPrototypeOf({ ...projected }, DOCUMENT_PROTO);
    });
  };
  const finished = {
    exec: () => Promise.resolve(resolve()),
    then: <R1, R2 = never>(
      onFulfilled?: ((result: unknown) => R1 | PromiseLike<R1>) | null,
      onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
    ) => Promise.resolve(resolve()).then(onFulfilled, onRejected),
  };
  const query: Record<string, unknown> = {
    exec: finished.exec,
    then: finished.then,
    select: (next: Record<string, number> | string) => {
      fields = asProjection(next);
      return query;
    },
    sort: (spec: { _id?: number } | null | undefined) => {
      descendingId = spec?._id === -1;
      return query;
    },
    limit: (count: number) => {
      limit = count;
      return query;
    },
    maxTimeMS: () => query,
    lean: () => {
      asPlain = true;
      return query;
    },
  };
  return query;
}

/**
 * A one-row read. `projection` and `options.lean` are the second and third
 * arguments of `findOne`, which Mongoose applies as `.select()` and `.lean()`
 * do (#6400 Part 24a: `refuseIfMerged` passes them that way).
 */
function queryFor(
  row: FakeUserRow | null,
  projection?: Record<string, number> | string | null,
  options?: { lean?: unknown } | null,
) {
  let fields: Record<string, number> | null =
    projection == null ? null : asProjection(projection);
  let asPlain = options?.lean === true;
  const resolve = () => {
    if (!row) return null;
    const projected = project(row, fields);
    if (asPlain) return projected;
    return Object.setPrototypeOf({ ...projected }, DOCUMENT_PROTO);
  };
  const finished = {
    exec: () => Promise.resolve(resolve()),
    then: <R1, R2 = never>(
      onFulfilled?: ((result: unknown) => R1 | PromiseLike<R1>) | null,
      onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
    ) => Promise.resolve(resolve()).then(onFulfilled, onRejected),
  };
  const query: Record<string, unknown> = {
    exec: finished.exec,
    then: finished.then,
    select: (next: Record<string, number> | string) => {
      fields = asProjection(next);
      return query;
    },
    maxTimeMS: () => query,
    lean: () => {
      asPlain = true;
      return query;
    },
  };
  return query;
}

export function createFakeUserRead() {
  const rows: FakeUserRow[] = [];

  /**
   * `findById(id)` or `findById(id, projection)`: a projection given as
   * the second argument applies as `.select()` does (#6466 Part 8).
   * The third argument applies `{ lean: true }` as `.lean()` does (#6400 Part 24a).
   */
  function findById(
    id: unknown,
    projection?: Record<string, number> | string | null,
    options?: { lean?: unknown } | null,
  ) {
    const objectId = castUserId(id);
    if (!objectId) {
      const error = new Error(
        `Cast to ObjectId failed for value "${String(id)}" (type ${typeof id}) at path "_id"`,
      );
      error.name = 'CastError';
      throw error;
    }
    const found = rows.find((row) => sameObjectId(row._id, objectId)) ?? null;
    return queryFor(found, projection, options);
  }

  return {
    rows,
    model: {
      async exists(filter: { _id?: unknown } | null | undefined) {
        // An empty filter matches any row, as MongoDB's exists({}) does.
        if (!filter || Object.keys(filter).length === 0) {
          return rows[0] ? { _id: rows[0]._id } : null;
        }
        const objectId = castUserId(filter._id);
        // Mongoose 9 rejects an `_id` that cannot be cast. It does not
        // answer "no such member".
        if (!objectId) throw castError(filter._id);
        const found = rows.find((row) => sameObjectId(row._id, objectId));
        return found ? { _id: found._id } : null;
      },
      findById,
      find(filter: Record<string, unknown> | null | undefined) {
        const asked = filter ?? {};
        const matched = rows.filter((row) => mongoFilterMatches(row, asked));
        return listQuery(matched);
      },
      findOne(
        filter: Record<string, unknown> | null | undefined,
        projection?: Record<string, number> | string | null,
        options?: { lean?: unknown } | null,
      ) {
        if (!filter || Object.keys(filter).length === 0) {
          return queryFor(rows[0] ?? null, projection, options);
        }
        if (Object.prototype.hasOwnProperty.call(filter, '_id')) {
          return findById(filter._id, projection, options);
        }
        if (
          Object.prototype.hasOwnProperty.call(filter, 'mycashback_linked_ids')
        ) {
          const objectId = castUserId(filter.mycashback_linked_ids);
          if (!objectId) throw castError(filter.mycashback_linked_ids);
          const found =
            rows.find((row) => {
              const links = row.mycashback_linked_ids;
              return (
                Array.isArray(links) &&
                links.some((item) => {
                  const cast = castUserId(item);
                  return cast !== null && sameObjectId(cast, objectId);
                })
              );
            }) ?? null;
          return queryFor(found, projection, options);
        }
        return queryFor(null, projection, options);
      },
    },
    insert(row: FakeUserRow) {
      rows.push(row);
    },
    reset() {
      rows.length = 0;
    },
  };
}
