import { Types } from 'mongoose';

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

function queryFor(row: FakeUserRow | null) {
  let fields: Record<string, number> | null = null;
  let asPlain = false;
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
    ...finished,
    select: (next: Record<string, number>) => {
      fields = next;
      return query;
    },
    maxTimeMS: () => query,
    lean: () => {
      asPlain = true;
      return finished;
    },
  };
  return query;
}

export function createFakeUserRead() {
  const rows: FakeUserRow[] = [];

  function findById(id: unknown) {
    const objectId = castUserId(id);
    if (!objectId) {
      const error = new Error(
        `Cast to ObjectId failed for value "${String(id)}" (type ${typeof id}) at path "_id"`,
      );
      error.name = 'CastError';
      throw error;
    }
    const found = rows.find((row) => sameObjectId(row._id, objectId)) ?? null;
    return queryFor(found);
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
        if (!objectId) return null;
        const found = rows.find((row) => sameObjectId(row._id, objectId));
        return found ? { _id: found._id } : null;
      },
      findById,
    },
    insert(row: FakeUserRow) {
      rows.push(row);
    },
    reset() {
      rows.length = 0;
    },
  };
}
