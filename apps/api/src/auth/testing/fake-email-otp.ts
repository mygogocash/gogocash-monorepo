import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

type Row = Record<string, unknown> & { _id: Types.ObjectId };
type Filter = Record<string, unknown>;
type Update = {
  $set?: Filter;
  $setOnInsert?: Filter;
  $inc?: Record<string, number>;
} & Filter;
type Options = {
  upsert?: boolean;
  returnDocument?: 'before' | 'after';
  setDefaultsOnInsert?: boolean;
};

/** The schema's defaults: what a hydrated read fills in for an absent field. */
const DEFAULTS = {
  attempts: 0,
  failedTotal: 0,
  lockedUntil: null,
  verified: false,
};

/**
 * #6399 Part 5 (fix round 1): an in-memory stand-in for the
 * `EmailOtpVerification` model, so the shipped `MongoEmailOtpAdapter` runs the
 * shared contract in CI. It answers only the calls the adapter sends, each
 * through `.exec()`, and reads every filter with `mongoFilterMatches`, so a
 * dropped or widened predicate changes what the adapter finds, as on MongoDB
 * (it never casts: an address matches only an equal string, a bound only a
 * stored `Date`, `attempts` only a stored number).
 *
 * It follows MongoDB where the adapter depends on it:
 * - a read answers a document whose `toObject()` fills the schema defaults for
 *   an absent field, and `.lean()` answers the row as stored;
 * - `returnDocument` picks the row after or before the write, and an upsert
 *   that inserts answers null before;
 * - an upsert starts the row from the filter's fields, `$setOnInsert`, and
 *   (with `setDefaultsOnInsert`) the defaults;
 * - `$inc` adds to a number, starts a missing field, and refuses any other
 *   value;
 * - each call finishes its write before it yields, as one MongoDB write is
 *   atomic for its row.
 */
export class FakeEmailOtpModel {
  /** Set to make every call fail, as a store that refuses it. */
  fail: Error | null = null;

  constructor(readonly rows: Row[] = []) {}

  findOne(filter: Filter) {
    return this.query((lean) => this.answer(this.find(filter), lean));
  }

  findOneAndUpdate(filter: Filter, update: Update, options: Options = {}) {
    return this.query((lean) => {
      let row = this.find(filter);
      const before = row ? { ...row } : null;
      if (!row && options.upsert) {
        row = { ...equalityFields(filter), _id: new Types.ObjectId() };
        Object.assign(
          row,
          update.$setOnInsert,
          options.setDefaultsOnInsert ? DEFAULTS : {},
        );
        this.rows.push(row);
      } else if (!row) {
        return null;
      }
      applyUpdate(row, update);
      return this.answer(
        options.returnDocument === 'after' ? row : before,
        lean,
      );
    });
  }

  /** The id is the row's hex id, as Mongoose casts it; the adapter ignores the answer. */
  findByIdAndUpdate(id: string, update: Update) {
    return this.query(() => {
      const row = this.rows.find((stored) => stored._id.toHexString() === id);
      if (row) applyUpdate(row, update);
      return null;
    });
  }

  private query(run: (lean: boolean) => unknown) {
    let lean = false;
    const query = {
      lean: () => {
        lean = true;
        return query;
      },
      exec: async () => {
        if (this.fail) throw this.fail;
        return run(lean);
      },
    };
    return query;
  }

  private find(filter: Filter) {
    return this.rows.find((row) => mongoFilterMatches(row, filter));
  }

  private answer(row: Row | null | undefined, lean: boolean) {
    if (!row) return null;
    const stored = { ...row };
    return lean ? stored : { toObject: () => ({ ...DEFAULTS, ...stored }) };
  }
}

/** The fields of a filter an upsert starts its row from (equality filters only). */
function equalityFields(filter: Filter): Filter {
  return Object.fromEntries(
    Object.entries(filter).filter(([key]) => !key.startsWith('$')),
  );
}

/** `$set`, `$inc`, or a bare field update (which Mongoose sends as `$set`). */
function applyUpdate(row: Row, update: Update): void {
  const bare = Object.fromEntries(
    Object.entries(update).filter(([key]) => !key.startsWith('$')),
  );
  Object.assign(row, bare, update.$set);
  for (const [field, amount] of Object.entries(update.$inc ?? {})) {
    const current = row[field];
    if (current !== undefined && typeof current !== 'number') {
      throw Object.assign(
        new Error(`Cannot apply $inc to a value of non-numeric type: ${field}`),
        { name: 'MongoServerError', code: 14 },
      );
    }
    row[field] = ((current as number | undefined) ?? 0) + amount;
  }
}
