import mongoose, { Types } from 'mongoose';

import { BrandSchema } from '../schemas/brand.schema';

/**
 * In-memory stand-ins for the brand model the brand write adapter holds, and
 * a connection whose sessions run transactions (#6464 Part 5). CI runs the
 * real `MongoBrandWriteAdapter` and the real `MongoTransactionAdapter` over
 * them (`brand-write.port.contract.fake.spec.ts`); the real-MongoDB contract
 * spec skips in CI.
 *
 * - **Only the calls the adapter sends:** `create(doc)` with no options, and
 *   `create([doc], { session })`; `create(doc, options)` with one document
 *   is refused (Mongoose would read the options as a second document), and
 *   so is any option but `session`. `findByIdAndUpdate(id, { $set }, options)`
 *   with `returnDocument`, `runValidators` and `session` only, awaited (a
 *   document) or with `.lean().exec()` (the row as stored, #6464 Part K5).
 *   `findById(id).read(preference).exec()`.
 * - **Documents as Mongoose builds them:** a create builds the document with
 *   the brand schema on a Mongoose that has no connection, so the schema's
 *   casts and defaults apply, then stamps `createdAt`, `updatedAt` (the
 *   clock's time) and `__v` 0, as a save does. An update casts each `$set`
 *   value through a document of the stored row, checks the set paths only
 *   when `runValidators` is true (as Mongoose's update validators do), and
 *   stamps `updatedAt`, as the schema's `timestamps` do. A read hydrates the
 *   stored row with the same model, which fills in each declared default the
 *   row lacks. The adapter gets documents, and calls `toObject()` on them.
 * - **The unique keys of `brands`:** `_id`; `brand_slug` and `shop_slug`,
 *   sparse (a row without the field is not indexed), on a create and on an
 *   update. A refused write throws
 *   an error with code 11000, as MongoDB does, and stores nothing.
 * - **Sessions:** a transaction keeps its writes apart until it commits; a
 *   read outside it (and every `findById`, which takes no session) does not
 *   see them, and a callback that throws leaves nothing.
 *
 * Values are compared within one type, as MongoDB does: an ObjectId equals
 * only an equal ObjectId, a string only an equal string.
 */
export const BROKEN_BRAND_WRITE_STORE_MESSAGE =
  'the fake brand store is down (contract broken store)';

type Row = Record<string, unknown>;

/** A Mongoose with no connection: its model builds and hydrates documents. */
const unconnected = new mongoose.Mongoose();
const LocalBrand = unconnected.model('Brand', BrandSchema);

function clone(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const out: Row = {};
    for (const [key, inner] of Object.entries(value as Row)) {
      out[key] = clone(inner);
    }
    return out;
  }
  return value;
}

function cloneRow(row: Row): Row {
  return clone(row) as Row;
}

/** Equal as MongoDB compares them: same type, same value. */
function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  return a === b;
}

function duplicateKey(index: string, key: Row): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: fake.brands index: ${index} dup key: ${JSON.stringify(key)}`,
    ),
    { name: 'MongoServerError', code: 11000, keyValue: key },
  );
}

/** The unique key `row` breaks among `rows`, as an error; null when none. */
function uniqueKeyBroken(rows: readonly Row[], row: Row): Error | null {
  for (const other of rows) {
    if (same(other._id, row._id)) {
      return duplicateKey('_id_', { _id: String(row._id) });
    }
    for (const field of ['brand_slug', 'shop_slug']) {
      if (
        row[field] !== undefined &&
        other[field] !== undefined &&
        same(other[field], row[field])
      ) {
        return duplicateKey(`${field}_1`, { [field]: row[field] });
      }
    }
  }
  return null;
}

type Store = { rows: Row[] };

/** A session; `pending` holds a transaction's writes until it commits. */
class FakeSession {
  pending: Row[] | null = null;

  constructor(private readonly store: Store) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = this.store.rows.map(cloneRow);
    try {
      const result = await fn();
      this.store.rows = this.pending;
      return result;
    } finally {
      this.pending = null;
    }
  }

  async endSession(): Promise<void> {
    this.pending = null;
  }
}

/** The id a by-id call reads: an ObjectId, or 24 hex characters cast to one. */
function castId(value: unknown): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return new Types.ObjectId(value);
  }
  throw Object.assign(
    new Error(`Cast to ObjectId failed for value "${String(value)}"`),
    { name: 'CastError' },
  );
}

const UPDATE_OPTIONS = new Set(['returnDocument', 'runValidators', 'session']);

export type FakeBrandWriteStores = {
  brandModel: unknown;
  connection: { startSession: () => Promise<FakeSession> };
  clear(): void;
  insert(rows: readonly Row[]): void;
  stored(): Row[];
  /** What the adapter asked of the model, in order. */
  calls: Array<{ method: string; args: unknown[] }>;
};

export function fakeBrandWriteStores(): FakeBrandWriteStores {
  const store: Store = { rows: [] };
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const view = (session: unknown): Row[] =>
    session instanceof FakeSession && session.pending
      ? session.pending
      : store.rows;

  const brandModel = {
    async create(docs: unknown, options?: Row) {
      calls.push({
        method: 'create',
        args: options === undefined ? [docs] : [docs, options],
      });
      const many = Array.isArray(docs);
      if (!many && options !== undefined) {
        throw new Error(
          'the fake brand store refuses create(doc, options): Mongoose reads the options as a second document',
        );
      }
      for (const key of Object.keys(options ?? {})) {
        if (key !== 'session') {
          throw new Error(`the fake brand store does not take ${key}`);
        }
      }
      const rows = view(options?.session);
      const documents = [];
      for (const doc of (many ? docs : [docs]) as Row[]) {
        const document = new LocalBrand(doc);
        await document.validate();
        const now = new Date();
        document.set('createdAt', now);
        document.set('updatedAt', now);
        document.set('__v', 0);
        const row = document.toObject() as unknown as Row;
        const broken = uniqueKeyBroken(rows, row);
        if (broken) throw broken;
        rows.push(cloneRow(row));
        documents.push(document);
      }
      return many ? documents : documents[0];
    },
    findByIdAndUpdate(id: unknown, update: Row, options: Row = {}) {
      calls.push({ method: 'findByIdAndUpdate', args: [id, update, options] });
      let lean = false;
      const run = async () => {
        for (const key of Object.keys(options)) {
          if (!UPDATE_OPTIONS.has(key)) {
            throw new Error(`the fake brand store does not take ${key}`);
          }
        }
        for (const key of Object.keys(update)) {
          if (key !== '$set') {
            throw new Error(`the fake brand store does not take ${key}`);
          }
        }
        const set = (update.$set ?? {}) as Row;
        const rows = view(options.session);
        const wanted = castId(id);
        const index = rows.findIndex((each) => same(each._id, wanted));
        if (index < 0) return null;
        const before = rows[index];
        const document = LocalBrand.hydrate(cloneRow(before));
        for (const [path, value] of Object.entries(set)) {
          document.set(path, value);
        }
        if (options.runValidators === true) {
          await document.validate(Object.keys(set));
        }
        const cast = cloneRow(document.toObject() as unknown as Row);
        const after = cloneRow(before);
        // A path the schema does not declare is dropped from the update
        // (strict mode), so it is not stored.
        for (const path of Object.keys(set)) {
          if (Object.prototype.hasOwnProperty.call(cast, path)) {
            after[path] = cast[path];
          }
        }
        after.updatedAt = new Date();
        const broken = uniqueKeyBroken(
          rows.filter((_, other) => other !== index),
          after,
        );
        if (broken) throw broken;
        rows[index] = after;
        const answer = cloneRow(
          options.returnDocument === 'after' ? after : before,
        );
        return lean ? answer : LocalBrand.hydrate(answer);
      };
      // Mongoose's lazy query: awaited, it answers a document; after
      // `.lean()`, the row as stored (#6464 Part K5).
      const query = {
        lean() {
          calls.push({ method: 'lean', args: [] });
          lean = true;
          return query;
        },
        exec: () => run(),
        then<A, B>(
          onFulfilled?: (value: unknown) => A | PromiseLike<A>,
          onRejected?: (reason: unknown) => B | PromiseLike<B>,
        ) {
          return run().then(onFulfilled, onRejected);
        },
      };
      return query;
    },
    findById(id: unknown) {
      calls.push({ method: 'findById', args: [id] });
      const query = {
        read(preference: unknown) {
          calls.push({ method: 'read', args: [preference] });
          return query;
        },
        async exec() {
          const wanted = castId(id);
          const row = store.rows.find((each) => same(each._id, wanted));
          return row ? LocalBrand.hydrate(cloneRow(row)) : null;
        },
      };
      return query;
    },
  };

  return {
    brandModel,
    connection: { startSession: async () => new FakeSession(store) },
    clear() {
      store.rows = [];
      calls.length = 0;
    },
    insert(rows) {
      for (const row of rows) store.rows.push(cloneRow(row));
    },
    stored() {
      return store.rows
        .map(cloneRow)
        .sort((a, b) => String(a._id).localeCompare(String(b._id)));
    },
    calls,
  };
}

/** A model whose every call fails, as a store that is down. */
export function brokenBrandWriteStores(): { brandModel: unknown } {
  const down = () => new Error(BROKEN_BRAND_WRITE_STORE_MESSAGE);
  return {
    brandModel: {
      async create() {
        throw down();
      },
      findByIdAndUpdate() {
        const query = {
          lean: () => query,
          exec: async () => {
            throw down();
          },
          then<A, B>(
            onFulfilled?: (value: unknown) => A | PromiseLike<A>,
            onRejected?: (reason: unknown) => B | PromiseLike<B>,
          ) {
            return query.exec().then(onFulfilled, onRejected);
          },
        };
        return query;
      },
      findById() {
        const query = {
          read: () => query,
          exec: async () => {
            throw down();
          },
        };
        return query;
      },
    },
  };
}
