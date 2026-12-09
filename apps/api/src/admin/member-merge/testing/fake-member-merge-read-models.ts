import mongoose, { type Schema, Types } from 'mongoose';

import {
  MembershipTier,
  MembershipTierSchema,
} from 'src/admin/membership/schemas/membership-tier.schema';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  UserAdmin,
  UserAdminSchema,
} from 'src/admin/user-admin/schemas/user-admin.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';

import type { MemberMergeStoreKind } from '../member-merge.port.contract';

/**
 * In-memory stand-ins for the eight models behind the member-merge compare
 * sheet's reads (#6405 Part 5), for the port's contract on a store CI can
 * run. The real MongoDB spec skips in CI.
 *
 * - The filter is cast by Mongoose itself: each model is the real schema on
 *   an unconnected Mongoose, and `Query.cast` gives the filter Mongoose would
 *   send. So an ObjectId path casts a hex text to an ObjectId (memberships'
 *   `user_id`), a String path an ObjectId to its hex text (`referred_by`),
 *   and a Mixed path (`@Prop({ type: Types.ObjectId })`, #2867) casts
 *   nothing. A value that does not cast fails the read with Mongoose's own
 *   CastError. Then the cast filter is compared as MongoDB compares it
 *   (`mongoFilterMatches`: an ObjectId matches only an equal ObjectId, a null
 *   a missing field), with no cast of its own.
 * - Each model answers only the calls the adapter sends: `find` then
 *   `select`, `limit`, `lean`, `maxTimeMS` and `exec`; `findOne` and
 *   `findById` then `select`, `lean`, `maxTimeMS` and `exec`; and
 *   `countDocuments` then `maxTimeMS` and `exec`. Any other method is
 *   missing, so an adapter that adds one fails instead of being ignored.
 *   Every call is kept in `calls`, with its chain in the order it was called.
 * - A projection is `{ field: 1 }` entries, with `_id: 0` to leave the id
 *   out; `_id` comes otherwise, as MongoDB answers.
 * - Rows come back in the order they were stored, and a copy each time. A
 *   read that is not lean answers documents, not plain rows.
 * - `failWith` makes every read fail with that value when it runs.
 */
type Row = Record<string, unknown>;

export type FakeMergeReadCall = {
  model: string;
  method: 'find' | 'findOne' | 'findById' | 'countDocuments';
  /** The query method calls after the model call, in order. */
  chain: string[];
  filter: Row;
  select?: unknown;
  limit?: number;
  maxTimeMS?: number;
  lean: boolean;
};

/** What a read that is not lean answers: a document, not a plain row. */
class FakeMergeDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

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

/** An inclusion projection as MongoDB answers it. */
function project(doc: Row, projection: unknown): Row {
  if (
    projection === null ||
    typeof projection !== 'object' ||
    Array.isArray(projection)
  ) {
    throw new Error(`the fake reads no projection like ${String(projection)}`);
  }
  const spec = projection as Row;
  const fields = Object.entries(spec).filter(([key]) => key !== '_id');
  if (!fields.every(([, value]) => value === 1)) {
    throw new Error(
      `the fake reads only { field: 1 } projections, not ${JSON.stringify(spec)}`,
    );
  }
  if (spec._id !== undefined && spec._id !== 0 && spec._id !== 1) {
    throw new Error(`the fake reads _id: 0 or 1, not ${String(spec._id)}`);
  }
  const out: Row = {};
  if (spec._id !== 0 && doc._id !== undefined) out._id = doc._id;
  for (const [field] of fields) {
    if (field.includes('.')) throw new Error(`the fake reads no path ${field}`);
    if (doc[field] !== undefined) out[field] = doc[field];
  }
  return out;
}

export class FakeMergeReadModel {
  docs: Row[] = [];
  /** When set, every read fails with it when it runs. */
  failWith: unknown = undefined;
  /** The real schema on a Mongoose that never connects: it only casts. */
  private readonly caster: mongoose.Model<Row>;

  constructor(
    readonly name: string,
    schema: Schema,
    readonly calls: FakeMergeReadCall[],
  ) {
    this.caster = new mongoose.Mongoose().model<Row>(name, schema);
  }

  /** The filter Mongoose sends for this call, or Mongoose's CastError. */
  private cast(call: FakeMergeReadCall): Row {
    const query =
      call.method === 'findById'
        ? this.caster.findById(call.filter._id)
        : this.caster.find(call.filter);
    return query.cast(this.caster) as Row;
  }

  private rows(call: FakeMergeReadCall): Row[] {
    if (this.failWith !== undefined) throw this.failWith;
    const filter = this.cast(call);
    const matched = this.docs.filter((doc) => mongoFilterMatches(doc, filter));
    return matched.slice(0, call.limit ?? undefined).map((doc) => {
      const row = copy(
        call.select === undefined ? doc : project(doc, call.select),
      );
      return call.lean ? row : (new FakeMergeDocument(row) as unknown as Row);
    });
  }

  private query<T>(call: FakeMergeReadCall, answer: () => T) {
    this.calls.push(call);
    const step =
      (name: string, apply: (value: never) => void) => (value: never) => {
        call.chain.push(name);
        apply(value);
        return chain;
      };
    const chain: Record<string, unknown> = {
      maxTimeMS: step('maxTimeMS', (ms: number) => (call.maxTimeMS = ms)),
      exec: async (): Promise<T> => {
        call.chain.push('exec');
        return answer();
      },
    };
    if (call.method !== 'countDocuments') {
      chain.select = step('select', (projection) => (call.select = projection));
      chain.lean = step('lean', () => (call.lean = true));
    }
    if (call.method === 'find') {
      chain.limit = step('limit', (limit: number) => (call.limit = limit));
    }
    return chain;
  }

  find(filter: Row) {
    const call = this.newCall('find', filter);
    return this.query(call, () => this.rows(call));
  }

  findOne(filter: Row) {
    const call = this.newCall('findOne', filter);
    return this.query(call, () => this.rows({ ...call, limit: 1 })[0] ?? null);
  }

  findById(id: unknown) {
    const call = this.newCall('findById', { _id: id });
    return this.query(call, () => this.rows({ ...call, limit: 1 })[0] ?? null);
  }

  countDocuments(filter: Row) {
    const call = this.newCall('countDocuments', filter);
    return this.query(call, () => this.rows({ ...call, lean: true }).length);
  }

  private newCall(
    method: FakeMergeReadCall['method'],
    filter: Row,
  ): FakeMergeReadCall {
    return { model: this.name, method, chain: [], filter, lean: false };
  }
}

export type FakeMemberMergeReadModels = Record<
  MemberMergeStoreKind,
  FakeMergeReadModel
> & {
  /** Every read of every model, in the order it was built. */
  calls: FakeMergeReadCall[];
};

/** Eight empty models on the real schemas, sharing one call log. */
export function fakeMemberMergeReadModels(): FakeMemberMergeReadModels {
  const calls: FakeMergeReadCall[] = [];
  const model = (name: string, schema: Schema) =>
    new FakeMergeReadModel(name, schema, calls);
  return {
    users: model(User.name, UserSchema),
    withdraws: model(Withdraw.name, WithdrawSchema),
    withdrawMethods: model(WithdrawMethod.name, WithdrawMethodSchema),
    conversions: model(Conversion.name, ConversionSchema),
    points: model(Point.name, PointSchema),
    memberships: model(Membership.name, MembershipSchema),
    tiers: model(MembershipTier.name, MembershipTierSchema),
    admins: model(UserAdmin.name, UserAdminSchema),
    calls,
  };
}
