import mongoose, { Types } from 'mongoose';

import { OfferSchema } from '../schemas/offer.schema';

/**
 * In-memory stand-ins for the offer model the admin offer create adapter
 * holds, and a connection whose sessions run transactions (#6463 Part 16).
 * CI runs the real `MongoOfferCreateAdapter` and the real
 * `MongoTransactionAdapter` over them (`offer-create.port.contract.fake.spec.ts`);
 * the real-MongoDB contract spec skips in CI.
 *
 * - **Only the calls the adapter sends:** `create(doc)` with no options, and
 *   `create([doc], { session })`; `create(doc, options)` with one document
 *   is refused (Mongoose would read the options as a second document), and
 *   so is any option but `session`. `findById(id).read(preference).exec()`.
 * - **Documents as Mongoose builds them:** a create builds the document with
 *   the offer schema on a Mongoose that has no connection, so the schema's
 *   casts and defaults apply, then stamps `createdAt`, `updatedAt` (the
 *   clock's time) and `__v` 0, as a save does; a read hydrates the stored row
 *   with the same model, which fills in each declared default the row lacks.
 *   The adapter gets documents, and calls `toObject()` on them.
 * - **The unique keys of `offers`:** `_id`; `source` and `offer_id` (a
 *   missing value counts as null, as in a unique index); `source` and
 *   `provider_external_id` when it is a string. A refused write throws an
 *   error with code 11000, as MongoDB does, and stores nothing.
 * - **Sessions:** a transaction keeps its writes apart until it commits; a
 *   read outside it (and every `findById`, which takes no session) does not
 *   see them, and a callback that throws leaves nothing.
 *
 * Values are compared within one type, as MongoDB does: an ObjectId equals
 * only an equal ObjectId, a string only an equal string.
 */
export const BROKEN_OFFER_CREATE_STORE_MESSAGE =
  'the fake offer store is down (contract broken store)';

type Row = Record<string, unknown>;

/** A Mongoose with no connection: its model builds and hydrates documents. */
const unconnected = new mongoose.Mongoose();
const LocalOffer = unconnected.model('Offer', OfferSchema);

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

function orNull(value: unknown): unknown {
  return value === undefined ? null : value;
}

function duplicateKey(index: string, key: Row): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: fake.offers index: ${index} dup key: ${JSON.stringify(key)}`,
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
    if (
      same(orNull(other.source), orNull(row.source)) &&
      same(orNull(other.offer_id), orNull(row.offer_id))
    ) {
      return duplicateKey('source_1_offer_id_1', {
        source: row.source,
        offer_id: row.offer_id,
      });
    }
    if (
      typeof row.provider_external_id === 'string' &&
      typeof other.provider_external_id === 'string' &&
      same(orNull(other.source), orNull(row.source)) &&
      other.provider_external_id === row.provider_external_id
    ) {
      return duplicateKey('offer_source_provider_external_identity_unique', {
        source: row.source,
        provider_external_id: row.provider_external_id,
      });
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

/** The id `findById` reads: an ObjectId, or 24 hex characters cast to one. */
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

export type FakeOfferCreateStores = {
  offerModel: unknown;
  connection: { startSession: () => Promise<FakeSession> };
  clear(): void;
  insert(rows: readonly Row[]): void;
  stored(): Row[];
  /** What the adapter asked of the model, in order. */
  calls: Array<{ method: string; args: unknown[] }>;
};

export function fakeOfferCreateStores(): FakeOfferCreateStores {
  const store: Store = { rows: [] };
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const view = (session: unknown): Row[] =>
    session instanceof FakeSession && session.pending
      ? session.pending
      : store.rows;

  const offerModel = {
    async create(docs: unknown, options?: Row) {
      calls.push({
        method: 'create',
        args: options === undefined ? [docs] : [docs, options],
      });
      const many = Array.isArray(docs);
      if (!many && options !== undefined) {
        throw new Error(
          'the fake offer store refuses create(doc, options): Mongoose reads the options as a second document',
        );
      }
      for (const key of Object.keys(options ?? {})) {
        if (key !== 'session') {
          throw new Error(`the fake offer store does not take ${key}`);
        }
      }
      const rows = view(options?.session);
      const documents = [];
      for (const doc of (many ? docs : [docs]) as Row[]) {
        const document = new LocalOffer(doc);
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
    findById(id: unknown) {
      const call: { method: string; args: unknown[] } = {
        method: 'findById',
        args: [id],
      };
      calls.push(call);
      const query = {
        read(preference: unknown) {
          calls.push({ method: 'read', args: [preference] });
          return query;
        },
        async exec() {
          const wanted = castId(id);
          const row = store.rows.find((each) => same(each._id, wanted));
          return row ? LocalOffer.hydrate(cloneRow(row)) : null;
        },
      };
      return query;
    },
  };

  return {
    offerModel,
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
export function brokenOfferCreateStores(): { offerModel: unknown } {
  const down = () => new Error(BROKEN_OFFER_CREATE_STORE_MESSAGE);
  return {
    offerModel: {
      async create() {
        throw down();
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
