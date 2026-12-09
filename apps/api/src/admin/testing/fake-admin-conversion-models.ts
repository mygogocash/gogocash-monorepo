import mongoose, { Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { evaluate } from 'src/test-support/payout-new-evaluator';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import type { AdminConversionStore } from '../admin-conversion.port.contract';

/**
 * In-memory stand-ins for the three models `MongoAdminConversionAdapter`
 * holds (Conversion, User and Offer; the offers are also what the
 * conversion join reads), so the REAL adapter runs the port's contract in
 * CI, where the real-MongoDB spec skips (#6405 Parts 32b and 32c).
 *
 * The model answers the calls the adapter sends, the way Mongoose 9 answers
 * them, plus a query's `catch`, so an adapter that swallows a failure is
 * caught by the contract and not by a missing method. Any other method or
 * chain step is missing, so an adapter that adds one fails with a TypeError.
 * - `aggregate(pipeline[, options])` then `exec`. The pipeline is not cast,
 *   as Mongoose casts none. It runs these stages and refuses any other:
 *   `$match` (`mongoFilterMatches`), `$sort`, `$skip`, `$limit`, `$count`,
 *   `$lookup` from `offers` with `let` and a sub-pipeline of `$match:
 *   { $expr }` and `$limit`, `$unwind` of one path (with or without
 *   `preserveNullAndEmptyArrays`), `$addFields`, and `$project`. The only
 *   option it takes is `maxTimeMS`. Expressions run on
 *   `payout-new-evaluator`, which throws on an operator it does not know. A
 *   `$project` keeps `_id` unless it says `_id: 0`, keeps each field marked
 *   1 that the row has, works out each expression, and leaves out a field
 *   whose value is missing, as MongoDB does.
 * - `find(filter)` with `select`, `sort`, `skip`, `limit` and `lean`, then
 *   awaited, `exec` or `catch`; `findOne(filter, projection)` with
 *   `select`, `lean`, then awaited, `exec` or `catch`;
 *   `countDocuments(filter)`, awaited, `exec` or `catch`. Their filter is
 *   cast by Mongoose itself (the real schema on an unconnected Mongoose,
 *   `Query.cast`, which throws Mongoose's own CastError), then compared as
 *   MongoDB compares it. A lean read answers copies of the rows as stored; a
 *   projection or `select` (`'-field'`, or a list of fields, which keeps
 *   `_id`) keeps or drops fields as MongoDB does. A `findOne` that is not
 *   lean answers a document hydrated through the real schema (so a read
 *   that drops its `lean()` answers no plain row); a `find` that is not
 *   lean is refused.
 * - User: `findById(id)` with `lean`, then awaited, `exec` or `catch`, and
 *   `findOne(filter)`, which the adapter does not send (so a read by another
 *   filter is caught by an answer). Offer: `findOne(filter)`, as the
 *   Conversion `findOne`. A `findById` reads `{ _id: id }`, cast as
 *   Mongoose casts it; one that is not lean answers
 *   the member hydrated through the real member schema, so the schema casts
 *   each stored value (a username stored as a number reads as text).
 * - Rows come back in the order stored, unless a sort says otherwise. A sort
 *   orders by BSON type first (missing and null, numbers, strings, objects,
 *   ObjectIds, booleans, dates), then by value, and keeps the stored order
 *   of ties.
 * - A seed refuses what the stores' unique indexes refuse (`_id` in each;
 *   a conversion's provider identity; an offer's `source` with
 *   `offer_id`; a member's `id_firebase`, a missing one counted as null, as
 *   the index is not sparse): it fails with MongoDB's duplicate key error
 *   (11000) after the rows before it are stored, as an ordered `insertMany`
 *   does. The member schema's other unique indexes are sparse or partial on
 *   fields the contract never stores.
 *
 * Every call is kept in `calls`, in the order made, with every argument and
 * each chain step with its arguments. A broken store fails every read with
 * `STORE_DOWN` when it runs. A timed store gives each stored conversion
 * `msPerRow` of simulated server time: an aggregate whose `maxTimeMS` is
 * below the total rejects with MongoDB's MaxTimeMSExpired (code 50) and any
 * other read answers in full. Nothing sleeps.
 */

type Row = Record<string, unknown>;

export type FakeAdminConversionCall = {
  model: string;
  method: string;
  /** Every argument, as sent. */
  args: unknown[];
  /** The query method calls after the model call, in order, each with its arguments. */
  chain: Array<[string, ...unknown[]]>;
};

/** The error every read of a broken store fails with. */
export const STORE_DOWN = Object.freeze(
  Object.assign(new Error('synthetic: the admin conversion store is down'), {
    name: 'MongoServerError',
    code: 6,
  }),
);

const MAX_TIME_EXPIRED = () =>
  Object.assign(new Error('operation exceeded time limit'), {
    name: 'MongoServerError',
    code: 50,
    codeName: 'MaxTimeMSExpired',
  });

const DUPLICATE_KEY = () =>
  Object.assign(new Error('E11000 duplicate key error index: _id_'), {
    name: 'MongoServerError',
    code: 11000,
  });

/** A value as an index key: its BSON type and its value, a missing field as null. */
const indexed = (value: unknown): string =>
  value === undefined || value === null
    ? 'null'
    : value instanceof Types.ObjectId
      ? `objectId:${value.toHexString()}`
      : value instanceof Date
        ? `date:${value.getTime()}`
        : `${typeof value}:${String(value)}`;

/**
 * The unique indexes of each store, as keys of a row; `undefined` for a row
 * a partial index leaves out. Conversions: `_id`, and the provider identity
 * (`source`, `provider_account`, `provider_conversion_id`) when both of the
 * last two are text. Offers: `_id`, and `source` with `offer_id`. Members:
 * `_id`, and `id_firebase`.
 */
const UNIQUE_KEYS: Record<
  AdminConversionStore,
  Array<(row: Row) => string | undefined>
> = {
  conversions: [
    (row) => indexed(row._id),
    (row) =>
      typeof row.provider_account === 'string' &&
      typeof row.provider_conversion_id === 'string'
        ? JSON.stringify(
            [row.source, row.provider_account, row.provider_conversion_id].map(
              indexed,
            ),
          )
        : undefined,
  ],
  offers: [
    (row) => indexed(row._id),
    (row) => JSON.stringify([row.source, row.offer_id].map(indexed)),
  ],
  users: [(row) => indexed(row._id), (row) => indexed(row.id_firebase)],
};

/** A deep copy: plain objects and lists copied, ObjectIds and dates kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

const isPlainObject = (value: unknown): value is Row =>
  value !== null &&
  typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype;

/** MongoDB's sort order of BSON types. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (Array.isArray(value)) return 5;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  return 4;
}

function compareValues(a: unknown, b: unknown): number {
  const rank = typeRank(a) - typeRank(b);
  if (rank !== 0) return rank;
  if (a === undefined || a === null) return 0;
  const left =
    a instanceof Date
      ? a.getTime()
      : a instanceof Types.ObjectId
        ? a.toHexString()
        : a;
  const right =
    b instanceof Date
      ? b.getTime()
      : b instanceof Types.ObjectId
        ? b.toHexString()
        : b;
  if (typeof left !== 'number' && typeof left !== 'string') {
    throw new Error(`the fake sorts no value like ${JSON.stringify(a)}`);
  }
  if (left === right) return 0;
  return (left as number | string) < (right as number | string) ? -1 : 1;
}

/** A stable sort by a `{ field: 1 | -1 }` spec. */
function sortRows(rows: Row[], spec: unknown): Row[] {
  if (!isPlainObject(spec)) {
    throw new Error(`the fake sorts by no spec like ${JSON.stringify(spec)}`);
  }
  const keys = Object.entries(spec);
  for (const [, direction] of keys) {
    if (direction !== 1 && direction !== -1) {
      throw new Error(`the fake sorts by no spec like ${JSON.stringify(spec)}`);
    }
  }
  return rows
    .map((row, index) => ({ row, index }))
    .sort((x, y) => {
      for (const [field, direction] of keys) {
        const order = compareValues(x.row[field], y.row[field]);
        if (order !== 0) return order * (direction as number);
      }
      return x.index - y.index;
    })
    .map(({ row }) => row);
}

/** The one value of a stage or spec that must have exactly one key. */
function only(stage: Row, name: string): unknown {
  const keys = Object.keys(stage);
  if (keys.length !== 1 || keys[0] !== name) {
    throw new Error(`the fake runs no stage like ${JSON.stringify(stage)}`);
  }
  return stage[name];
}

/**
 * A `find` projection or `select`: `'-field'`, a space-separated list of
 * fields to keep (`_id` kept), or `{ field: 0 | 1 }`.
 */
function projectFound(row: Row, projection: unknown): Row {
  if (projection === undefined) return row;
  if (typeof projection === 'string') {
    if (/^[a-z_]+( [a-z_]+)*$/.test(projection)) {
      return projectFound(
        row,
        Object.fromEntries(projection.split(' ').map((field) => [field, 1])),
      );
    }
    if (!/^-[a-z_]+$/.test(projection)) {
      throw new Error(`the fake selects nothing like ${projection}`);
    }
    const { [projection.slice(1)]: _dropped, ...rest } = row;
    return rest;
  }
  if (!isPlainObject(projection)) {
    throw new Error(`the fake projects nothing like ${String(projection)}`);
  }
  const { _id: idFlag, ...fields } = projection;
  const values = Object.values(fields);
  if (!values.every((value) => value === 1)) {
    throw new Error(
      `the fake projects nothing like ${JSON.stringify(projection)}`,
    );
  }
  const kept: Row = {};
  if (idFlag !== 0 && '_id' in row) kept._id = row._id;
  for (const field of Object.keys(fields)) {
    if (field in row) kept[field] = row[field];
  }
  return kept;
}

/** An aggregate `$project`: inclusions, `_id: 0`, and computed fields. */
function projectStage(row: Row, spec: Row): Row {
  const out: Row = {};
  if (spec._id !== 0 && '_id' in row) out._id = row._id;
  for (const [field, value] of Object.entries(spec)) {
    if (field === '_id') {
      if (value !== 0 && value !== 1) {
        throw new Error(`the fake projects no _id like ${String(value)}`);
      }
      continue;
    }
    if (value === 1) {
      if (row[field] !== undefined) out[field] = row[field];
    } else if (
      isPlainObject(value) &&
      !Object.keys(value)[0]?.startsWith('$')
    ) {
      // An embedded document of expressions.
      out[field] = Object.fromEntries(
        Object.entries(value)
          .map(([key, expr]) => [key, evaluate(expr, row, {})] as const)
          .filter(([, inner]) => inner !== undefined),
      );
    } else if (value === 0) {
      throw new Error(`the fake excludes only _id, not ${field}`);
    } else {
      const computed = evaluate(value, row, {});
      if (computed !== undefined) out[field] = computed;
    }
  }
  return out;
}

/** Each store's model name, as Mongoose names it in a cast error. */
const MODEL_OF: Record<AdminConversionStore, string> = {
  conversions: Conversion.name,
  offers: Offer.name,
  users: User.name,
};

/**
 * The real schemas on a Mongoose that never connects: they only cast a
 * filter and hydrate a document.
 */
let schemaModels: Record<AdminConversionStore, mongoose.Model<Row>> | undefined;
function schemaModel(kind: AdminConversionStore): mongoose.Model<Row> {
  if (!schemaModels) {
    const unconnected = new mongoose.Mongoose();
    schemaModels = {
      conversions: unconnected.model<Row>(Conversion.name, ConversionSchema),
      offers: unconnected.model<Row>(Offer.name, OfferSchema),
      users: unconnected.model<Row>(User.name, UserSchema),
    };
  }
  return schemaModels[kind];
}

function castFilter(filter: unknown, kind: AdminConversionStore): Row {
  const model = schemaModel(kind);
  return model.find(filter as Row).cast(model) as Row;
}

/** A stored row as a document of the real schema, as a read without `lean()` answers it. */
const hydrated = (kind: AdminConversionStore, row: Row): unknown =>
  schemaModel(kind).hydrate(row);

export class FakeAdminConversionStore {
  readonly calls: FakeAdminConversionCall[] = [];
  private readonly rows: Record<AdminConversionStore, Row[]> = {
    conversions: [],
    offers: [],
    users: [],
  };

  private constructor(
    private readonly failing: boolean,
    private readonly msPerRow: number,
  ) {}

  /** A store that answers. */
  static working(): FakeAdminConversionStore {
    return new FakeAdminConversionStore(false, 0);
  }

  /** A store whose every read fails with `STORE_DOWN` when it runs. */
  static broken(): FakeAdminConversionStore {
    return new FakeAdminConversionStore(true, 0);
  }

  /** A store whose conversions take `msPerRow` of simulated server time each. */
  static timed(msPerRow: number): FakeAdminConversionStore {
    return new FakeAdminConversionStore(false, msPerRow);
  }

  reset(): void {
    this.rows.conversions = [];
    this.rows.offers = [];
    this.rows.users = [];
    this.calls.length = 0;
  }

  /** Stores rows as given; a repeated `_id` fails as an ordered insertMany does. */
  insert(kind: AdminConversionStore, rows: readonly Row[]): void {
    for (const row of rows) {
      const stored = copy(
        row._id === undefined ? { _id: new Types.ObjectId(), ...row } : row,
      );
      const keys = UNIQUE_KEYS[kind];
      for (const key of keys) {
        const value = key(stored);
        if (
          value !== undefined &&
          this.rows[kind].some((other) => key(other) === value)
        ) {
          throw DUPLICATE_KEY();
        }
      }
      this.rows[kind].push(stored);
    }
  }

  /** The Conversion model stand-in the adapter is given. */
  get conversionModel() {
    return {
      aggregate: (pipeline: Row[], ...rest: unknown[]) => {
        const call = this.newCall('Conversion', 'aggregate', [
          pipeline,
          ...rest,
        ]);
        return {
          exec: () => {
            call.chain.push(['exec']);
            return Promise.resolve().then(() =>
              this.runPipeline(pipeline, rest[0]),
            );
          },
        };
      },
      find: (filter: Row, ...rest: unknown[]) => {
        const call = this.newCall('Conversion', 'find', [filter, ...rest]);
        if (rest.length > 0) refuseArgs('find', rest);
        let projection: unknown;
        let sort: unknown;
        let skip = 0;
        let limit = 0;
        let lean = false;
        const run = () =>
          Promise.resolve().then(() => {
            if (!lean) throw new Error('the fake answers lean finds only');
            let found = this.matched(
              'conversions',
              castFilter(filter, 'conversions'),
            );
            if (sort !== undefined) found = sortRows(found, sort);
            found = found.slice(skip, limit > 0 ? skip + limit : undefined);
            return found.map((row) => projectFound(copy(row), projection));
          });
        const query = {
          select: (value: unknown) => {
            call.chain.push(['select', value]);
            projection = value;
            return query;
          },
          sort: (value: unknown) => {
            call.chain.push(['sort', value]);
            sort = value;
            return query;
          },
          skip: (value: number) => {
            call.chain.push(['skip', value]);
            skip = value;
            return query;
          },
          limit: (value: number) => {
            call.chain.push(['limit', value]);
            limit = value;
            return query;
          },
          lean: () => {
            call.chain.push(['lean']);
            lean = true;
            return query;
          },
          exec: () => {
            call.chain.push(['exec']);
            return run();
          },
          then: <A, B>(
            ok: (rows: Row[]) => A,
            fail?: (error: unknown) => B,
          ) => {
            call.chain.push(['then']);
            return run().then(ok, fail);
          },
          catch: <B>(fail: (error: unknown) => B) => {
            call.chain.push(['catch']);
            return run().catch(fail);
          },
        };
        return query;
      },
      findOne: (filter: Row, ...rest: unknown[]) =>
        this.findOneQuery('conversions', 'findOne', filter, rest),
      countDocuments: (filter: Row, ...rest: unknown[]) => {
        const call = this.newCall('Conversion', 'countDocuments', [
          filter,
          ...rest,
        ]);
        if (rest.length > 0) refuseArgs('countDocuments', rest);
        const run = () =>
          Promise.resolve().then(
            () =>
              this.matched('conversions', castFilter(filter, 'conversions'))
                .length,
          );
        return {
          exec: () => {
            call.chain.push(['exec']);
            return run();
          },
          then: <A, B>(
            ok: (count: number) => A,
            fail?: (error: unknown) => B,
          ) => {
            call.chain.push(['then']);
            return run().then(ok, fail);
          },
          catch: <B>(fail: (error: unknown) => B) => {
            call.chain.push(['catch']);
            return run().catch(fail);
          },
        };
      },
    };
  }

  /** The User model stand-in the adapter is given. */
  get userModel() {
    return {
      findById: (id: unknown, ...rest: unknown[]) =>
        this.findOneQuery('users', 'findById', id, rest),
      // Not sent by the adapter; here so a read by another filter is caught
      // by the contract's answer, not by a missing method.
      findOne: (filter: Row, ...rest: unknown[]) =>
        this.findOneQuery('users', 'findOne', filter, rest),
    };
  }

  /** The Offer model stand-in the adapter is given. */
  get offerModel() {
    return {
      findOne: (filter: Row, ...rest: unknown[]) =>
        this.findOneQuery('offers', 'findOne', filter, rest),
    };
  }

  /**
   * A `findOne(filter[, projection])` or `findById(id)` query on one store:
   * `select`, `lean`, then `exec`, awaited, or `catch`. The first stored row
   * the cast filter matches, cut by the projection and the select; lean, a
   * copy of it; otherwise a document hydrated through the real schema.
   */
  private findOneQuery(
    kind: AdminConversionStore,
    method: 'findOne' | 'findById',
    filterOrId: unknown,
    rest: unknown[],
  ) {
    const projection = method === 'findOne' ? rest[0] : undefined;
    const extra = method === 'findOne' ? rest.slice(1) : rest;
    const call = this.newCall(
      MODEL_OF[kind],
      method,
      method === 'findOne' && rest.length === 0
        ? [filterOrId]
        : [filterOrId, ...rest],
    );
    if (extra.length > 0) refuseArgs(method, extra);
    let select: unknown;
    let lean = false;
    const run = () =>
      Promise.resolve().then(() => {
        const filter = method === 'findById' ? { _id: filterOrId } : filterOrId;
        const [first] = this.matched(kind, castFilter(filter, kind));
        if (!first) return null;
        const row = projectFound(projectFound(copy(first), projection), select);
        return lean ? row : hydrated(kind, row);
      });
    const query = {
      select: (value: unknown) => {
        call.chain.push(['select', value]);
        select = value;
        return query;
      },
      lean: () => {
        call.chain.push(['lean']);
        lean = true;
        return query;
      },
      exec: () => {
        call.chain.push(['exec']);
        return run();
      },
      then: <A, B>(ok: (row: unknown) => A, fail?: (error: unknown) => B) => {
        call.chain.push(['then']);
        return run().then(ok, fail);
      },
      catch: <B>(fail: (error: unknown) => B) => {
        call.chain.push(['catch']);
        return run().catch(fail);
      },
    };
    return query;
  }

  private newCall(
    model: string,
    method: string,
    args: unknown[],
  ): FakeAdminConversionCall {
    const call: FakeAdminConversionCall = { model, method, args, chain: [] };
    this.calls.push(call);
    return call;
  }

  private matched(kind: AdminConversionStore, filter: Row): Row[] {
    if (this.failing) throw STORE_DOWN;
    return this.rows[kind].filter((row) => mongoFilterMatches(row, filter));
  }

  private runPipeline(pipeline: Row[], options: unknown): Row[] {
    if (this.failing) throw STORE_DOWN;
    if (options !== undefined) {
      const { maxTimeMS, ...other } = options as Row;
      if (
        Object.keys(other).length > 0 ||
        (maxTimeMS !== undefined && typeof maxTimeMS !== 'number')
      ) {
        throw new Error(
          `the fake takes no aggregate options like ${JSON.stringify(options)}`,
        );
      }
      if (
        typeof maxTimeMS === 'number' &&
        maxTimeMS < this.rows.conversions.length * this.msPerRow
      ) {
        throw MAX_TIME_EXPIRED();
      }
    }
    let rows = this.rows.conversions.map((row) => copy(row));
    for (const stage of pipeline) {
      const name = Object.keys(stage)[0];
      if (name === '$match') {
        const filter = only(stage, '$match') as Row;
        rows = rows.filter((row) => mongoFilterMatches(row, filter));
      } else if (name === '$sort') {
        rows = sortRows(rows, only(stage, '$sort'));
      } else if (name === '$skip') {
        rows = rows.slice(only(stage, '$skip') as number);
      } else if (name === '$limit') {
        rows = rows.slice(0, only(stage, '$limit') as number);
      } else if (name === '$count') {
        const field = only(stage, '$count') as string;
        rows = rows.length === 0 ? [] : [{ [field]: rows.length }];
      } else if (name === '$lookup') {
        rows = this.runLookup(only(stage, '$lookup') as Row, rows);
      } else if (name === '$unwind') {
        rows = unwind(only(stage, '$unwind') as Row, rows);
      } else if (name === '$addFields') {
        const fields = only(stage, '$addFields') as Row;
        rows = rows.map((row) => ({
          ...row,
          ...Object.fromEntries(
            Object.entries(fields).map(([key, expr]) => [
              key,
              evaluate(expr, row, {}),
            ]),
          ),
        }));
      } else if (name === '$project') {
        const spec = only(stage, '$project') as Row;
        rows = rows.map((row) => projectStage(row, spec));
      } else {
        throw new Error(`the fake runs no stage ${name}`);
      }
    }
    return rows;
  }

  private runLookup(spec: Row, rows: Row[]): Row[] {
    const { from, let: lets, pipeline, as, ...rest } = spec;
    if (
      Object.keys(rest).length > 0 ||
      from !== 'offers' ||
      typeof as !== 'string' ||
      !Array.isArray(pipeline)
    ) {
      throw new Error(`the fake runs no $lookup like ${JSON.stringify(spec)}`);
    }
    return rows.map((row) => {
      const vars = Object.fromEntries(
        Object.entries((lets ?? {}) as Row).map(([key, expr]) => [
          key,
          evaluate(expr, row, {}),
        ]),
      );
      let joined = this.rows.offers.map((offer) => copy(offer));
      for (const stage of pipeline as Row[]) {
        const name = Object.keys(stage)[0];
        if (name === '$match') {
          const expr = only(only(stage, '$match') as Row, '$expr');
          joined = joined.filter((offer) =>
            Boolean(evaluate(expr, offer, vars)),
          );
        } else if (name === '$limit') {
          joined = joined.slice(0, only(stage, '$limit') as number);
        } else {
          throw new Error(`the fake runs no $lookup stage ${name}`);
        }
      }
      return { ...row, [as]: joined };
    });
  }
}

/**
 * `$unwind` of one top-level path, as MongoDB runs it. Without
 * `preserveNullAndEmptyArrays: true`, a row whose field is missing, null or
 * an empty array is dropped; with it, the row is kept (an empty array is
 * removed from it).
 */
function unwind(spec: Row, rows: Row[]): Row[] {
  const { path, preserveNullAndEmptyArrays, ...rest } = spec;
  if (
    typeof path !== 'string' ||
    !path.startsWith('$') ||
    path.includes('.') ||
    (preserveNullAndEmptyArrays !== undefined &&
      typeof preserveNullAndEmptyArrays !== 'boolean') ||
    Object.keys(rest).length > 0
  ) {
    throw new Error(`the fake runs no $unwind like ${JSON.stringify(spec)}`);
  }
  const field = path.slice(1);
  const keepEmpty = preserveNullAndEmptyArrays === true;
  return rows.flatMap((row) => {
    const value = row[field];
    if (value === undefined || value === null) return keepEmpty ? [row] : [];
    if (!Array.isArray(value)) return [row];
    if (value.length === 0) {
      if (!keepEmpty) return [];
      const { [field]: _dropped, ...kept } = row;
      return [kept];
    }
    return value.map((each) => ({ ...row, [field]: each }));
  });
}

function refuseArgs(method: string, args: unknown[]): never {
  throw new Error(
    `the fake ${method} takes no arguments like ${JSON.stringify(args)}`,
  );
}
