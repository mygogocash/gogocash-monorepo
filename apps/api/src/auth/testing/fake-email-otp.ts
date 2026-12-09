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

const OPTIONS = ['upsert', 'returnDocument', 'setDefaultsOnInsert'];
const OPERATORS = ['$set', '$setOnInsert', '$inc'];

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
 * - an upsert starts the row from the filter's fields and `$setOnInsert`, and
 *   (with `setDefaultsOnInsert`) the defaults for only the fields the insert
 *   and the update leave unset, as Mongoose fills them, so an explicit insert
 *   value is never replaced by a default;
 * - an update that names one path twice (`$set` with `$setOnInsert`, or with
 *   `$inc`) is refused with MongoDB's conflict error (code 40);
 * - an update operator or option it does not handle throws, as
 *   `mongoFilterMatches` does for a filter operator, instead of being dropped;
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
      checkOptions(options);
      checkUpdate(update);
      let row = this.find(filter);
      const before = row ? { ...row } : null;
      if (!row && options.upsert) {
        row = {
          ...(options.setDefaultsOnInsert ? untouchedDefaults(update) : {}),
          _id: new Types.ObjectId(),
          ...equalityFields(filter),
          ...update.$setOnInsert,
        };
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
  findByIdAndUpdate(id: string, update: Update, options: Options = {}) {
    return this.findOneAndUpdate(
      { _id: new Types.ObjectId(id) },
      update,
      options,
    );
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

/** The defaults for the fields an update leaves unset (Mongoose skips a touched path). */
function untouchedDefaults(update: Update): Filter {
  const touched = new Set([
    ...Object.keys(update.$setOnInsert ?? {}),
    ...Object.keys(setFields(update)),
    ...Object.keys(update.$inc ?? {}),
  ]);
  return Object.fromEntries(
    Object.entries(DEFAULTS).filter(([field]) => !touched.has(field)),
  );
}

/** A bare field update is what Mongoose sends as `$set`. */
function setFields(update: Update): Filter {
  const bare = Object.fromEntries(
    Object.entries(update).filter(([key]) => !key.startsWith('$')),
  );
  return { ...bare, ...update.$set };
}

function checkOptions(options: Options): void {
  const unknown = Object.keys(options).find((key) => !OPTIONS.includes(key));
  if (unknown) {
    throw new Error(`FakeEmailOtpModel does not handle the option ${unknown}`);
  }
}

/** Refuses an operator the stand-in does not handle, and a path named twice, as MongoDB does. */
function checkUpdate(update: Update): void {
  const unknown = Object.keys(update).find(
    (key) => key.startsWith('$') && !OPERATORS.includes(key),
  );
  if (unknown) {
    throw new Error(
      `FakeEmailOtpModel does not handle the operator ${unknown}`,
    );
  }
  const seen = new Set<string>();
  for (const path of [
    ...Object.keys(setFields(update)),
    ...Object.keys(update.$setOnInsert ?? {}),
    ...Object.keys(update.$inc ?? {}),
  ]) {
    if (seen.has(path)) {
      throw Object.assign(
        new Error(
          `Updating the path '${path}' would create a conflict at '${path}'`,
        ),
        { name: 'MongoServerError', code: 40 },
      );
    }
    seen.add(path);
  }
}

/** `$set`, `$inc`, or a bare field update (which Mongoose sends as `$set`). */
function applyUpdate(row: Row, update: Update): void {
  Object.assign(row, setFields(update));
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
