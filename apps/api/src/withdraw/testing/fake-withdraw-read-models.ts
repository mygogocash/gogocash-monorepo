import mongoose, { type Schema, Types } from 'mongoose';

import {
  WalletAdjustment,
  WalletAdjustmentSchema,
} from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { evaluate } from 'src/test-support/payout-new-evaluator';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';

import { Conversion, ConversionSchema } from '../schemas/conversion.schema';
import { FeeRate, FeeRateSchema } from '../schemas/feeRate.schema';
import { Withdraw, WithdrawSchema } from '../schemas/withdraw.schema';
import type { WithdrawReadStoreKind } from '../withdraw-read.port.contract';

/**
 * In-memory stand-ins for the seven models behind the withdraw balance
 * gate's reads (#6405 Part 24), for the port's contract on a store CI can
 * run. The real MongoDB spec skips in CI.
 *
 * - A `find`, `findOne` or `findById` filter is cast by Mongoose itself:
 *   each model is the real schema on an unconnected Mongoose, and
 *   `Query.cast` gives the filter Mongoose would send. Then it is compared as
 *   MongoDB compares it (`mongoFilterMatches`), except a clause whose value
 *   is an empty list (`mycashback_id: []`), which matches a stored empty
 *   list only, as MongoDB's whole-array equality does.
 * - An `aggregate` pipeline is not cast, as Mongoose casts none. The fake
 *   runs exactly the four stages the gate sends and refuses any other:
 *   `$match`; `$lookup` from `offers` with `let` and a sub-pipeline of one
 *   `$match: { $expr }` and `$limit`; `$unwind` of that field with
 *   `preserveNullAndEmptyArrays: true` (an empty match leaves the field
 *   out); and `$addFields`. Expressions run on `payout-new-evaluator`, which
 *   throws on an operator it does not know.
 * - A read that is not lean answers a document hydrated by the real schema
 *   (`Model.hydrate`), so `toObject()` casts each value and fills the
 *   schema's defaults, as a real hydrated read does. A lean read answers a
 *   copy of the row as stored.
 * - Each model answers only the calls the adapter sends: `find` then `lean`;
 *   `findOne` then `exec`; `findById` then `lean`; `aggregate`, awaited.
 *   Any other method is missing, so an adapter that adds one fails instead
 *   of being ignored. Every call is kept in `calls`, in the order it was
 *   made, with its chain.
 * - Rows come back in the order they were stored.
 * - `failWith` makes every read of that model fail with that value when it
 *   runs.
 */
type Row = Record<string, unknown>;

export type FakeWithdrawReadCall = {
  model: string;
  method: 'find' | 'findOne' | 'findById' | 'aggregate';
  /** The query method calls after the model call, in order. */
  chain: string[];
  filter?: unknown;
  pipeline?: Row[];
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

/**
 * The filter `mongoFilterMatches` reads: an `$in` of regular expressions
 * (the user-scoped approved statuses) becomes one `$regex` that matches
 * where any of them does, as MongoDB's `$in` does with patterns.
 */
function readable(filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).map(([key, condition]) => {
      if (key === '$or' || key === '$and' || key === '$nor') {
        return [key, (condition as Row[]).map(readable)];
      }
      const $in =
        condition && typeof condition === 'object'
          ? (condition as Row).$in
          : undefined;
      if (
        Array.isArray($in) &&
        $in.length > 0 &&
        $in.every((option) => option instanceof RegExp) &&
        Object.keys(condition as Row).length === 1
      ) {
        const patterns = $in as RegExp[];
        const flags = patterns[0].flags;
        if (!patterns.every((pattern) => pattern.flags === flags)) {
          throw new Error(
            'the fake reads an $in of patterns with one flag set',
          );
        }
        const either = patterns.map((pattern) => `(?:${pattern.source})`);
        return [key, { $regex: new RegExp(either.join('|'), flags) }];
      }
      return [key, condition];
    }),
  );
}

/**
 * `mongoFilterMatches`, with whole-array equality for an empty list (a
 * top-level clause only) and patterns in `$in`.
 */
function matches(doc: Row, filter: Row): boolean {
  const rest: Row = {};
  for (const [key, condition] of Object.entries(filter)) {
    if (Array.isArray(condition) && condition.length === 0) {
      const value = doc[key];
      if (!Array.isArray(value) || value.length !== 0) return false;
    } else {
      rest[key] = condition;
    }
  }
  return mongoFilterMatches(doc, readable(rest));
}

function only(stage: Row, name: string): unknown {
  const keys = Object.keys(stage);
  if (keys.length !== 1 || keys[0] !== name) {
    throw new Error(`the fake runs no stage like ${JSON.stringify(stage)}`);
  }
  return stage[name];
}

export class FakeWithdrawReadModel {
  docs: Row[] = [];
  /** When set, every read fails with it when it runs. */
  failWith: unknown = undefined;
  /** The real schema on a Mongoose that never connects: it only casts. */
  private readonly caster: mongoose.Model<Row>;

  constructor(
    readonly name: string,
    schema: Schema,
    readonly calls: FakeWithdrawReadCall[],
    /** The other models, for `$lookup`. */
    private readonly lookup: (collection: string) => FakeWithdrawReadModel,
  ) {
    this.caster = new mongoose.Mongoose().model<Row>(name, schema);
  }

  private matched(filter: Row): Row[] {
    if (this.failWith !== undefined) throw this.failWith;
    return this.docs.filter((doc) => matches(doc, filter));
  }

  private answer(rows: Row[], lean: boolean): Row[] {
    return rows.map((doc) =>
      lean ? copy(doc) : (this.caster.hydrate(copy(doc)) as unknown as Row),
    );
  }

  private newCall(
    method: FakeWithdrawReadCall['method'],
    extra: Partial<FakeWithdrawReadCall>,
  ): FakeWithdrawReadCall {
    const call = { model: this.name, method, chain: [], ...extra };
    this.calls.push(call);
    return call;
  }

  /** `find(filter).lean()`, awaited. */
  find(filter: Row) {
    const call = this.newCall('find', { filter });
    return {
      lean: () => {
        call.chain.push('lean');
        return {
          then: <A, B>(ok: (rows: Row[]) => A, fail?: (error: unknown) => B) =>
            Promise.resolve()
              .then(() => {
                const cast = this.caster.find(filter).cast(this.caster) as Row;
                return this.answer(this.matched(cast), true);
              })
              .then(ok, fail),
        };
      },
    };
  }

  /** `findOne(filter).exec()`: a hydrated document, or null. */
  findOne(filter?: Row) {
    const call = this.newCall('findOne', { filter });
    return {
      exec: async (): Promise<Row | null> => {
        call.chain.push('exec');
        const cast = this.caster.find(filter).cast(this.caster) as Row;
        return this.answer(this.matched(cast).slice(0, 1), false)[0] ?? null;
      },
    };
  }

  /** `findById(id).lean()`, awaited: a plain row, or null. */
  findById(id: unknown) {
    const call = this.newCall('findById', { filter: id });
    return {
      lean: () => {
        call.chain.push('lean');
        return {
          then: <A, B>(
            ok: (row: Row | null) => A,
            fail?: (error: unknown) => B,
          ) =>
            Promise.resolve()
              .then(() => {
                const cast = this.caster.findById(id).cast(this.caster) as Row;
                return (
                  this.answer(this.matched(cast).slice(0, 1), true)[0] ?? null
                );
              })
              .then(ok, fail),
        };
      },
    };
  }

  /** `aggregate(pipeline)`, awaited: the four stages the gate sends. */
  aggregate(pipeline: Row[]) {
    this.newCall('aggregate', { pipeline });
    return {
      then: <A, B>(ok: (rows: Row[]) => A, fail?: (error: unknown) => B) =>
        Promise.resolve()
          .then(() => this.runPipeline(pipeline))
          .then(ok, fail),
    };
  }

  private runPipeline(pipeline: Row[]): Row[] {
    if (this.failWith !== undefined) throw this.failWith;
    let rows = this.docs.map(copy);
    for (const stage of pipeline) {
      const name = Object.keys(stage)[0];
      if (name === '$match') {
        const filter = only(stage, '$match') as Row;
        rows = rows.filter((doc) => matches(doc, filter));
      } else if (name === '$lookup') {
        rows = this.runLookup(only(stage, '$lookup') as Row, rows);
      } else if (name === '$unwind') {
        const spec = only(stage, '$unwind') as Row;
        if (
          typeof spec.path !== 'string' ||
          spec.preserveNullAndEmptyArrays !== true ||
          Object.keys(spec).length !== 2
        ) {
          throw new Error(
            `the fake runs no $unwind like ${JSON.stringify(spec)}`,
          );
        }
        const field = spec.path.slice(1);
        rows = rows.flatMap((doc) => {
          const value = doc[field];
          if (!Array.isArray(value)) return [doc];
          if (value.length === 0) {
            const { [field]: _dropped, ...rest } = doc;
            return [rest];
          }
          return value.map((each) => ({ ...doc, [field]: each }));
        });
      } else if (name === '$addFields') {
        const fields = only(stage, '$addFields') as Row;
        rows = rows.map((doc) => {
          const added = Object.fromEntries(
            Object.entries(fields).map(([key, expr]) => [
              key,
              evaluate(expr, doc, {}),
            ]),
          );
          return { ...doc, ...added };
        });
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
      typeof from !== 'string' ||
      typeof as !== 'string' ||
      !Array.isArray(pipeline)
    ) {
      throw new Error(`the fake runs no $lookup like ${JSON.stringify(spec)}`);
    }
    const foreign = this.lookup(from);
    return rows.map((doc) => {
      const vars = Object.fromEntries(
        Object.entries((lets ?? {}) as Row).map(([key, expr]) => [
          key,
          evaluate(expr, doc, {}),
        ]),
      );
      let joined = foreign.docs.map(copy);
      if (foreign.failWith !== undefined) throw foreign.failWith;
      for (const stage of pipeline as Row[]) {
        const name = Object.keys(stage)[0];
        if (name === '$match') {
          const match = only(stage, '$match') as Row;
          const expr = only(match, '$expr');
          joined = joined.filter((row) => Boolean(evaluate(expr, row, vars)));
        } else if (name === '$limit') {
          joined = joined.slice(0, only(stage, '$limit') as number);
        } else {
          throw new Error(`the fake runs no $lookup stage ${name}`);
        }
      }
      return { ...doc, [as]: joined };
    });
  }
}

export type FakeWithdrawReadModels = Record<
  WithdrawReadStoreKind,
  FakeWithdrawReadModel
> & {
  /** Every read of every model, in the order it was made. */
  calls: FakeWithdrawReadCall[];
};

/** Seven empty models on the real schemas, sharing one call log. */
export function fakeWithdrawReadModels(): FakeWithdrawReadModels {
  const calls: FakeWithdrawReadCall[] = [];
  const byCollection: Record<string, FakeWithdrawReadModel> = {};
  const model = (name: string, schema: Schema, collection: string) => {
    const made = new FakeWithdrawReadModel(name, schema, calls, (from) => {
      const target = byCollection[from];
      if (!target) throw new Error(`the fake has no collection ${from}`);
      return target;
    });
    byCollection[collection] = made;
    return made;
  };
  return {
    users: model(User.name, UserSchema, 'users'),
    feeRates: model(FeeRate.name, FeeRateSchema, 'feerates'),
    conversions: model(Conversion.name, ConversionSchema, 'conversions'),
    offers: model(Offer.name, OfferSchema, 'offers'),
    withdraws: model(Withdraw.name, WithdrawSchema, 'withdraws'),
    walletAdjustments: model(
      WalletAdjustment.name,
      WalletAdjustmentSchema,
      'walletadjustments',
    ),
    myCashbackAccounts: model(
      UserMyCashback.name,
      UserMyCashbackSchema,
      'usermycashbacks',
    ),
    calls,
  };
}
