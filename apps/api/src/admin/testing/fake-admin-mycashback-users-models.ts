import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * #6402 Part 12: in-memory stand-ins for the two models
 * `MongoAdminMyCashbackUsersAdapter` reads, the MyCashback accounts
 * (`UserMyCashback`) and the members (`User`), for the port's contract in CI
 * (`admin-mycashback-users.port.contract.fake.spec.ts`) and its wiring spec.
 * Test-only: no production file imports this.
 *
 * They answer the calls the adapter makes, as Mongoose and MongoDB answer
 * them, and throw on anything else, so a call that grows an operator, a
 * stage or a projection form fails loudly instead of matching by accident:
 * - filters through `mongoFilterMatches` (`test-support/mongo-filter-match`),
 *   which compares within one type, as MongoDB does: an ObjectId equals only
 *   an equal ObjectId, so these models never cast a value the adapter sends;
 *   the one cast is Mongoose's own of `findById`'s id (text to ObjectId, a
 *   text that is no id refused with a `CastError`);
 * - sorts in MongoDB's order across types (missing and null, numbers, text,
 *   ObjectIds, booleans, dates), equal keys keeping the stored order;
 * - `select` in both spellings (`'-a -b'` leaves fields out, `'a'` keeps
 *   `_id` and `a`), and the aggregation's `$match`, `$addFields` (with
 *   `$sum`, `$map`, `$ifNull` and field paths), `$sort`, `$skip`, `$limit`
 *   and a `$project` that leaves fields out;
 * - a lean read answers fresh plain rows; a read without `lean()` answers a
 *   row of a class of its own (not a plain object), as a document is not;
 * - `distinct` answers each value once (an array's elements one by one, a
 *   null too), compared within one type.
 *
 * A broken store rejects every read with `FakeStoreDown`. A slow store
 * spends `msPerRow` of store time on every row of the collection a read
 * scans and, when the read set `maxTimeMS` and the time passes it, rejects
 * with `FakeTimeLimit` (no real wait). Every call is logged (`calls`), with
 * the model, the method, its arguments and the chain called on it.
 */
type Row = Record<string, unknown>;

export class FakeStoreDown extends Error {
  constructor() {
    super('fake store: the database is down');
    this.name = 'FakeStoreDown';
  }
}

export class FakeTimeLimit extends Error {
  readonly code = 50;
  constructor(ms: number) {
    super(`fake store: operation exceeded time limit (${ms} ms)`);
    this.name = 'FakeTimeLimit';
  }
}

export type FakeMode =
  { kind: 'working' } | { kind: 'broken' } | { kind: 'slow'; msPerRow: number };

export type FakeModelName = 'UserMyCashback' | 'User';

export type FakeCall = {
  model: FakeModelName;
  method: string;
  args: unknown[];
  chain: Array<[string, unknown[]]>;
};

/** A row a read without `lean()` answers: not a plain object, as a document is not. */
class FakeHydratedRow {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

const isObjectId = (value: unknown): value is Types.ObjectId =>
  value instanceof Types.ObjectId;

const isPlainObject = (value: unknown): value is Row =>
  value !== null &&
  typeof value === 'object' &&
  Object.getPrototypeOf(value) === Object.prototype;

/** A fresh copy, as a read from the store gives: new ids, dates, arrays and objects. */
function copy(value: unknown): unknown {
  if (isObjectId(value)) return new Types.ObjectId(value.toHexString());
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(copy);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copy(item)]),
    );
  }
  return value;
}

/** MongoDB's order of types in a sort. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (isObjectId(value)) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  throw new Error(
    `fake store: cannot sort on ${Object.prototype.toString.call(value)}`,
  );
}

function compareValues(a: unknown, b: unknown): number {
  const [ra, rb] = [typeRank(a), typeRank(b)];
  if (ra !== rb) return ra - rb;
  if (ra === 1) return 0;
  if (ra === 2) return (a as number) - (b as number);
  if (ra === 3) return a === b ? 0 : (a as string) < (b as string) ? -1 : 1;
  if (ra === 7) {
    const [x, y] = [
      (a as Types.ObjectId).toHexString(),
      (b as Types.ObjectId).toHexString(),
    ];
    return x === y ? 0 : x < y ? -1 : 1;
  }
  if (ra === 8) return Number(a) - Number(b);
  return (a as Date).getTime() - (b as Date).getTime();
}

function sortRows(rows: Row[], spec: unknown): Row[] {
  if (!isPlainObject(spec)) throw new Error('fake store: a sort is an object');
  const keys = Object.entries(spec);
  for (const [, direction] of keys) {
    if (direction !== 1 && direction !== -1) {
      throw new Error(
        `fake store: unknown sort direction ${String(direction)}`,
      );
    }
  }
  return rows
    .map((row, index) => ({ row, index }))
    .sort((x, y) => {
      for (const [key, direction] of keys) {
        const order = compareValues(x.row[key], y.row[key]);
        if (order !== 0) return order * (direction as number);
      }
      return x.index - y.index;
    })
    .map(({ row }) => row);
}

/** A projection as Mongoose's `select` reads it, in either spelling. */
function projectionOf(spec: unknown): { keep?: string[]; drop?: string[] } {
  let entries: Array<[string, 0 | 1]>;
  if (typeof spec === 'string') {
    entries = spec
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => (word.startsWith('-') ? [word.slice(1), 0] : [word, 1]));
  } else if (isPlainObject(spec)) {
    entries = Object.entries(spec).map(([key, value]) => {
      if (value !== 0 && value !== 1) {
        throw new Error(
          `fake store: unknown projection value ${String(value)}`,
        );
      }
      return [key, value];
    });
  } else {
    throw new Error('fake store: unknown projection form');
  }
  const kinds = new Set(entries.map(([, value]) => value));
  if (kinds.size !== 1) throw new Error('fake store: a mixed projection');
  return kinds.has(0)
    ? { drop: entries.map(([key]) => key) }
    : { keep: entries.map(([key]) => key) };
}

function project(row: Row, spec: unknown): Row {
  const { keep, drop } = projectionOf(spec);
  if (drop) {
    return Object.fromEntries(
      Object.entries(row).filter(([key]) => !drop.includes(key)),
    );
  }
  const kept = new Set(['_id', ...(keep ?? [])]);
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => kept.has(key)),
  );
}

/** One expression of `$addFields`, as MongoDB evaluates it. */
function evaluate(
  expr: unknown,
  row: Row,
  vars: Record<string, unknown>,
): unknown {
  if (typeof expr === 'string' && expr.startsWith('$$')) {
    const [name, ...path] = expr.slice(2).split('.');
    return path.reduce<unknown>(
      (value, key) => (isPlainObject(value) ? value[key] : undefined),
      vars[name],
    );
  }
  if (typeof expr === 'string' && expr.startsWith('$')) {
    return expr
      .slice(1)
      .split('.')
      .reduce<unknown>(
        (value, key) => (isPlainObject(value) ? value[key] : undefined),
        row,
      );
  }
  if (Array.isArray(expr)) return expr.map((item) => evaluate(item, row, vars));
  if (!isPlainObject(expr)) return expr;
  const [operator, ...rest] = Object.keys(expr);
  if (rest.length > 0)
    throw new Error('fake store: one operator per expression');
  const arg = expr[operator];
  switch (operator) {
    case '$ifNull': {
      const [value, replacement] = arg as unknown[];
      const read = evaluate(value, row, vars);
      return read === null || read === undefined
        ? evaluate(replacement, row, vars)
        : read;
    }
    case '$map': {
      const {
        input,
        as,
        in: each,
      } = arg as { input: unknown; as: string; in: unknown };
      const list = evaluate(input, row, vars);
      if (list === null || list === undefined) return null;
      if (!Array.isArray(list)) {
        throw new Error('fake store: input to $map must be an array');
      }
      return list.map((item) => {
        const mapped = evaluate(each, row, { ...vars, [as]: item });
        return mapped === undefined ? null : mapped;
      });
    }
    case '$sum': {
      const value = evaluate(arg, row, vars);
      const values = Array.isArray(value) ? value : [value];
      return values.reduce<number>(
        (total, item) => (typeof item === 'number' ? total + item : total),
        0,
      );
    }
    default:
      throw new Error(`fake store: unknown expression operator ${operator}`);
  }
}

function runPipeline(rows: Row[], pipeline: unknown): Row[] {
  if (!Array.isArray(pipeline))
    throw new Error('fake store: a pipeline is a list');
  let out = rows;
  for (const stage of pipeline as Row[]) {
    const [name, ...rest] = Object.keys(stage);
    if (rest.length > 0) throw new Error('fake store: one key per stage');
    const spec = stage[name];
    switch (name) {
      case '$match':
        out = out.filter((row) => mongoFilterMatches(row, spec as Row));
        break;
      case '$addFields':
        out = out.map((row) => {
          const added: Row = { ...row };
          for (const [key, expr] of Object.entries(spec as Row)) {
            added[key] = evaluate(expr, row, {});
          }
          return added;
        });
        break;
      case '$sort':
        out = sortRows(out, spec);
        break;
      case '$skip':
        out = out.slice(spec as number);
        break;
      case '$limit':
        out = out.slice(0, spec as number);
        break;
      case '$project': {
        const { drop } = projectionOf(spec);
        if (!drop)
          throw new Error('fake store: only a $project that leaves fields out');
        out = out.map((row) => project(row, spec));
        break;
      }
      default:
        throw new Error(`fake store: unknown stage ${name}`);
    }
  }
  return out;
}

/** `distinct` as MongoDB answers it: each value once, an array's elements one by one. */
function distinctValues(rows: Row[], field: string): unknown[] {
  const out: unknown[] = [];
  const has = (value: unknown) =>
    out.some((seen) =>
      isObjectId(seen) && isObjectId(value)
        ? seen.equals(value)
        : seen === value ||
          (seen instanceof Date &&
            value instanceof Date &&
            seen.getTime() === value.getTime()),
    );
  for (const row of rows) {
    if (!(field in row)) continue;
    const value = row[field];
    for (const each of Array.isArray(value) ? value : [value]) {
      if (!has(each)) out.push(each);
    }
  }
  return out;
}

/** Mongoose's cast of `findById`'s id for an ObjectId `_id`. */
function castId(id: unknown): Types.ObjectId {
  if (isObjectId(id)) return id;
  if (typeof id === 'string' && Types.ObjectId.isValid(id)) {
    return new Types.ObjectId(id);
  }
  const error = new Error(
    `Cast to ObjectId failed for value "${String(id)}" at path "_id"`,
  );
  error.name = 'CastError';
  throw error;
}

type Op =
  | { kind: 'find'; filter: Row }
  | { kind: 'findOne'; filter: Row }
  | { kind: 'findById'; id: unknown }
  | { kind: 'countDocuments'; filter: Row }
  | { kind: 'distinct'; field: string };

/** A Mongoose query over one collection: chainable, thenable, run by `exec()`. */
class FakeQuery {
  private projection?: unknown;
  private order?: unknown;
  private skipped = 0;
  private limited?: number;
  private isLean = false;
  private timeLimit?: number;

  constructor(
    private readonly rows: () => Row[],
    private readonly mode: FakeMode,
    private readonly op: Op,
    private readonly call: FakeCall,
  ) {}

  private chained(name: string, args: unknown[]): this {
    this.call.chain.push([name, args]);
    return this;
  }

  select(spec: unknown): this {
    this.projection = spec;
    return this.chained('select', [spec]);
  }

  sort(spec: unknown): this {
    this.order = spec;
    return this.chained('sort', [spec]);
  }

  skip(count: number): this {
    this.skipped = count;
    return this.chained('skip', [count]);
  }

  limit(count: number): this {
    this.limited = count;
    return this.chained('limit', [count]);
  }

  lean(): this {
    this.isLean = true;
    return this.chained('lean', []);
  }

  maxTimeMS(ms: number): this {
    this.timeLimit = ms;
    return this.chained('maxTimeMS', [ms]);
  }

  exec(): Promise<unknown> {
    this.call.chain.push(['exec', []]);
    return this.run();
  }

  then<A = unknown, B = never>(
    onfulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.run().then(onfulfilled, onrejected);
  }

  private shaped(row: Row): unknown {
    const projected =
      this.projection === undefined ? row : project(row, this.projection);
    const fresh = copy(projected) as Row;
    return this.isLean ? fresh : new FakeHydratedRow(fresh);
  }

  private async run(): Promise<unknown> {
    const all = this.rows();
    if (this.mode.kind === 'broken') throw new FakeStoreDown();
    if (this.mode.kind === 'slow' && this.timeLimit !== undefined) {
      const spent = this.mode.msPerRow * all.length;
      if (spent > this.timeLimit) throw new FakeTimeLimit(this.timeLimit);
    }
    const op = this.op;
    switch (op.kind) {
      case 'distinct':
        return distinctValues(all, op.field);
      case 'countDocuments':
        return all.filter((row) => mongoFilterMatches(row, op.filter)).length;
      case 'findById': {
        const id = castId(op.id);
        const found = all.find((row) => mongoFilterMatches(row, { _id: id }));
        return found ? this.shaped(found) : null;
      }
      case 'findOne': {
        const found = all.find((row) => mongoFilterMatches(row, op.filter));
        return found ? this.shaped(found) : null;
      }
      case 'find': {
        let matched = all.filter((row) => mongoFilterMatches(row, op.filter));
        if (this.order !== undefined) matched = sortRows(matched, this.order);
        matched = matched.slice(this.skipped);
        if (this.limited !== undefined && this.limited > 0) {
          matched = matched.slice(0, this.limited);
        }
        return matched.map((row) => this.shaped(row));
      }
    }
  }
}

/** A Mongoose aggregate: thenable, run by `exec()`; it reads no `maxTimeMS` here. */
class FakeAggregate {
  constructor(
    private readonly rows: () => Row[],
    private readonly mode: FakeMode,
    private readonly pipeline: unknown,
    private readonly call: FakeCall,
  ) {}

  exec(): Promise<unknown> {
    this.call.chain.push(['exec', []]);
    return this.run();
  }

  then<A = unknown, B = never>(
    onfulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    return this.run().then(onfulfilled, onrejected);
  }

  private async run(): Promise<unknown> {
    if (this.mode.kind === 'broken') throw new FakeStoreDown();
    return runPipeline(this.rows(), this.pipeline).map((row) => copy(row));
  }
}

/** A stand-in for one Mongoose model over one in-memory collection. */
export class FakeModel {
  constructor(
    readonly modelName: FakeModelName,
    private readonly rows: () => Row[],
    private readonly mode: FakeMode,
    private readonly log: FakeCall[],
  ) {}

  private logged(method: string, args: unknown[]): FakeCall {
    const call: FakeCall = { model: this.modelName, method, args, chain: [] };
    this.log.push(call);
    return call;
  }

  findById(id: unknown): FakeQuery {
    const call = this.logged('findById', [id]);
    return new FakeQuery(this.rows, this.mode, { kind: 'findById', id }, call);
  }

  findOne(filter: Row): FakeQuery {
    const call = this.logged('findOne', [filter]);
    return new FakeQuery(
      this.rows,
      this.mode,
      { kind: 'findOne', filter },
      call,
    );
  }

  find(filter: Row): FakeQuery {
    const call = this.logged('find', [filter]);
    return new FakeQuery(this.rows, this.mode, { kind: 'find', filter }, call);
  }

  countDocuments(filter: Row): FakeQuery {
    const call = this.logged('countDocuments', [filter]);
    return new FakeQuery(
      this.rows,
      this.mode,
      { kind: 'countDocuments', filter },
      call,
    );
  }

  distinct(field: string): FakeQuery {
    const call = this.logged('distinct', [field]);
    return new FakeQuery(
      this.rows,
      this.mode,
      { kind: 'distinct', field },
      call,
    );
  }

  aggregate(pipeline: unknown): FakeAggregate {
    const call = this.logged('aggregate', [pipeline]);
    return new FakeAggregate(this.rows, this.mode, pipeline, call);
  }
}

/** The two collections, and models over them in any mode. */
export class FakeMyCashbackUsersStore {
  private accounts: Row[] = [];
  private members: Row[] = [];
  /** Every call any model of this store received, in order. */
  readonly calls: FakeCall[] = [];

  reset(): void {
    this.accounts = [];
    this.members = [];
    this.calls.length = 0;
  }

  insertAccounts(rows: readonly Row[]): void {
    this.accounts.push(...rows.map((row) => copy(row) as Row));
  }

  insertMembers(rows: readonly Row[]): void {
    this.members.push(...rows.map((row) => copy(row) as Row));
  }

  models(mode: FakeMode = { kind: 'working' }): {
    accountModel: FakeModel;
    memberModel: FakeModel;
  } {
    return {
      accountModel: new FakeModel(
        'UserMyCashback',
        () => this.accounts,
        mode,
        this.calls,
      ),
      memberModel: new FakeModel('User', () => this.members, mode, this.calls),
    };
  }
}
