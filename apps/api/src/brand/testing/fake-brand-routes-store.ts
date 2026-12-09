import mongoose, { Types } from 'mongoose';

import { OfferSchema } from '../../offer/schemas/offer.schema';
import { BrandRouteSchema } from '../schemas/brand-route.schema';
import { BrandSchema } from '../schemas/brand.schema';

/**
 * In-memory stand-ins for the three models the brand routes adapter holds
 * (BrandRoute, Brand and Offer), and a connection whose sessions run
 * transactions (#6464 Parts 8 and 9). CI runs the real `MongoBrandRoutesAdapter`
 * and the real `MongoTransactionAdapter` over them
 * (`brand-routes.port.contract.fake.spec.ts`); the real-MongoDB contract
 * spec skips in CI.
 *
 * - **Only the calls the adapter sends:** on offers, `findOne(filter)
 *   .lean()`, awaited, and (Part 9) `find(filter).select(fields)
 *   [.session(s)].lean()` and `findOneAndUpdate(filter, { $set },
 *   { returnDocument, session? })`, awaited without `.exec()`; on
 *   brand_routes, `findOneAndUpdate(filter, { $set?, $setOnInsert },
 *   { upsert, returnDocument, session? }).exec()` and (Part 9)
 *   `find(filter).select(fields)[.session(s)].lean()`; on brands,
 *   `findByIdAndUpdate(id, { $set }, { returnDocument, session? }).exec()`
 *   and (Part 9) `findById(id).select(fields)[.session(s)].lean()`. #6464
 *   Part 10 adds the attach's calls: on brands, `findOne(filter)
 *   [.session(s)].lean()`; on offers, `findOne(filter)[.session(s)].lean()`,
 *   `create([row], { session? })`, `findOneAndUpdate(filter, { $set },
 *   { returnDocument, runValidators, session? })`, `updateOne(filter,
 *   { $set?, $unset? }, { session }?)` and `find(filter).select(fields)
 *   [.session(s)].lean().exec()`. #6464 Part 11 adds, on offers,
 *   `findOne(filter).select(fields).lean()` (the go-live and member-rate
 *   reads) and `findOne(filter)[.session(s)]` awaited as a hydrated
 *   document (the Impact attach's read). #6464 Part 12 adds, on brands,
 *   `find(filter).select(fields).lean()` (the bulk import's live brands by
 *   name) and `findOne({ shop_slug, _id }).select(fields).lean()` (its shop
 *   slug check), and on offers `findOneAndUpdate(...).lean()` (its commission
 *   write, answered as the plain row before the write). #6464 Part 13 adds,
 *   on brands, `findById(id).lean()` with no select (the integration save's
 *   brand, read whole); its program reads and write use the offer calls
 *   above. Any other option, filter operator or update operator is refused.
 * - **Filters as MongoDB reads them:** equality (a null matches a missing
 *   field too), `$ne`, `$nin`, `$in` (a null in the list matches a missing
 *   field), `$exists`, and a top-level `$or`.
 * - **The offer schema's validation:** a created program is validated as
 *   `Model.create` validates it, and a `runValidators` update validates the
 *   paths it sets, so a refused value rejects and stores nothing.
 * - **Projections:** `select('a b')` keeps `_id` and the named fields a row
 *   has, as MongoDB's inclusion projection does.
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
 *   read outside it does not see them, a read given its session does, and
 *   a callback that throws leaves nothing.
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
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return a === b;
}

/** Whether a stored value equals a filter value: a null matches a missing field too (Part 10). */
function equalsFilterValue(stored: unknown, value: unknown): boolean {
  if (value === null) return stored === null || stored === undefined;
  return same(stored, value);
}

const OPERATORS = new Set(['$nin', '$ne', '$in', '$exists']);

/**
 * Whether `row` has every field of `filter`: equality, or (Part 9's live
 * program read) `$nin` and `$ne`, which a missing field passes, as on
 * MongoDB; (Part 10) `$in`, `$exists` and a top-level `$or`. Any other
 * operator is refused.
 */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, value]) => {
    if (key === '$or') {
      return (value as Row[]).some((branch) => matches(row, branch));
    }
    const isOperator =
      value !== null &&
      typeof value === 'object' &&
      !(value instanceof Types.ObjectId) &&
      !(value instanceof Date) &&
      !Array.isArray(value);
    if (!isOperator) return equalsFilterValue(row[key], value);
    return Object.entries(value as Row).every(([operator, operand]) => {
      if (!OPERATORS.has(operator)) {
        throw new Error(
          `the fake brand routes store does not take the operator ${operator}`,
        );
      }
      if (operator === '$ne') return !equalsFilterValue(row[key], operand);
      if (operator === '$exists') {
        return (row[key] !== undefined) === Boolean(operand);
      }
      const listed = (operand as unknown[]).some((each) =>
        equalsFilterValue(row[key], each),
      );
      return operator === '$in' ? listed : !listed;
    });
  });
}

/** `row` through an inclusion projection of `fields` ("a b"): `_id` and those fields it has. */
function project(row: Row, fields: string): Row {
  const out: Row = {};
  for (const field of ['_id', ...fields.split(/\s+/).filter(Boolean)]) {
    if (Object.prototype.hasOwnProperty.call(row, field)) {
      out[field] = clone(row[field]);
    }
  }
  return out;
}

/** A thenable that runs `run` when awaited, as a Mongoose query does. */
function thenable(run: () => Promise<unknown>) {
  return {
    then<A, B>(
      onFulfilled?: (value: unknown) => A | PromiseLike<A>,
      onRejected?: (reason: unknown) => B | PromiseLike<B>,
    ) {
      return run().then(onFulfilled, onRejected);
    },
  };
}

/** A lean answer: awaited, or `.exec()`-ed (Part 10). */
function leanAnswer(run: () => Promise<unknown>) {
  return { then: thenable(run).then, exec: run };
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
const OFFER_FILTER = new Set([
  '_id',
  'brand_id',
  'disabled',
  'status',
  'partner_availability',
  // Part 10: the attach's candidate, claim, put-back and Involve duplicates.
  'source',
  'sync_mode',
  'cashback_allowed',
  'offer_id',
  'updatedAt',
  // Part 11: the Impact attach's read of a program the pasted link already has.
  'tracking_link',
  'provider_external_id',
  '$or',
  // Part 12: the bulk import's commission write, by fee mode.
  'fee_mode',
]);
const OFFER_UPDATE = new Set(['$set']);
const OFFER_OPTIONS = new Set(['returnDocument', 'session', 'runValidators']);
const OFFER_UPDATE_ONE = new Set(['$set', '$unset']);
const OFFER_UPDATE_ONE_OPTIONS = new Set(['session']);
const OFFER_CREATE_OPTIONS = new Set(['session']);
const BRAND_FIND_ONE_FILTER = new Set(['_id', 'disabled']);
const BRAND_SLUG_FILTER = new Set(['shop_slug', '_id']);
const BRAND_FIND_FILTER = new Set(['disabled', 'brand_name']);
const ROUTE_READ_FILTER = new Set(['brand_id', 'integration_id', 'enabled']);

/** `value` cast as the schema of `model` casts a set path. */
type Hydrating = {
  hydrate(row: Row): {
    set(path: string, value: unknown): unknown;
    toObject(): unknown;
    validateSync(paths?: string[]): Error | undefined;
  };
};

/** Refuses `set` as a `runValidators` update does: only the paths it sets are validated (Part 10). */
function validateSet(model: Hydrating, base: Row, set: Row): void {
  const document = model.hydrate(cloneRow(base));
  for (const [path, value] of Object.entries(set)) document.set(path, value);
  const error = document.validateSync(Object.keys(set));
  if (error) throw error;
}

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

/**
 * A lean read chain: `.select(fields)`, then `.session(s)` or not, then
 * `.lean()`, awaited (or, Part 10, `.exec()`-ed). `read(session, fields)`
 * answers the rows. A chain built with `whole` `true` reads every field and
 * takes no select (Part 10's `findOne` reads); with `'either'` it takes a
 * select or none (Part 13's whole `findById` read beside Part 9's selected
 * one).
 */
function leanRead(
  log: (method: string, args: unknown[]) => void,
  read: (session: unknown, fields: string | undefined) => unknown,
  whole: boolean | 'either' = false,
) {
  let fields: string | undefined;
  let session: unknown;
  const query = {
    select(projection: string) {
      if (whole === true) {
        throw new Error('the fake brand routes store reads this whole');
      }
      log('select', [projection]);
      fields = projection;
      return query;
    },
    session(value: unknown) {
      log('session', [value]);
      session = value;
      return query;
    },
    lean() {
      log('lean', []);
      const run = async () => {
        if (fields === undefined && whole === false) {
          throw new Error(
            'the fake brand routes store reads with a select only',
          );
        }
        return read(session, fields);
      };
      return leanAnswer(run);
    },
  };
  return query;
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
    find(filter: Row) {
      calls.push({ model: 'Offer', method: 'find', args: [filter] });
      refuseUnknown('filter', Object.keys(filter), OFFER_FILTER);
      return leanRead(
        (method, args) => calls.push({ model: 'Offer', method, args }),
        (session, fields) =>
          view(session)
            .offers.filter((each) => matches(each, filter))
            .map((each) => project(each, fields!)),
      );
    },
    /**
     * Awaited, answering a hydrated document; or (Part 12, the bulk import's
     * commission write) `.lean()`, answering the plain row.
     */
    findOneAndUpdate(filter: Row, update: Row, options: Row = {}) {
      calls.push({
        model: 'Offer',
        method: 'findOneAndUpdate',
        args: [filter, update, options],
      });
      const write = async (lean: boolean) => {
        refuseUnknown('filter', Object.keys(filter), OFFER_FILTER);
        refuseUnknown('update', Object.keys(update), OFFER_UPDATE);
        refuseUnknown('option', Object.keys(options), OFFER_OPTIONS);
        const rows = view(options.session).offers;
        const index = rows.findIndex((each) => matches(each, filter));
        if (index < 0) return null;
        const before = rows[index];
        if (options.runValidators === true) {
          validateSet(
            LocalOffer as unknown as Hydrating,
            before,
            (update.$set ?? {}) as Row,
          );
        }
        const after = {
          ...cloneRow(before),
          ...castSet(
            LocalOffer as unknown as Hydrating,
            before,
            (update.$set ?? {}) as Row,
          ),
          updatedAt: new Date(),
        };
        rows[index] = after;
        const answer = cloneRow(
          options.returnDocument === 'after' ? after : before,
        );
        return lean ? answer : LocalOffer.hydrate(answer);
      };
      return {
        then: thenable(() => write(false)).then,
        lean() {
          calls.push({ model: 'Offer', method: 'lean', args: [] });
          return leanAnswer(() => write(true));
        },
      };
    },
    /**
     * `findOne(filter)[.select(fields)][.session(s)]`, then `.lean()`; or
     * (Part 11, the Impact attach's own read) awaited with no select and no
     * `.lean()`, answering a document hydrated with the offer schema, as
     * Mongoose answers one.
     */
    findOne(filter: Row) {
      calls.push({ model: 'Offer', method: 'findOne', args: [filter] });
      refuseUnknown('filter', Object.keys(filter), OFFER_FILTER);
      const log = (method: string, args: unknown[]) =>
        calls.push({ model: 'Offer', method, args });
      let fields: string | undefined;
      let session: unknown;
      const read = () => {
        const row = view(session).offers.find((each) => matches(each, filter));
        if (!row) return null;
        return fields === undefined ? cloneRow(row) : project(row, fields);
      };
      const query = {
        select(projection: string) {
          log('select', [projection]);
          fields = projection;
          return query;
        },
        session(value: unknown) {
          log('session', [value]);
          session = value;
          return query;
        },
        lean() {
          log('lean', []);
          return leanAnswer(async () => read());
        },
        then<A, B>(
          onFulfilled?: (value: unknown) => A | PromiseLike<A>,
          onRejected?: (reason: unknown) => B | PromiseLike<B>,
        ) {
          const run = async () => {
            if (fields !== undefined) {
              throw new Error(
                'the fake brand routes store hydrates a whole offer only',
              );
            }
            const row = read();
            return row ? LocalOffer.hydrate(row) : null;
          };
          return run().then(onFulfilled, onRejected);
        },
      };
      return query;
    },
    // Part 10: the attach's manual program, as `Model.create([row], options)`.
    create(docs: Row[], options: Row = {}) {
      calls.push({ model: 'Offer', method: 'create', args: [docs, options] });
      return thenable(async () => {
        refuseUnknown('option', Object.keys(options), OFFER_CREATE_OPTIONS);
        if (!Array.isArray(docs) || docs.length !== 1) {
          throw new Error('the fake brand routes store creates one row');
        }
        const document = new LocalOffer(cloneRow(docs[0]));
        const error = document.validateSync();
        if (error) throw error;
        const now = new Date();
        const created: Row = {
          ...(document.toObject() as unknown as Row),
          createdAt: now,
          updatedAt: now,
          __v: 0,
        };
        const rows = view(options.session).offers;
        if (rows.some((each) => same(each._id, created._id))) {
          throw new Error('the fake brand routes store has that offer id');
        }
        rows.push(created);
        return [LocalOffer.hydrate(cloneRow(created))];
      });
    },
    // Part 10: the put-back and the Involve hold, awaited without `.exec()`.
    updateOne(filter: Row, update: Row, options?: Row) {
      calls.push({
        model: 'Offer',
        method: 'updateOne',
        args:
          options === undefined ? [filter, update] : [filter, update, options],
      });
      return thenable(async () => {
        refuseUnknown('filter', Object.keys(filter), OFFER_FILTER);
        refuseUnknown('update', Object.keys(update), OFFER_UPDATE_ONE);
        refuseUnknown(
          'option',
          Object.keys(options ?? {}),
          OFFER_UPDATE_ONE_OPTIONS,
        );
        const rows = view(options?.session).offers;
        const index = rows.findIndex((each) => matches(each, filter));
        if (index < 0) return { matchedCount: 0, modifiedCount: 0 };
        const before = rows[index];
        const after: Row = {
          ...cloneRow(before),
          ...castSet(
            LocalOffer as unknown as Hydrating,
            before,
            (update.$set ?? {}) as Row,
          ),
          updatedAt: new Date(),
        };
        for (const path of Object.keys((update.$unset ?? {}) as Row)) {
          delete after[path];
        }
        rows[index] = after;
        return { matchedCount: 1, modifiedCount: 1 };
      });
    },
  };

  const brandRouteModel = {
    find(filter: Row) {
      calls.push({ model: 'BrandRoute', method: 'find', args: [filter] });
      refuseUnknown('filter', Object.keys(filter), ROUTE_READ_FILTER);
      return leanRead(
        (method, args) => calls.push({ model: 'BrandRoute', method, args }),
        (session, fields) =>
          view(session)
            .routes.filter((each) => matches(each, filter))
            .map((each) => project(each, fields)),
      );
    },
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
    // Part 12: the bulk import's live brands by name.
    find(filter: Row) {
      calls.push({ model: 'Brand', method: 'find', args: [filter] });
      refuseUnknown('filter', Object.keys(filter), BRAND_FIND_FILTER);
      return leanRead(
        (method, args) => calls.push({ model: 'Brand', method, args }),
        (session, fields) =>
          view(session)
            .brands.filter((each) => matches(each, filter))
            .map((each) => project(each, fields!)),
      );
    },
    // Part 10: the attach's live brand, read whole. Part 12: the bulk
    // import's shop slug check, by slug, with a select.
    findOne(filter: Row) {
      calls.push({ model: 'Brand', method: 'findOne', args: [filter] });
      if ('shop_slug' in filter) {
        refuseUnknown('filter', Object.keys(filter), BRAND_SLUG_FILTER);
        return leanRead(
          (method, args) => calls.push({ model: 'Brand', method, args }),
          (session, fields) => {
            const row = view(session).brands.find((each) =>
              matches(each, filter),
            );
            return row ? project(row, fields!) : null;
          },
        );
      }
      refuseUnknown('filter', Object.keys(filter), BRAND_FIND_ONE_FILTER);
      return leanRead(
        (method, args) => calls.push({ model: 'Brand', method, args }),
        (session) => {
          const row = view(session).brands.find((each) =>
            matches(each, filter),
          );
          return row ? cloneRow(row) : null;
        },
        true,
      );
    },
    // Part 9 and 12: a selected read. Part 13: the integration save's
    // brand, read whole with no select.
    findById(id: unknown) {
      calls.push({ model: 'Brand', method: 'findById', args: [id] });
      return leanRead(
        (method, args) => calls.push({ model: 'Brand', method, args }),
        (session, fields) => {
          if (!(id instanceof Types.ObjectId)) {
            throw new Error('the fake brand routes store takes an ObjectId id');
          }
          const row = view(session).brands.find((each) => same(each._id, id));
          if (!row) return null;
          return fields === undefined ? cloneRow(row) : project(row, fields);
        },
        'either',
      );
    },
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
  const failingThenable = () =>
    thenable(async () => {
      throw down();
    });
  const failingRead = () => {
    const query = {
      select: () => query,
      session: () => query,
      lean: () =>
        leanAnswer(async () => {
          throw down();
        }),
      // Part 11: a hydrated read, awaited with no `.lean()`.
      then: failingThenable().then,
    };
    return query;
  };
  return {
    brandRouteModel: { findOneAndUpdate: failingExec, find: failingRead },
    brandModel: {
      findByIdAndUpdate: failingExec,
      findById: failingRead,
      findOne: failingRead,
      find: failingRead,
    },
    offerModel: {
      find: failingRead,
      // Awaited, or (Part 12) `.lean()`.
      findOneAndUpdate: failingRead,
      findOne: failingRead,
      create: failingThenable,
      updateOne: failingThenable,
    },
  };
}
