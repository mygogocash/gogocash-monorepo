import { Types } from 'mongoose';

import { MongoProgrammeRulesAdapter } from './programme-rules.mongo.adapter';
import { describeProgrammeRulesPortContract } from './programme-rules.port.contract';

/**
 * The programme-rules port's shared contract, run in CI (#6396 Part 3).
 *
 * `programme-rules.port.contract.mongo.spec.ts` runs the same suite on a real
 * MongoDB replica set and stays the authority, but it skips in CI. Here the
 * real adapter runs over an in-memory model. The fake stores each field as
 * given: it does not fill schema defaults or recast values. It does refuse a
 * sequence below 1, and a repeated `(source, programme_id, kind, sequence)`
 * with the same duplicate-key code the MongoDB adapter already understands.
 */

const STORE_ONLY = new Set(['_id', '__v']);

type Row = Record<string, unknown>;

/** A copy a caller can mutate without changing the stored row. */
function copyRow(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) out[key] = new Date(value.getTime());
    else if (Array.isArray(value)) out[key] = [...value];
    else out[key] = value;
  }
  return out;
}

/** Comparable form of one sort key. Dates compare by instant, not by object. */
function sortValue(value: unknown): number | string {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value;
  if (
    value !== null &&
    typeof value === 'object' &&
    'toHexString' in value &&
    typeof value.toHexString === 'function'
  ) {
    return value.toHexString();
  }
  if (value == null) return '';
  return String(value);
}

/** Sort by the spec's key order. Direction is `1` or `-1`. `<`, not locale. */
function compareRows(
  left: Row,
  right: Row,
  spec: Record<string, number>,
): number {
  for (const [key, direction] of Object.entries(spec)) {
    const a = sortValue(left[key]);
    const b = sortValue(right[key]);
    if (a < b) return -direction;
    if (a > b) return direction;
  }
  return 0;
}

const FILTER_OPERATORS = ['$ne', '$nin', '$in', '$exists', '$eq'] as const;

function isOperator(expected: unknown): expected is Record<string, unknown> {
  if (
    expected === null ||
    typeof expected !== 'object' ||
    Array.isArray(expected) ||
    expected instanceof Date
  ) {
    return false;
  }
  return FILTER_OPERATORS.some((operator) => operator in expected);
}

function missingField(row: Row, key: string): boolean {
  return !Object.prototype.hasOwnProperty.call(row, key);
}

/** Equality for stored values after any query input casting. */
function sameValue(stored: unknown, expected: unknown): boolean {
  if (stored instanceof Date && expected instanceof Date) {
    return stored.getTime() === expected.getTime();
  }
  if (stored instanceof Types.ObjectId) {
    return expected instanceof Types.ObjectId && stored.equals(expected);
  }
  return stored === expected;
}

/** An array field matches when any element does, as MongoDB does. */
function valueMatches(stored: unknown, expected: unknown): boolean {
  if (Array.isArray(stored)) {
    return stored.some((item) => sameValue(item, expected));
  }
  return sameValue(stored, expected);
}

/**
 * One field predicate, the way MongoDB matches it. Operators on the same
 * field are all required. A missing field matches `null` (equality, `$in`,
 * `$ne` of anything but `null`) and does not match a list that lacks `null`.
 * `$exists: true` then excludes that missing field.
 */
function matchesValue(row: Row, key: string, expected: unknown): boolean {
  const missing = missingField(row, key);
  const stored = row[key];
  if (!isOperator(expected)) {
    if (expected === null) return missing || stored === null;
    if (missing) return false;
    return valueMatches(stored, expected);
  }
  if ('$exists' in expected) {
    const present = expected.$exists ? !missing : missing;
    if (!present) return false;
  }
  if ('$eq' in expected && !matchesValue(row, key, expected.$eq)) return false;
  if ('$ne' in expected) {
    const unequal =
      missing || stored === null
        ? expected.$ne !== null
        : !valueMatches(stored, expected.$ne);
    if (!unequal) return false;
  }
  if ('$in' in expected) {
    const list = expected.$in as readonly unknown[];
    const listed =
      list.length > 0 &&
      (missing || stored === null
        ? list.some((item) => item === null)
        : list.some((item) => valueMatches(stored, item)));
    if (!listed) return false;
  }
  if ('$nin' in expected) {
    const list = expected.$nin as readonly unknown[];
    const outside =
      missing || stored === null
        ? !list.some((item) => item === null)
        : !list.some((item) => valueMatches(stored, item));
    if (!outside) return false;
  }
  return true;
}

function matches(row: Row, filter: Row): boolean {
  const branches = filter.$or;
  const rest: Row = {};
  for (const [key, expected] of Object.entries(filter)) {
    if (key === '$or') continue;
    rest[key] = expected;
  }
  for (const [key, expected] of Object.entries(rest)) {
    if (!matchesValue(row, key, expected)) return false;
  }
  if (!Array.isArray(branches)) return true;
  return branches.some(
    (branch) =>
      branch !== null &&
      typeof branch === 'object' &&
      matches(row, branch as Row),
  );
}

/** `find` / `findOne` chain: `sort`, `limit`, `lean`, `exec`. */
class FindQuery {
  private spec: Record<string, number> | null = null;
  private max: number | null = null;
  private projection: string[] | null = null;

  constructor(
    private readonly rows: Row[],
    private readonly one: boolean,
  ) {}

  sort(spec: Record<string, number>): this {
    this.spec = spec;
    return this;
  }

  limit(count: number): this {
    this.max = count;
    return this;
  }

  select(fields: string): this {
    this.projection = fields.split(/\s+/).filter((field) => field.length > 0);
    return this;
  }

  lean(): this {
    return this;
  }

  exec(): Promise<Row | Row[] | null> {
    let rows = this.rows.map(copyRow);
    if (this.spec) {
      const spec = this.spec;
      rows = [...rows].sort((left, right) => compareRows(left, right, spec));
    }
    if (this.max !== null) rows = rows.slice(0, this.max);
    if (this.projection) {
      const fields = this.projection;
      rows = rows.map((row) => {
        const picked: Row = {};
        for (const key of fields) {
          if (Object.prototype.hasOwnProperty.call(row, key)) {
            picked[key] = row[key];
          }
        }
        return picked;
      });
    }
    if (this.one) return Promise.resolve(rows[0] ?? null);
    return Promise.resolve(rows);
  }
}

/**
 * The model the adapter calls. `create` rejects sequence `< 1` with an
 * ordinary error, and a duplicate sequence with `{ code: 11000 }`.
 */
class FakeProgrammeModel {
  readonly rows: Row[] = [];
  private nextId = 1;

  find(filter: Row = {}): FindQuery {
    return new FindQuery(
      this.rows.filter((row) => matches(row, filter)),
      false,
    );
  }

  findOne(filter: Row = {}): FindQuery {
    return new FindQuery(
      this.rows.filter((row) => matches(row, filter)),
      true,
    );
  }

  findById(id: string): FindQuery {
    const objectId = new Types.ObjectId(id);
    return new FindQuery(
      this.rows.filter(
        ({ _id }) => _id instanceof Types.ObjectId && _id.equals(objectId),
      ),
      true,
    );
  }

  /** A driver insert: the document as given, with no schema defaults. */
  insertRaw(row: Row): void {
    const stored = copyRow(row);
    if (stored._id === undefined) {
      stored._id = this.nextId;
      this.nextId += 1;
    }
    this.rows.push(stored);
  }

  async create(doc: Row): Promise<Row> {
    const sequence = doc.sequence;
    if (typeof sequence !== 'number' || !(sequence >= 1)) {
      throw new Error('sequence must be at least 1');
    }
    const clash = this.rows.some(
      (row) =>
        row.source === doc.source &&
        row.programme_id === doc.programme_id &&
        row.kind === doc.kind &&
        row.sequence === doc.sequence,
    );
    if (clash) {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    }
    const stored = copyRow(doc);
    stored._id = this.nextId;
    this.nextId += 1;
    this.rows.push(stored);
    return stored;
  }
}

/** A model whose every call fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query: Record<string, unknown> = {
    sort: () => query,
    limit: () => query,
    select: () => query,
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy({}, { get: () => () => query });
}

describe('MongoProgrammeRulesAdapter on the fake store (CI)', () => {
  let model: FakeProgrammeModel;
  let offers: FakeProgrammeModel;

  it('matches ObjectIds by value without matching their hex strings', async () => {
    const id = new Types.ObjectId('a00000000000000000000021');
    const text = id.toHexString();
    const offerModel = new FakeProgrammeModel();
    const objectIdOffer = { _id: id, offer_name: 'ObjectId offer' };
    const textIdOffer = { _id: text, offer_name: 'String offer' };
    offerModel.insertRaw(objectIdOffer);
    offerModel.insertRaw(textIdOffer);

    await expect(
      offerModel.find({ _id: new Types.ObjectId(text) }).exec(),
    ).resolves.toStrictEqual([objectIdOffer]);
    await expect(offerModel.find({ _id: text }).exec()).resolves.toStrictEqual([
      textIdOffer,
    ]);
  });

  it('matches the ObjectId offer over a string with the same hex value', async () => {
    const id = new Types.ObjectId('a00000000000000000000021');
    const offerModel = new FakeProgrammeModel();
    offerModel.insertRaw({ _id: id.toHexString(), offer_name: 'String decoy' });
    offerModel.insertRaw({ _id: id, offer_name: 'ObjectId target' });
    const port = new MongoProgrammeRulesAdapter(
      new FakeProgrammeModel() as never,
      offerModel as never,
    );
    await expect(port.findOfferById(id.toHexString())).resolves.toMatchObject({
      offer_name: 'ObjectId target',
    });
  });

  describeProgrammeRulesPortContract('fake store', () => ({
    port: () => new MongoProgrammeRulesAdapter(model as never, offers as never),
    reset: async () => {
      model = new FakeProgrammeModel();
      offers = new FakeProgrammeModel();
    },
    stored: async () =>
      model.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !STORE_ONLY.has(key)),
        ),
      ),
    storeRaw: async (row) => {
      model.insertRaw(row);
    },
    storeOffer: async (row) => {
      offers.insertRaw(row);
    },
    brokenPort: () =>
      new MongoProgrammeRulesAdapter(
        brokenModel() as never,
        brokenModel() as never,
      ),
    prepareInsertionOrder: async () => {},
    restoreStoreOrder: async () => {},
  }));
});
