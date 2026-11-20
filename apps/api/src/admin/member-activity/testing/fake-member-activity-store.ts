import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { evaluate } from 'src/test-support/payout-new-evaluator';

/**
 * In-memory collections for the two member page ports (#6402 Part 7): the
 * REAL MongoDB adapters run over them in CI, where the real-MongoDB specs
 * skip. Each model answers the reads the adapters build and nothing else:
 *
 * - filters are read by `mongoFilterMatches`, which compares values as
 *   MongoDB does (an ObjectId matches only an equal ObjectId, a string only an
 *   equal string, a date only a date) and throws on an operator it does not
 *   know;
 * - sorts follow MongoDB's order across types (missing and null first, then
 *   numbers, strings, documents, ObjectIds, booleans and dates);
 * - an inclusion projection keeps `_id` and the named fields, a dotted name
 *   only inside an embedded document (whose parent stays, empty, when it
 *   holds neither field);
 * - a pipeline runs `$match`, `$sort`, `$limit`, the offers `$lookup` (its
 *   `let` and `$expr` evaluated per row), `$unwind`, `$addFields` and
 *   `$project`; any other stage throws.
 *
 * Every call is logged with the query methods chained on it, so a spec can
 * pin the exact call shape. `failWith` makes every read of a model reject
 * when it runs (a store that is down); `throwAtBuild` makes one method throw
 * at once, before any query exists.
 */
type Row = Record<string, unknown>;

/** One call a model received, and the query methods chained on it. */
export type FakeModelCall = {
  method: string;
  args: unknown[];
  chain: Array<[string, unknown]>;
};

function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  if (typeof value === 'object' && !Array.isArray(value)) return 4;
  throw new Error(`the fake store does not sort ${String(value)}`);
}

function compare(left: unknown, right: unknown): number {
  const rank = typeRank(left) - typeRank(right);
  if (rank !== 0) return rank;
  const [a, b] =
    left instanceof Types.ObjectId
      ? [left.toHexString(), (right as Types.ObjectId).toHexString()]
      : left instanceof Date
        ? [left.getTime(), (right as Date).getTime()]
        : [left, right];
  if (typeof a === 'object' || typeof b === 'object') {
    if (a === null || a === undefined) return 0;
    throw new Error('the fake store does not sort two documents');
  }
  return a === b ? 0 : (a as number | string) < (b as number | string) ? -1 : 1;
}

function sortRows(rows: Row[], sort: Record<string, unknown>): Row[] {
  return [...rows].sort((x, y) => {
    for (const [field, direction] of Object.entries(sort)) {
      if (direction !== 1 && direction !== -1) {
        throw new Error(
          `the fake store sorts by 1 or -1, not ${String(direction)}`,
        );
      }
      const order = compare(x[field], y[field]);
      if (order !== 0) return order * direction;
    }
    return 0;
  });
}

/** A copy that keeps ObjectIds and dates as they are. */
function clone<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clone(inner)]),
    ) as T;
  }
  return value;
}

/** An inclusion projection, in the stored document's key order. */
function project(doc: Row, fields: readonly string[]): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key === '_id' || fields.includes(key)) {
      out[key] = clone(value);
      continue;
    }
    const inner = fields
      .filter((field) => field.startsWith(`${key}.`))
      .map((field) => field.slice(key.length + 1));
    if (inner.length === 0) continue;
    if (
      value === null ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      value instanceof Date ||
      value instanceof Types.ObjectId
    ) {
      throw new Error(`the fake store projects ${key}.* only in a document`);
    }
    out[key] = project(
      Object.fromEntries(
        Object.entries(value as Row).filter(([sub]) => sub !== '_id'),
      ),
      inner,
    );
  }
  return out;
}

const truthy = (value: unknown) =>
  value !== false && value !== null && value !== undefined && value !== 0;

export class FakeMemberActivityModel {
  readonly docs: Row[] = [];
  readonly calls: FakeModelCall[] = [];
  failWith: Error | null = null;
  throwAtBuild: string | null = null;

  constructor(
    readonly name: string,
    private readonly foreign: (collection: string) => Row[] = () => {
      throw new Error('this fake model joins no collection');
    },
  ) {}

  find(filter: Row) {
    return this.query('find', [filter], (options) =>
      this.read(this.matching(filter), options),
    );
  }

  findOne(...args: Row[]) {
    return this.query('findOne', args, (options) => {
      const rows = this.read(this.matching(args[0] ?? {}), options);
      return rows[0] ?? null;
    });
  }

  findById(id: unknown) {
    return this.query('findById', [id], (options) => {
      const rows = this.read(this.matching({ _id: id }), options);
      return rows[0] ?? null;
    });
  }

  countDocuments(filter: Row) {
    return this.query(
      'countDocuments',
      [filter],
      () => this.matching(filter).length,
    );
  }

  aggregate(pipeline: Row[]) {
    return this.query('aggregate', [pipeline], () => this.run(pipeline));
  }

  private matching(filter: Row): Row[] {
    return this.docs.filter((doc) => mongoFilterMatches(doc, filter));
  }

  private read(rows: Row[], options: Map<string, unknown>): Row[] {
    let out = rows;
    if (options.has('sort')) {
      out = sortRows(out, options.get('sort') as Row);
    }
    const skip = Number(options.get('skip') ?? 0);
    const limit = options.get('limit') as number | undefined;
    out = out.slice(skip, limit === undefined ? undefined : skip + limit);
    const fields = options.get('select') as string | undefined;
    return out.map((doc) =>
      fields === undefined
        ? clone(doc)
        : project(doc, fields.split(' ').filter(Boolean)),
    );
  }

  private run(pipeline: Row[]): Row[] {
    let rows = this.docs.map(clone);
    for (const stage of pipeline) {
      const entries = Object.entries(stage);
      if (entries.length !== 1) throw new Error('one key per stage');
      const [name, spec] = entries[0] as [string, any];
      switch (name) {
        case '$match':
          rows = rows.filter((row) => mongoFilterMatches(row, spec));
          break;
        case '$sort':
          rows = sortRows(rows, spec);
          break;
        case '$limit':
          rows = rows.slice(0, spec);
          break;
        case '$lookup':
          rows = rows.map((row) => ({
            ...row,
            [spec.as]: this.lookup(row, spec),
          }));
          break;
        case '$unwind':
          rows = rows.flatMap((row) => unwind(row, spec));
          break;
        case '$addFields':
          rows = rows.map((row) => {
            const next = { ...row };
            for (const [field, expr] of Object.entries(spec as Row)) {
              refuseLiteralTextArithmetic(expr);
              next[field] = evaluate(expr, row, { NOW: new Date() });
            }
            return next;
          });
          break;
        case '$project': {
          const fields = Object.entries(spec as Row).map(([field, keep]) => {
            if (keep !== 1) throw new Error('inclusion projections only');
            return field;
          });
          rows = rows.map((row) => project(row, fields));
          break;
        }
        default:
          throw new Error(`the fake store does not run ${name}`);
      }
    }
    return rows;
  }

  private lookup(row: Row, spec: Row): Row[] {
    const vars = Object.fromEntries(
      Object.entries(spec.let as Row).map(([name, expr]) => [
        name,
        evaluate(expr, row, {}),
      ]),
    );
    let joined = this.foreign(String(spec.from)).map(clone);
    for (const stage of spec.pipeline as Row[]) {
      const [[name, inner]] = Object.entries(stage) as [[string, any]];
      if (name === '$match') {
        if (Object.keys(inner).join() !== '$expr') {
          throw new Error('the fake store joins with $expr only');
        }
        joined = joined.filter((doc) =>
          truthy(evaluate(inner.$expr, doc, vars)),
        );
      } else if (name === '$limit') {
        joined = joined.slice(0, inner);
      } else {
        throw new Error(`the fake store does not join with ${name}`);
      }
    }
    return joined;
  }

  private query(
    method: string,
    args: unknown[],
    answer: (options: Map<string, unknown>) => unknown,
  ) {
    if (this.throwAtBuild === method) {
      throw new Error(`${this.name}.${method} could not be built`);
    }
    const call: FakeModelCall = { method, args, chain: [] };
    this.calls.push(call);
    const options = new Map<string, unknown>();
    const query = {
      select: (value: string) => step('select', value),
      sort: (value: Row) => step('sort', value),
      skip: (value: number) => step('skip', value),
      limit: (value: number) => step('limit', value),
      maxTimeMS: (value: number) => step('maxTimeMS', value),
      lean: () => step('lean', true),
      exec: () => {
        call.chain.push(['exec', true]);
        if (this.failWith) return Promise.reject(this.failWith);
        try {
          return Promise.resolve(answer(options));
        } catch (error) {
          return Promise.reject(error);
        }
      },
    };
    function step(name: string, value: unknown) {
      call.chain.push([name, value]);
      options.set(name, value);
      return query;
    }
    return query;
  }
}

const ARITHMETIC = new Set(['$add', '$subtract', '$multiply', '$divide']);

/**
 * MongoDB refuses a literal that is not a number in arithmetic ("$multiply
 * only supports numeric types"), where JavaScript would turn `'10'` into 10.
 * A string that starts with `$` names a field or a variable, not a literal.
 */
function refuseLiteralTextArithmetic(expr: unknown): void {
  if (Array.isArray(expr)) {
    expr.forEach(refuseLiteralTextArithmetic);
    return;
  }
  if (expr === null || typeof expr !== 'object' || expr instanceof Date) return;
  for (const [key, inner] of Object.entries(expr as Row)) {
    if (ARITHMETIC.has(key) && Array.isArray(inner)) {
      for (const operand of inner) {
        if (typeof operand === 'string' && !operand.startsWith('$')) {
          throw new Error(`${key} only supports numeric types, not string`);
        }
      }
    }
    refuseLiteralTextArithmetic(inner);
  }
}

function unwind(row: Row, spec: Row): Row[] {
  const field = String(spec.path).replace(/^\$/, '');
  const value = row[field];
  if (Array.isArray(value) && value.length > 0) {
    return value.map((item) => ({ ...row, [field]: item }));
  }
  if (Array.isArray(value) || value === null || value === undefined) {
    if (spec.preserveNullAndEmptyArrays !== true) return [];
    if (!Array.isArray(value)) return [row];
    const { [field]: _empty, ...rest } = row;
    return [rest];
  }
  return [row];
}

/** The nine collections the two adapters read. */
export type FakeMemberActivityStore = {
  users: FakeMemberActivityModel;
  myCashback: FakeMemberActivityModel;
  withdraws: FakeMemberActivityModel;
  conversions: FakeMemberActivityModel;
  adjustments: FakeMemberActivityModel;
  points: FakeMemberActivityModel;
  feeRates: FakeMemberActivityModel;
  offers: FakeMemberActivityModel;
  deliveries: FakeMemberActivityModel;
};

export function fakeMemberActivityStore(): FakeMemberActivityStore {
  const offers = new FakeMemberActivityModel('Offer');
  const joins = (collection: string) => {
    if (collection !== 'offers') {
      throw new Error(`the fake store does not join ${collection}`);
    }
    return offers.docs;
  };
  return {
    users: new FakeMemberActivityModel('User'),
    myCashback: new FakeMemberActivityModel('UserMyCashback'),
    withdraws: new FakeMemberActivityModel('Withdraw'),
    conversions: new FakeMemberActivityModel('Conversion', joins),
    adjustments: new FakeMemberActivityModel('WalletAdjustment'),
    points: new FakeMemberActivityModel('Point'),
    feeRates: new FakeMemberActivityModel('FeeRate'),
    offers,
    deliveries: new FakeMemberActivityModel('NotificationDelivery'),
  };
}
