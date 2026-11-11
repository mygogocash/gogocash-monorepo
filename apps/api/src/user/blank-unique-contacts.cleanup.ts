import mongoose from 'mongoose';
/**
 * Audit and clean up blank values held in `users` fields that production guards
 * with UNIQUE sparse indexes (#2812).
 *
 * A sparse index skips only documents where the field is MISSING. `''`, a
 * whitespace-only string and an explicit `null` are all real, indexed keys, so
 * one account holding any of them blocks every other account from being written
 * with the same blank (E11000). Registration wrote `mobile: ''` until #1668,
 * account erasure blanked `email` / `mobile` until #2799, and the admin contact
 * editor blanked them until #2812; none of those fixes removed rows already
 * written.
 *
 * The fix is `$unset`: a missing field is what every reader already treats as
 * "no contact" (the schema gives `email` / `mobile` no default), and it leaves
 * the sparse index entirely.
 *
 * An array-valued field is never treated as blank: it is reported as
 * `arrayValued` and left untouched.
 *
 * `phone` and `wallet_address` are not schema paths but carry the same
 * production-only unique sparse index (docs/mongo-index-baseline.md), so they
 * are audited and cleaned through the raw driver, where Mongoose strict mode
 * cannot drop the `$unset`.
 */
export const BLANK_UNIQUE_CONTACT_FIELDS = [
  'email',
  'mobile',
  'verified_phone_e164',
  'phone',
  'wallet_address',
] as const;

export type BlankUniqueContactField =
  (typeof BLANK_UNIQUE_CONTACT_FIELDS)[number];

const USERS_COLLECTION = 'users';
const SAMPLE_ID_LIMIT = 10;

/** Explicit null. `$type` never matches a missing field, unlike `{ f: null }`. */
export function nullValueFilter(field: BlankUniqueContactField) {
  return { [field]: mongoose.trusted({ $type: 'null' }) };
}

/** Empty or whitespace-only string. */
function blankStringFilter(field: BlankUniqueContactField) {
  return { [field]: mongoose.trusted({ $type: 'string', $regex: '^\\s*$' }) };
}

/**
 * Array-valued fields are excluded. MongoDB matches an array element by
 * element, so `['', 'a@b.co']` would look blank and `$unset` would drop the
 * real value as well. Such rows are reported as `arrayValued` and never written.
 */
function notArrayFilter(field: BlankUniqueContactField) {
  return { [field]: mongoose.trusted({ $not: { $type: 'array' } }) };
}

/** Every document holding a blank the sparse index still indexes. */
export function blankValueFilter(field: BlankUniqueContactField) {
  return {
    $and: [
      { $or: [blankStringFilter(field), nullValueFilter(field)] },
      notArrayFilter(field),
    ],
  };
}

export function buildUnsetUpdate(field: BlankUniqueContactField) {
  return mongoose.trusted({ $unset: { [field]: '' } });
}

type IndexRow = {
  name?: string;
  key?: Record<string, unknown>;
  unique?: boolean;
  sparse?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

type BlankContactCollection = {
  indexes(): Promise<IndexRow[]>;
  countDocuments(filter: Record<string, unknown>): Promise<number>;
  find(
    filter: Record<string, unknown>,
    options: { projection: { _id: 1 }; limit: number },
  ): { toArray(): Promise<Array<{ _id: unknown }>> };
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ matchedCount: number; modifiedCount: number }>;
};

export type BlankContactDatabase = {
  collection(name: string): BlankContactCollection;
};

export type BlankContactFieldReport = {
  field: BlankUniqueContactField;
  /**
   * The live single-field index on this field, or null when none exists. Lets
   * the operator confirm the premise (unique + sparse, not partial) against
   * the target instead of trusting the baseline document.
   */
  index: {
    name: string | null;
    unique: boolean;
    sparse: boolean;
    partialFilterExpression: Record<string, unknown> | null;
  } | null;
  blankString: number;
  explicitNull: number;
  /** Array-valued rows: reported so the operator sees them, never written. */
  arrayValued: number;
  sampleIds: string[];
  /** Present only in apply mode. */
  unset?: { matched: number; modified: number; remaining: number };
};

export type BlankContactReport = {
  mode: 'dry-run' | 'apply';
  fields: BlankContactFieldReport[];
  totalBlank: number;
};

export type BlankContactOptions = { apply: boolean };

/**
 * `--dry-run` beats `--apply`: an operator passing both is contradicting
 * themselves, and ambiguity must never resolve to the writing reading. Dry run
 * is the default.
 */
export function parseBlankContactOptions(
  argv: readonly string[],
): BlankContactOptions {
  return { apply: argv.includes('--apply') && !argv.includes('--dry-run') };
}

function describeIndex(
  rows: IndexRow[],
  field: BlankUniqueContactField,
): BlankContactFieldReport['index'] {
  const row = rows.find((candidate) => {
    const keys = Object.keys(candidate.key ?? {});
    return keys.length === 1 && keys[0] === field;
  });
  if (!row) return null;
  return {
    name: row.name ?? null,
    unique: row.unique === true,
    sparse: row.sparse === true,
    partialFilterExpression: row.partialFilterExpression ?? null,
  };
}

export async function runBlankUniqueContactCleanup(
  database: BlankContactDatabase,
  options: BlankContactOptions,
): Promise<BlankContactReport> {
  const users = database.collection(USERS_COLLECTION);
  let indexRows: IndexRow[] = [];
  try {
    indexRows = await users.indexes();
  } catch {
    // A missing collection has no index catalog; the counts below are 0.
    indexRows = [];
  }

  const fields: BlankContactFieldReport[] = [];
  for (const field of BLANK_UNIQUE_CONTACT_FIELDS) {
    const blankString = await users.countDocuments({
      $and: [blankStringFilter(field), notArrayFilter(field)],
    });
    const explicitNull = await users.countDocuments({
      $and: [nullValueFilter(field), notArrayFilter(field)],
    });
    const arrayValued = await users.countDocuments({
      [field]: mongoose.trusted({ $type: 'array' }),
    });
    const sample =
      blankString + explicitNull > 0
        ? await users
            .find(blankValueFilter(field), {
              projection: { _id: 1 },
              limit: SAMPLE_ID_LIMIT,
            })
            .toArray()
        : [];

    const report: BlankContactFieldReport = {
      field,
      index: describeIndex(indexRows, field),
      blankString,
      explicitNull,
      arrayValued,
      sampleIds: sample.map((row) => String(row._id)),
    };

    if (options.apply) {
      if (blankString + explicitNull > 0) {
        const result = await users.updateMany(
          blankValueFilter(field),
          buildUnsetUpdate(field),
        );
        const remaining = await users.countDocuments(blankValueFilter(field));
        report.unset = {
          matched: result.matchedCount,
          modified: result.modifiedCount,
          remaining,
        };
      } else {
        report.unset = { matched: 0, modified: 0, remaining: 0 };
      }
    }
    fields.push(report);
  }

  return {
    mode: options.apply ? 'apply' : 'dry-run',
    fields,
    totalBlank: fields.reduce(
      (sum, row) => sum + row.blankString + row.explicitNull,
      0,
    ),
  };
}
