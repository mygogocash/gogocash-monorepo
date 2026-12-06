import mongoose, { type Schema, Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { Withdraw, WithdrawSchema } from '../schemas/withdraw.schema';
import type { WithdrawHistoryStoreKind } from '../withdraw-history-read.port.contract';

/**
 * In-memory stand-ins for the two models behind the member's withdrawal
 * history (#6405 Part 25b), for the port's history contract on a store CI can
 * run. The real MongoDB spec skips in CI. Kept apart from
 * `fake-withdraw-read-models.ts`, whose Part 24 call-shape pins rely on that
 * fake having no `skip`, `limit`, `sort`, `countDocuments` or `populate`.
 *
 * - A filter is cast by Mongoose itself: each model is the real schema on an
 *   unconnected Mongoose, and `Query.cast` gives the filter Mongoose would
 *   send. Then it is compared as MongoDB compares it (`mongoFilterMatches`).
 * - The paths the schema hides (`select: false`) are left out of every row
 *   answered, as Mongoose's default projection leaves them out.
 * - Each model answers only the calls the history sends:
 *   `find(filter)` then any of `skip`, `limit`, `sort` and then `lean`;
 *   `countDocuments(filter)`, awaited; `findOne(filter)` awaited, or then
 *   `populate(path, select)` and `lean`. Any other method is missing, so an
 *   adapter that adds one fails instead of being ignored. Every call is kept
 *   in `calls`, in order, with each chained method and its arguments and
 *   every model-call argument after the first.
 * - A sort runs before skip and limit, whatever order they were chained in,
 *   as MongoDB runs them. A sort takes one field: descending puts a missing
 *   field last.
 * - `populate` replaces the path with the referenced row's `_id` and the
 *   selected fields it holds, or with null when no row has that id. The
 *   stored value is cast to the referenced model's `_id` type first, as real
 *   populate casts it: a 24-hex string names the row it spells, and text that
 *   is no id rejects with Mongoose's own `CastError`. A stored null or a
 *   missing path stays as it is.
 * - Rows otherwise come back in the order they were stored.
 * - `failWith` makes every read of that model fail with that value when it
 *   runs.
 */
type Row = Record<string, unknown>;

export type FakeWithdrawHistoryCall = {
  model: string;
  method: 'find' | 'countDocuments' | 'findOne';
  /** Each method chained after the model call, with its arguments. */
  chain: Array<[string, ...unknown[]]>;
  /** Every argument after the first, as sent. */
  args: unknown[];
  filter: unknown;
};

/** A deep copy of plain data; ObjectIds and dates are kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

/** A thenable that runs `read` once it is awaited, as a Mongoose query. */
function lazily<T>(read: () => T) {
  return {
    then: <A, B>(ok: (value: T) => A, fail?: (error: unknown) => B) =>
      Promise.resolve().then(read).then(ok, fail),
  };
}

export class FakeWithdrawHistoryModel {
  docs: Row[] = [];
  /** When set, every read fails with it when it runs. */
  failWith: unknown = undefined;
  /** The real schema on a Mongoose that never connects: it only casts. */
  private readonly caster: mongoose.Model<Row>;
  private readonly hidden: string[];

  constructor(
    readonly name: string,
    schema: Schema,
    readonly calls: FakeWithdrawHistoryCall[],
    /** The other models, by model name, for `populate`. */
    private readonly byName: (model: string) => FakeWithdrawHistoryModel,
    private readonly refs: Record<string, string> = {},
  ) {
    this.caster = new mongoose.Mongoose().model<Row>(name, schema);
    this.hidden = Object.entries(schema.paths)
      .filter(([, type]) => (type.options as Row)?.select === false)
      .map(([pathName]) => pathName);
  }

  private matched(filter: unknown): Row[] {
    if (this.failWith !== undefined) throw this.failWith;
    const cast = this.caster.find(filter as Row).cast(this.caster) as Row;
    return this.docs
      .filter((doc) => mongoFilterMatches(doc, cast))
      .map((doc) => {
        const row = copy(doc);
        for (const pathName of this.hidden) delete row[pathName];
        return row;
      });
  }

  private newCall(
    method: FakeWithdrawHistoryCall['method'],
    filter: unknown,
    args: unknown[],
  ): FakeWithdrawHistoryCall {
    const call: FakeWithdrawHistoryCall = {
      model: this.name,
      method,
      chain: [],
      args,
      filter,
    };
    this.calls.push(call);
    return call;
  }

  /** `find(filter)`, then `skip`, `limit` and `sort` in any order, then `lean`. */
  find(filter: Row, ...args: unknown[]) {
    const call = this.newCall('find', filter, args);
    let skip = 0;
    let limit = 0;
    let sort: Row | undefined;
    const query = {
      skip: (n: number) => {
        call.chain.push(['skip', n]);
        skip = n;
        return query;
      },
      limit: (n: number) => {
        call.chain.push(['limit', n]);
        limit = n;
        return query;
      },
      sort: (spec: Row) => {
        call.chain.push(['sort', spec]);
        sort = spec;
        return query;
      },
      lean: () => {
        call.chain.push(['lean']);
        return lazily(() => {
          let rows = this.matched(filter);
          if (sort) rows = sortedBy(rows, sort);
          rows = rows.slice(skip);
          return limit > 0 ? rows.slice(0, limit) : rows;
        });
      },
    };
    return query;
  }

  /** `countDocuments(filter)`, awaited. */
  countDocuments(filter: Row, ...args: unknown[]) {
    this.newCall('countDocuments', filter, args);
    return lazily(() => this.matched(filter).length);
  }

  /**
   * `findOne(filter).populate(path, select).lean()`, awaited; or
   * `findOne(filter)` awaited by itself, which answers a document hydrated
   * by the real schema (`Model.hydrate`), so `toObject()` fills the schema's
   * defaults as a real hydrated read does.
   */
  findOne(filter: Row, ...args: unknown[]) {
    const call = this.newCall('findOne', filter, args);
    const populated: Array<[string, string]> = [];
    const query = {
      then: <A, B>(ok: (row: Row | null) => A, fail?: (error: unknown) => B) =>
        lazily(() => {
          const row = this.matched(filter)[0];
          return row ? (this.caster.hydrate(row) as unknown as Row) : null;
        }).then(ok, fail),
      populate: (pathName: string, select: string) => {
        call.chain.push(['populate', pathName, select]);
        populated.push([pathName, select]);
        return query;
      },
      lean: () => {
        call.chain.push(['lean']);
        return lazily(() => {
          const row = this.matched(filter)[0];
          if (!row) return null;
          for (const [pathName, select] of populated) {
            row[pathName] = this.populateOne(pathName, select, row[pathName]);
          }
          return row;
        });
      },
    };
    return query;
  }

  /**
   * `value` cast to this model's `_id` type by Mongoose's own query cast, so
   * a value that is no id rejects with the `CastError` real populate raises.
   */
  private castId(value: unknown): Types.ObjectId {
    const cast = this.caster.find({ _id: value } as Row).cast(this.caster) as {
      _id: Types.ObjectId;
    };
    return cast._id;
  }

  private populateOne(pathName: string, select: string, id: unknown): unknown {
    const target = this.refs[pathName];
    if (!target) throw new Error(`the fake has no ref for ${pathName}`);
    const model = this.byName(target);
    if (model.failWith !== undefined) throw model.failWith;
    if (id === undefined || id === null) return id;
    const ownerId = model.castId(id);
    const found = model.docs.find(
      (doc) => doc._id instanceof Types.ObjectId && doc._id.equals(ownerId),
    );
    if (!found) return null;
    const fields = select.split(/\s+/).filter(Boolean);
    return Object.fromEntries(
      ['_id', ...fields]
        .filter((field) => field in found)
        .map((field) => [field, copy(found[field])]),
    );
  }
}

/** Rows sorted by one field, as MongoDB sorts dates and numbers. */
function sortedBy(rows: Row[], spec: Row): Row[] {
  const keys = Object.keys(spec);
  if (keys.length !== 1 || (spec[keys[0]] !== 1 && spec[keys[0]] !== -1)) {
    throw new Error(`the fake sorts by no spec like ${JSON.stringify(spec)}`);
  }
  const [field] = keys;
  const direction = spec[field] as number;
  const valueOf = (row: Row): number | null => {
    const value = row[field];
    if (value === undefined || value === null) return null;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number') return value;
    throw new Error(`the fake sorts no ${typeof value} in ${field}`);
  };
  return [...rows].sort((a, b) => {
    const left = valueOf(a);
    const right = valueOf(b);
    // A missing value sorts lowest, as null does in MongoDB.
    if (left === right) return 0;
    if (left === null) return -direction;
    if (right === null) return direction;
    return left < right ? -direction : direction;
  });
}

export type FakeWithdrawHistoryModels = Record<
  WithdrawHistoryStoreKind,
  FakeWithdrawHistoryModel
> & {
  /** Every read of every model, in the order it was made. */
  calls: FakeWithdrawHistoryCall[];
};

/** The two models on the real schemas, sharing one call log. */
export function fakeWithdrawHistoryModels(): FakeWithdrawHistoryModels {
  const calls: FakeWithdrawHistoryCall[] = [];
  const byName: Record<string, FakeWithdrawHistoryModel> = {};
  const lookup = (name: string) => {
    const model = byName[name];
    if (!model) throw new Error(`the fake has no model ${name}`);
    return model;
  };
  const users = new FakeWithdrawHistoryModel(
    User.name,
    UserSchema,
    calls,
    lookup,
  );
  const withdraws = new FakeWithdrawHistoryModel(
    Withdraw.name,
    WithdrawSchema,
    calls,
    lookup,
    { user_id: User.name },
  );
  byName[users.name] = users;
  byName[withdraws.name] = withdraws;
  return { users, withdraws, calls };
}
