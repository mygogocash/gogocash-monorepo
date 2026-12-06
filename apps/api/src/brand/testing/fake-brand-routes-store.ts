import mongoose, { Types } from 'mongoose';

import { OfferSchema } from '../../offer/schemas/offer.schema';
import { BrandRouteSchema } from '../schemas/brand-route.schema';
import { BrandSchema } from '../schemas/brand.schema';

/**
 * In-memory stand-ins for the three models the brand routes adapter holds
 * (BrandRoute, Brand and Offer), and a connection whose sessions run
 * transactions (#6464 Part 8). CI runs the real `MongoBrandRoutesAdapter`
 * and the real `MongoTransactionAdapter` over them
 * (`brand-routes.port.contract.fake.spec.ts`); the real-MongoDB contract
 * spec skips in CI.
 *
 * - **Only the calls the adapter sends:** on offers, `findOne(filter)
 *   .lean()`, awaited; on brand_routes, `findOneAndUpdate(filter, { $set,
 *   $setOnInsert }, { upsert, returnDocument, session? }).exec()`; on
 *   brands, `findByIdAndUpdate(id, { $set }, { returnDocument, session? })
 *   .exec()`. Any other option or update operator is refused.
 * - **Documents as Mongoose builds them:** each `$set` and `$setOnInsert`
 *   value is cast through a document of the row with the model's schema on
 *   a Mongoose that has no connection, then stamped as the schemas'
 *   `timestamps` do: `updatedAt` on every write, `createdAt` too on an
 *   insert, and an upserted route gets `__v` 0, as Mongoose's upsert sets
 *   it on insert.
 *   The answer is a hydrated document (the adapter calls `toObject()`).
 * - **The unique key of `brand_routes`:** brand, country and integration.
 *   Concurrent upserts of one key store one route, as the server's retry of
 *   a duplicate upsert does.
 * - **Sessions:** a transaction keeps its writes apart until it commits; a
 *   read outside it does not see them, and a callback that throws leaves
 *   nothing.
 *
 * Values are compared within one type, as MongoDB does: an ObjectId equals
 * only an equal ObjectId, a string only an equal string.
 */
export const BROKEN_BRAND_ROUTES_STORE_MESSAGE =
  'the fake brand routes store is down (contract broken store)';

type Row = Record<string, unknown>;
type Collection = 'brands' | 'offers' | 'routes';
type Rows = Record<Collection, Row[]>;

/** A Mongoose with no connection: its models build and hydrate documents. */
const unconnected = new mongoose.Mongoose();
const LocalBrandRoute = unconnected.model('BrandRoute', BrandRouteSchema);
const LocalBrand = unconnected.model('Brand', BrandSchema);
unconnected.model('Offer', OfferSchema);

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

function cloneRows(rows: Rows): Rows {
  return {
    brands: rows.brands.map(cloneRow),
    offers: rows.offers.map(cloneRow),
    routes: rows.routes.map(cloneRow),
  };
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

/** Whether `row` has every field of `filter` (equality only, as the adapter sends). */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, value]) => same(row[key], value));
}

type Store = { rows: Rows };

/** A session; `pending` holds a transaction's writes until it commits. */
class FakeSession {
  pending: Rows | null = null;

  constructor(private readonly store: Store) {}

  async withTransaction(fn: () => Promise<unknown>): Promise<unknown> {
    this.pending = cloneRows(this.store.rows);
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

function refuseUnknown(
  what: string,
  keys: readonly string[],
  allowed: ReadonlySet<string>,
): void {
  for (const key of keys) {
    if (!allowed.has(key)) {
      throw new Error(
        `the fake brand routes store does not take ${what} ${key}`,
      );
    }
  }
}

const ROUTE_FILTER = new Set(['brand_id', 'integration_id', 'country']);
const ROUTE_UPDATE = new Set(['$set', '$setOnInsert']);
const ROUTE_OPTIONS = new Set(['upsert', 'returnDocument', 'session']);
const BRAND_UPDATE = new Set(['$set']);
const BRAND_OPTIONS = new Set(['returnDocument', 'session']);

/** `value` cast as the schema of `model` casts a set path. */
type Hydrating = {
  hydrate(row: Row): {
    set(path: string, value: unknown): unknown;
    toObject(): unknown;
  };
};

function castSet(model: Hydrating, base: Row, set: Row): Row {
  const document = model.hydrate(cloneRow(base));
  for (const [path, value] of Object.entries(set)) document.set(path, value);
  const cast = document.toObject() as unknown as Row;
  const out: Row = {};
  for (const path of Object.keys(set)) {
    // A path the schema does not declare is dropped (strict mode).
    if (Object.prototype.hasOwnProperty.call(cast, path))
      out[path] = cast[path];
  }
  return out;
}

/** An exec-only query, as Mongoose's lazy query is awaited through `.exec()`. */
function execQuery(run: () => Promise<unknown>) {
  return { exec: run };
}

export type FakeBrandRoutesStores = {
  brandRouteModel: unknown;
  brandModel: unknown;
  offerModel: unknown;
  connection: { startSession: () => Promise<FakeSession> };
  clear(): void;
  insert(rows: Partial<Record<Collection, readonly Row[]>>): void;
  stored(collection: Collection): Row[];
  /** What the adapter asked of the models, in order. */
  calls: Array<{ model: string; method: string; args: unknown[] }>;
};

export function fakeBrandRoutesStores(): FakeBrandRoutesStores {
  const store: Store = { rows: { brands: [], offers: [], routes: [] } };
  const calls: FakeBrandRoutesStores['calls'] = [];
  const view = (session: unknown): Rows =>
    session instanceof FakeSession && session.pending
      ? session.pending
      : store.rows;

  const offerModel = {
    findOne(filter: Row) {
      calls.push({ model: 'Offer', method: 'findOne', args: [filter] });
      return {
        lean() {
          calls.push({ model: 'Offer', method: 'lean', args: [] });
          const run = async () => {
            const row = store.rows.offers.find((each) => matches(each, filter));
            return row ? cloneRow(row) : null;
          };
          return {
            then<A, B>(
              onFulfilled?: (value: unknown) => A | PromiseLike<A>,
              onRejected?: (reason: unknown) => B | PromiseLike<B>,
            ) {
              return run().then(onFulfilled, onRejected);
            },
          };
        },
      };
    },
  };

  const brandRouteModel = {
    findOneAndUpdate(filter: Row, update: Row, options: Row = {}) {
      calls.push({
        model: 'BrandRoute',
        method: 'findOneAndUpdate',
        args: [filter, update, options],
      });
      return execQuery(async () => {
        refuseUnknown('filter', Object.keys(filter), ROUTE_FILTER);
        refuseUnknown('update', Object.keys(update), ROUTE_UPDATE);
        refuseUnknown('option', Object.keys(options), ROUTE_OPTIONS);
        const rows = view(options.session).routes;
        const set = (update.$set ?? {}) as Row;
        const onInsert = (update.$setOnInsert ?? {}) as Row;
        const now = new Date();
        const index = rows.findIndex((each) => matches(each, filter));
        if (index >= 0) {
          const before = rows[index];
          const after = {
            ...cloneRow(before),
            ...castSet(LocalBrandRoute as unknown as Hydrating, before, set),
            updatedAt: now,
          };
          rows[index] = after;
          return LocalBrandRoute.hydrate(
            cloneRow(options.returnDocument === 'after' ? after : before),
          );
        }
        if (options.upsert !== true) return null;
        const seed = { _id: new Types.ObjectId(), ...cloneRow(filter) };
        const created = {
          ...seed,
          ...castSet(LocalBrandRoute as unknown as Hydrating, seed, onInsert),
          ...castSet(LocalBrandRoute as unknown as Hydrating, seed, set),
          createdAt: now,
          updatedAt: now,
          __v: 0,
        };
        rows.push(created);
        return options.returnDocument === 'after'
          ? LocalBrandRoute.hydrate(cloneRow(created))
          : null;
      });
    },
  };

  const brandModel = {
    findByIdAndUpdate(id: unknown, update: Row, options: Row = {}) {
      calls.push({
        model: 'Brand',
        method: 'findByIdAndUpdate',
        args: [id, update, options],
      });
      return execQuery(async () => {
        refuseUnknown('update', Object.keys(update), BRAND_UPDATE);
        refuseUnknown('option', Object.keys(options), BRAND_OPTIONS);
        if (!(id instanceof Types.ObjectId)) {
          throw new Error('the fake brand routes store takes an ObjectId id');
        }
        const rows = view(options.session).brands;
        const index = rows.findIndex((each) => same(each._id, id));
        if (index < 0) return null;
        const before = rows[index];
        const after = {
          ...cloneRow(before),
          ...castSet(
            LocalBrand as unknown as Hydrating,
            before,
            (update.$set ?? {}) as Row,
          ),
          updatedAt: new Date(),
        };
        rows[index] = after;
        return LocalBrand.hydrate(
          cloneRow(options.returnDocument === 'after' ? after : before),
        );
      });
    },
  };

  return {
    brandRouteModel,
    brandModel,
    offerModel,
    connection: { startSession: async () => new FakeSession(store) },
    clear() {
      store.rows = { brands: [], offers: [], routes: [] };
      calls.length = 0;
    },
    insert(rows) {
      for (const [collection, list] of Object.entries(rows)) {
        for (const row of list ?? []) {
          store.rows[collection as Collection].push(cloneRow(row));
        }
      }
    },
    stored(collection) {
      return store.rows[collection]
        .map(cloneRow)
        .sort((a, b) => String(a._id).localeCompare(String(b._id)));
    },
    calls,
  };
}

/** Models whose every call fails, as stores that are down. */
export function brokenBrandRoutesStores(): {
  brandRouteModel: unknown;
  brandModel: unknown;
  offerModel: unknown;
} {
  const down = () => new Error(BROKEN_BRAND_ROUTES_STORE_MESSAGE);
  const failingExec = () =>
    execQuery(async () => {
      throw down();
    });
  return {
    brandRouteModel: { findOneAndUpdate: failingExec },
    brandModel: { findByIdAndUpdate: failingExec },
    offerModel: {
      findOne: () => ({
        lean: () => ({
          then<A, B>(
            onFulfilled?: (value: unknown) => A | PromiseLike<A>,
            onRejected?: (reason: unknown) => B | PromiseLike<B>,
          ) {
            return Promise.reject(down()).then(onFulfilled, onRejected);
          },
        }),
      }),
    },
  };
}
