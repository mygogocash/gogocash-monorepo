import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * The `users`, `notificationpreferences`, `pushdevices` and `useradmins`
 * collections in memory, for the plain-spec leg of the campaign member read
 * and admin email roster contracts (#6400 Parts 24b and 24c). The real `MongoCampaignMemberReadAdapter`
 * and `MongoAdminEmailRosterAdapter` run over them, so CI checks the
 * adapters' queries as well as the contracts.
 *
 * Filters read as MongoDB reads them (`mongoFilterMatches`, with `_id`
 * compared as ObjectIds, `$gt` included). A projection keeps only the listed
 * fields, `_id` too unless it is `0`; a field the row never had stays absent.
 * A read without `.lean()` answers documents, not plain rows.
 * `countDocuments` counts the rows its filter matches. The aggregations the
 * adapter sends run stage by stage: `$match`, `$lookup` (a `let` and a
 * pipeline of `$match` on `$expr` and `$limit`, from
 * `notificationpreferences` or `pushdevices`), `$facet`, `$count`, `$sort`
 * on `_id`, `$skip`, `$limit` and `$project`. A stage,
 * operator, sort or method the fake does not know throws, so an adapter that
 * changes its query fails here instead of passing by accident.
 */
type Row = Record<string, unknown>;

/** What a read returns without `.lean()`: not a plain row. */
class FakeDocument {
  constructor(row: Row) {
    Object.assign(this, row);
  }
}

function isPlainObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(clone) as T;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)]),
    ) as T;
  }
  return value;
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  return a === b;
}

/** `_id` against its condition: an id, or `$gt` / `$in` over ids. */
function idMatches(value: unknown, condition: unknown): boolean {
  if (condition instanceof Types.ObjectId) return sameValue(value, condition);
  if (!isPlainObject(condition)) {
    throw new Error(`fake store: unknown _id condition ${String(condition)}`);
  }
  return Object.entries(condition).every(([operator, operand]) => {
    switch (operator) {
      case '$gt':
        return (
          value instanceof Types.ObjectId &&
          operand instanceof Types.ObjectId &&
          value.toHexString() > operand.toHexString()
        );
      case '$in':
        return (operand as unknown[]).some((each) => sameValue(value, each));
      default:
        throw new Error(`fake store: _id does not read ${operator}`);
    }
  });
}

function matches(row: Row, filter: Row): boolean {
  const { _id: idCondition, ...rest } = filter;
  if (
    Object.prototype.hasOwnProperty.call(filter, '_id') &&
    !idMatches(row._id, idCondition)
  ) {
    return false;
  }
  return mongoFilterMatches(row, rest);
}

function project(row: Row, projection: Row): Row {
  const out: Row = {};
  for (const [key, flag] of Object.entries(projection)) {
    if (key === '_id' && flag === 0) continue;
    if (flag !== 1) {
      throw new Error(`fake store: projection ${key}: ${String(flag)}`);
    }
  }
  if (
    projection._id !== 0 &&
    Object.prototype.hasOwnProperty.call(row, '_id')
  ) {
    out._id = row._id;
  }
  for (const [key, flag] of Object.entries(projection)) {
    if (
      key !== '_id' &&
      flag === 1 &&
      Object.prototype.hasOwnProperty.call(row, key)
    ) {
      out[key] = row[key];
    }
  }
  return out;
}

function sortById(rows: Row[], spec: unknown): Row[] {
  if (
    !isPlainObject(spec) ||
    Object.keys(spec).join() !== '_id' ||
    (spec._id !== 1 && spec._id !== -1)
  ) {
    throw new Error(`fake store: sort ${JSON.stringify(spec)}`);
  }
  const direction = spec._id as number;
  return [...rows].sort(
    (a, b) =>
      direction *
      String(a._id as Types.ObjectId).localeCompare(
        String(b._id as Types.ObjectId),
      ),
  );
}

/** A `find` or `findById` chain: select, sort, limit, lean, then. */
function query(matched: () => Row[], single: boolean) {
  let projection: Row | null = null;
  let sort: unknown = undefined;
  let limit: number | null = null;
  let lean = false;
  const result = () => {
    let rows = matched().map(clone);
    if (sort !== undefined) rows = sortById(rows, sort);
    if (limit !== null) rows = rows.slice(0, limit);
    if (projection) rows = rows.map((row) => project(row, projection!));
    const shaped = lean
      ? rows
      : rows.map((row) => new FakeDocument(row) as unknown as Row);
    return single ? (shaped[0] ?? null) : shaped;
  };
  const chain = {
    select(spec: unknown) {
      if (!isPlainObject(spec))
        throw new Error('fake store: select takes an object');
      projection = spec;
      return chain;
    },
    sort(spec: unknown) {
      sort = spec;
      return chain;
    },
    limit(count: number) {
      limit = count;
      return chain;
    },
    lean() {
      lean = true;
      return chain;
    },
    then<T>(
      onFulfilled?: (value: unknown) => T,
      onRejected?: (reason: unknown) => T,
    ) {
      return Promise.resolve().then(result).then(onFulfilled, onRejected);
    },
  };
  return chain;
}

/** A `$expr` operand: `$$var`, `$field` or a literal. */
function operand(value: unknown, row: Row, vars: Row): unknown {
  if (typeof value === 'string' && value.startsWith('$$')) {
    const name = value.slice(2);
    if (!Object.prototype.hasOwnProperty.call(vars, name)) {
      throw new Error(`fake store: unknown variable ${value}`);
    }
    return vars[name];
  }
  if (typeof value === 'string' && value.startsWith('$')) {
    return row[value.slice(1)];
  }
  return value;
}

function expression(expr: unknown, row: Row, vars: Row): boolean {
  if (!isPlainObject(expr) || Object.keys(expr).length !== 1) {
    throw new Error(`fake store: $expr ${JSON.stringify(expr)}`);
  }
  const [[operator, args]] = Object.entries(expr);
  switch (operator) {
    case '$and':
      return (args as unknown[]).every((each) => expression(each, row, vars));
    case '$eq': {
      const [left, right] = args as unknown[];
      return sameValue(operand(left, row, vars), operand(right, row, vars));
    }
    default:
      throw new Error(`fake store: $expr does not read ${operator}`);
  }
}

export class FakeCampaignMemberStore {
  private userRows: Row[] = [];
  private preferenceRows: Row[] = [];
  private pushDeviceRows: Row[] = [];
  private adminRows: Row[] = [];

  /** The `users` model the member read adapter takes. */
  readonly users = {
    find: (filter: Row) =>
      query(() => this.userRows.filter((row) => matches(row, filter)), false),
    findById: (memberId: unknown) =>
      query(
        () => this.userRows.filter((row) => sameValue(row._id, memberId)),
        true,
      ),
    aggregate: (pipeline: Row[]) =>
      Promise.resolve().then(() =>
        this.run(this.userRows.map(clone), pipeline, {}),
      ),
    countDocuments: (filter: Row) =>
      Promise.resolve().then(
        () => this.userRows.filter((row) => matches(row, filter)).length,
      ),
  };

  /** The `useradmins` model the roster adapter takes. */
  readonly admins = {
    find: (filter: Row) =>
      query(() => this.adminRows.filter((row) => matches(row, filter)), false),
  };

  /** Models whose every read fails, as a database that is down. */
  readonly brokenUsers = brokenModel();
  readonly brokenAdmins = brokenModel();

  reset(): void {
    this.userRows = [];
    this.preferenceRows = [];
    this.pushDeviceRows = [];
    this.adminRows = [];
  }

  insertUsers(rows: Row[]): void {
    this.userRows.push(...rows.map(clone));
  }

  insertPreferences(rows: Row[]): void {
    this.preferenceRows.push(...rows.map(clone));
  }

  insertPushDevices(rows: Row[]): void {
    this.pushDeviceRows.push(...rows.map(clone));
  }

  insertAdmins(rows: Row[]): void {
    this.adminRows.push(...rows.map(clone));
  }

  private collection(name: unknown): Row[] {
    if (name === 'notificationpreferences') return this.preferenceRows;
    if (name === 'pushdevices') return this.pushDeviceRows;
    throw new Error(`fake store: $lookup from ${String(name)}`);
  }

  private run(docs: Row[], pipeline: Row[], vars: Row): Row[] {
    let rows = docs;
    for (const stage of pipeline) {
      const keys = Object.keys(stage);
      if (keys.length !== 1) throw new Error('fake store: a stage has one key');
      const name = keys[0];
      const spec = stage[name];
      switch (name) {
        case '$match': {
          const filter = spec as Row;
          if (Object.prototype.hasOwnProperty.call(filter, '$expr')) {
            if (Object.keys(filter).length !== 1) {
              throw new Error('fake store: $expr alone in its $match');
            }
            rows = rows.filter((row) => expression(filter.$expr, row, vars));
          } else {
            rows = rows.filter((row) => matches(row, filter));
          }
          break;
        }
        case '$lookup': {
          const lookup = spec as {
            from: unknown;
            let: Record<string, unknown>;
            pipeline: Row[];
            as: string;
          };
          const foreign = this.collection(lookup.from);
          rows = rows.map((row) => {
            const inner = Object.fromEntries(
              Object.entries(lookup.let).map(([key, path]) => [
                key,
                operand(path, row, vars),
              ]),
            );
            return {
              ...row,
              [lookup.as]: this.run(foreign.map(clone), lookup.pipeline, inner),
            };
          });
          break;
        }
        case '$facet':
          rows = [
            Object.fromEntries(
              Object.entries(spec as Record<string, Row[]>).map(
                ([key, sub]) => [key, this.run(rows.map(clone), sub, vars)],
              ),
            ),
          ];
          break;
        case '$count':
          rows = rows.length > 0 ? [{ [spec as string]: rows.length }] : [];
          break;
        case '$sort':
          rows = sortById(rows, spec);
          break;
        case '$skip':
          rows = rows.slice(spec as number);
          break;
        case '$limit':
          rows = rows.slice(0, spec as number);
          break;
        case '$project':
          rows = rows.map((row) => project(row, spec as Row));
          break;
        default:
          throw new Error(`fake store: stage ${name}`);
      }
    }
    return rows;
  }
}

/** The message every read of a broken model fails with. */
export const FAKE_STORE_DOWN = 'database unavailable';

function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error(FAKE_STORE_DOWN));
  const chain: Record<string, unknown> = {
    select: () => chain,
    sort: () => chain,
    limit: () => chain,
    lean: () => chain,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy({}, { get: () => () => chain });
}
