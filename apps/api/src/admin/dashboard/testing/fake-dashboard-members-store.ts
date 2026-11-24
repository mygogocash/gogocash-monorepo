import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory collections for the dashboard's member port (#6402 Part 10): the
 * REAL MongoDB adapter runs over them in CI, where the real-MongoDB specs
 * skip. Each model answers the reads the adapter builds and nothing else:
 *
 * - filters are read by `mongoFilterMatches` (values compared as MongoDB
 *   compares them), plus the two operators it does not read: `$elemMatch`
 *   over a list of dates, and `$type: 'objectId'`;
 * - `distinct` takes each element of a list as a value, keeps a stored null,
 *   counts equal values once (an id and its hex text are two values), and
 *   refuses a matching row that lacks the field;
 * - a pipeline runs `$match`, an inclusion `$project`, `$facet`, `$group`
 *   (`$sum: 1` only), `$sort` and `$limit`, with the expressions the member
 *   mix groups by (`$dateToString` at a fixed offset, `$toLower`, `$convert`
 *   to text); any other stage, operator or value it cannot model throws.
 *
 * Every call is logged. `failWith` makes every read of a model reject (a
 * store that is down).
 */
type Row = Record<string, unknown>;

export type FakeModelCall = { method: string; args: unknown[] };

function isRecord(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId)
  );
}

/** One field condition with `$elemMatch` or `$type: 'objectId'`, else null. */
function ownOperator(condition: unknown): '$elemMatch' | '$type' | null {
  if (!isRecord(condition)) return null;
  const keys = Object.keys(condition);
  const own = keys.includes('$elemMatch')
    ? '$elemMatch'
    : condition.$type === 'objectId'
      ? '$type'
      : null;
  if (own && keys.length !== 1) {
    throw new Error(`the fake store reads ${own} alone, not with ${keys}`);
  }
  return own;
}

function fakeFilterMatches(doc: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) =>
        fakeFilterMatches(doc, branch),
      );
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) =>
        fakeFilterMatches(doc, branch),
      );
    }
    const own = ownOperator(condition);
    if (own === '$elemMatch') {
      const value = doc[key];
      const query = (condition as Row).$elemMatch;
      return (
        Array.isArray(value) &&
        value.some((element) =>
          mongoFilterMatches({ element }, { element: query }),
        )
      );
    }
    if (own === '$type') return doc[key] instanceof Types.ObjectId;
    return mongoFilterMatches(doc, { [key]: condition });
  });
}

/** Two values as MongoDB's `distinct` tells them apart. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left instanceof Types.ObjectId || right instanceof Types.ObjectId) {
    return (
      left instanceof Types.ObjectId &&
      right instanceof Types.ObjectId &&
      left.equals(right)
    );
  }
  if (left === null || right === null) return left === right;
  if (typeof left === 'string' && typeof right === 'string') {
    return left === right;
  }
  if (typeof left === 'string' || typeof right === 'string') return false;
  throw new Error(
    `the fake store does not compare ${String(left)} and ${String(right)}`,
  );
}

function distinctValues(rows: Row[], field: string): unknown[] {
  const values: unknown[] = [];
  for (const row of rows) {
    if (!(field in row)) {
      throw new Error(`the fake store does not read a missing ${field}`);
    }
    const value = row[field];
    for (const each of Array.isArray(value) ? value : [value]) {
      if (!values.some((seen) => sameValue(seen, each))) values.push(each);
    }
  }
  return values;
}

/** `+HH:MM` or `-HH:MM`, in milliseconds. */
function offsetMs(timezone: unknown): number {
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(String(timezone));
  if (!match) throw new Error(`the fake store reads no timezone ${timezone}`);
  const ms = (Number(match[2]) * 60 + Number(match[3])) * 60_000;
  return match[1] === '-' ? -ms : ms;
}

/**
 * `$convert` to text, as MongoDB answers it for the values modelled here. A
 * document or a list is not modelled: MongoDB 8.3 turns it into text of its
 * own form, where an older server answers `onError`.
 */
function convertToText(value: unknown, onNull: unknown) {
  if (value === undefined || value === null) return onNull;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number' && Number.isInteger(value)) {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Types.ObjectId) return value.toHexString();
  throw new Error(`the fake store does not convert ${String(value)}`);
}

function evaluate(doc: Row, expression: unknown): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return doc[expression.slice(1)];
  }
  if (!isRecord(expression)) return expression;
  const [operator, ...rest] = Object.keys(expression);
  if (rest.length > 0) {
    throw new Error(`the fake store reads one operator, not ${operator}`);
  }
  const args = expression[operator] as Row;
  switch (operator) {
    case '$dateToString': {
      if (args.format !== '%Y-%m-%d') {
        throw new Error(`the fake store formats no ${String(args.format)}`);
      }
      const date = evaluate(doc, args.date);
      if (!(date instanceof Date)) {
        throw new Error('the fake store formats only a date');
      }
      return new Date(date.getTime() + offsetMs(args.timezone))
        .toISOString()
        .slice(0, 10);
    }
    case '$toLower': {
      const value = evaluate(doc, args);
      // MongoDB lowers null or a missing value to the empty text.
      if (value === null || value === undefined) return '';
      if (typeof value !== 'string') {
        throw new Error('the fake store lowers only text');
      }
      return value.toLowerCase();
    }
    case '$convert': {
      if (args.to !== 'string') {
        throw new Error(`the fake store converts to no ${String(args.to)}`);
      }
      return convertToText(evaluate(doc, args.input), args.onNull);
    }
    default:
      throw new Error(`the fake store does not evaluate ${operator}`);
  }
}

/** Numbers below text, each compared within its own type. */
function compareValues(left: unknown, right: unknown): number {
  const rank = (value: unknown) => {
    if (typeof value === 'number') return 1;
    if (typeof value === 'string') return 2;
    throw new Error(`the fake store does not sort ${String(value)}`);
  };
  const byType = rank(left) - rank(right);
  if (byType !== 0) return byType;
  return left === right ? 0 : (left as string) < (right as string) ? -1 : 1;
}

function group(rows: Row[], spec: Row): Row[] {
  const { _id: key, ...accumulators } = spec;
  for (const [name, accumulator] of Object.entries(accumulators)) {
    if (!isRecord(accumulator) || accumulator.$sum !== 1) {
      throw new Error(`the fake store groups ${name} by $sum: 1 only`);
    }
  }
  const groups: Row[] = [];
  for (const row of rows) {
    const id = evaluate(row, key);
    let found = groups.find((each) => each._id === id);
    if (!found) {
      found = { _id: id };
      for (const name of Object.keys(accumulators)) found[name] = 0;
      groups.push(found);
    }
    for (const name of Object.keys(accumulators)) {
      found[name] = (found[name] as number) + 1;
    }
  }
  return groups;
}

function runPipeline(input: Row[], pipeline: Row[]): Row[] {
  let rows = input;
  for (const stage of pipeline) {
    const [name, ...rest] = Object.keys(stage);
    if (rest.length > 0) throw new Error('the fake store reads one stage');
    const spec = stage[name] as Row;
    switch (name) {
      case '$match':
        rows = rows.filter((row) => fakeFilterMatches(row, spec));
        break;
      case '$project':
        for (const value of Object.values(spec)) {
          if (value !== 1) throw new Error('the fake store projects by 1');
        }
        rows = rows.map((row) =>
          Object.fromEntries(
            Object.entries(row).filter(
              ([field]) => field === '_id' || field in spec,
            ),
          ),
        );
        break;
      case '$facet':
        rows = [
          Object.fromEntries(
            Object.entries(spec).map(([facet, stages]) => [
              facet,
              runPipeline(rows, stages as Row[]),
            ]),
          ),
        ];
        break;
      case '$group':
        rows = group(rows, spec);
        break;
      case '$sort':
        rows = [...rows].sort((x, y) => {
          for (const [field, direction] of Object.entries(spec)) {
            if (direction !== 1 && direction !== -1) {
              throw new Error('the fake store sorts by 1 or -1');
            }
            const order = compareValues(x[field], y[field]);
            if (order !== 0) return order * direction;
          }
          return 0;
        });
        break;
      case '$limit':
        rows = rows.slice(0, stage.$limit as number);
        break;
      default:
        throw new Error(`the fake store does not run ${name}`);
    }
  }
  return rows;
}

/** A copy that keeps ObjectIds and dates as they are. */
function clone<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(clone) as T;
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clone(inner)]),
    ) as T;
  }
  return value;
}

export class FakeDashboardModel {
  readonly docs: Row[] = [];
  readonly calls: FakeModelCall[] = [];
  failWith: unknown = undefined;

  private answer<T>(compute: () => T): Promise<T> {
    if (this.failWith !== undefined) return Promise.reject(this.failWith);
    try {
      return Promise.resolve(compute());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  countDocuments(...args: unknown[]): Promise<number> {
    this.calls.push({ method: 'countDocuments', args });
    const filter = (args[0] ?? {}) as Row;
    return this.answer(
      () => this.docs.filter((doc) => fakeFilterMatches(doc, filter)).length,
    );
  }

  distinct(...args: unknown[]): Promise<unknown[]> {
    this.calls.push({ method: 'distinct', args });
    const [field, filter] = args as [string, Row];
    return this.answer(() =>
      distinctValues(
        this.docs.filter((doc) => fakeFilterMatches(doc, filter)),
        field,
      ),
    );
  }

  aggregate(...args: unknown[]): Promise<Row[]> {
    this.calls.push({ method: 'aggregate', args });
    if (args.length !== 1) {
      throw new Error('the fake store takes a pipeline and no options');
    }
    return this.answer(() =>
      clone(runPipeline(this.docs.map(clone), args[0] as Row[])),
    );
  }
}

export type FakeDashboardMembersStore = {
  users: FakeDashboardModel;
  myCashback: FakeDashboardModel;
  deeplinks: FakeDashboardModel;
  conversions: FakeDashboardModel;
  points: FakeDashboardModel;
  withdraws: FakeDashboardModel;
};

export function fakeDashboardMembersStore(): FakeDashboardMembersStore {
  return {
    users: new FakeDashboardModel(),
    myCashback: new FakeDashboardModel(),
    deeplinks: new FakeDashboardModel(),
    conversions: new FakeDashboardModel(),
    points: new FakeDashboardModel(),
    withdraws: new FakeDashboardModel(),
  };
}
