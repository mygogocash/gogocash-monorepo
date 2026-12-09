import mongoose, { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { User, UserSchema } from 'src/user/schemas/user.schema';

type Row = Record<string, unknown>;

/**
 * #6399 Part 10: an in-memory stand-in for the `User` model behind the member
 * guard's reads (`MongoMemberGuardAccountsAdapter`) and the Telegram login's
 * read (`MongoTelegramMemberAdapter`), so CI runs both shipped adapters on
 * the shared contracts. The real MongoDB legs stay the authority.
 *
 * - It answers only `findOne(filter, projection?)`, then `lean()` and
 *   `exec()`, or an await of the query itself. Any other method is missing
 *   and a third argument throws, so an adapter that adds one fails instead of
 *   being ignored.
 * - The filter is cast by Mongoose itself: the real schema on a Mongoose that
 *   never connects, and `Query.cast`. A text `_id` that is not an id fails
 *   with Mongoose's own CastError, as on MongoDB. The cast filter is then
 *   compared as MongoDB compares it (`mongoFilterMatches`), with no cast of
 *   its own.
 * - A projection is `{ field: 1 }` entries; `_id` comes unless it is 0.
 * - A lean read answers the stored row as stored (projected). A read that is
 *   not lean answers a real document hydrated on the same schema, so its
 *   values are cast and its defaults filled, as on MongoDB.
 * - `failWith` makes every read fail with that value when it runs.
 */
export class FakeUserLoginModel {
  readonly rows: Row[] = [];
  /** When set, every read fails with it when it runs. */
  failWith: unknown = undefined;
  /** The real schema on a Mongoose that never connects: it casts only. */
  private readonly caster = new mongoose.Mongoose().model<Row>(
    User.name,
    UserSchema as never,
  );

  findOne(filter: Row, projection?: unknown, ...rest: unknown[]) {
    if (rest.length > 0) {
      throw new Error('FakeUserLoginModel reads no findOne options');
    }
    const run = (lean: boolean) => async () => {
      if (this.failWith !== undefined) throw this.failWith;
      const cast = this.caster.findOne(filter).cast(this.caster) as Row;
      const stored = this.rows.find((row) => mongoFilterMatches(row, cast));
      if (!stored) return null;
      const row =
        projection === undefined ? copy(stored) : project(stored, projection);
      if (lean) return row;
      return projection === undefined
        ? this.caster.hydrate(row)
        : this.caster.hydrate(row, projection as Record<string, 1>);
    };
    const lean = {
      exec: run(true),
      then: (
        resolve: (v: unknown) => unknown,
        reject: (e: unknown) => unknown,
      ) => run(true)().then(resolve, reject),
    };
    return {
      lean: () => lean,
      exec: run(false),
      then: (
        resolve: (v: unknown) => unknown,
        reject: (e: unknown) => unknown,
      ) => run(false)().then(resolve, reject),
    };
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
  const fields = Object.keys(spec).filter((key) => key !== '_id');
  if (!fields.every((key) => spec[key] === 1)) {
    throw new Error(
      `the fake reads only { field: 1 } projections, not ${JSON.stringify(spec)}`,
    );
  }
  const out: Row = {};
  if (spec._id !== 0 && doc._id !== undefined) out._id = doc._id;
  for (const field of fields) {
    if (field.includes('.')) throw new Error(`the fake reads no path ${field}`);
    if (field in doc) out[field] = copy(doc[field]);
  }
  return out;
}

/** The store's own refusal, as MongoDB raises it for a failed read. */
export function storeRefusal(): Error {
  return Object.assign(new Error('the store refused the read'), {
    name: 'MongoServerError',
    code: 16608,
  });
}
