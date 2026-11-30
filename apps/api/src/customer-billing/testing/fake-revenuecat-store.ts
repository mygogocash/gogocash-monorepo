import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the three collections the two RevenueCat adapters
 * of #6404 Part 5 read and write: the REAL adapters run over them in CI,
 * where the real-MongoDB specs skip. Each model answers exactly the chains
 * the adapters build, and any other method is missing:
 *
 * - the webhook inbox (`revenuecat_webhook_inbox`): `findOne(filter)` with
 *   `.lean()` and `.exec()` (without `.lean()` it answers a document),
 *   `create(doc)`, `findOneAndUpdate(filter, update, options)` with
 *   `.lean()` and `.exec()`, and `updateOne(filter, update).exec()`;
 * - the memberships and the enrollment permits: `find(filter)` with
 *   `.select(fields)`, `.sort(spec)`, `.limit(n)`, `.lean()` and `.exec()`.
 *
 * Filters run through `mongoFilterMatches`, which compares within one type
 * (an ObjectId equals only an equal ObjectId, `{ f: null }` matches a missing
 * field too). What Mongoose does before the server sees a value is done here
 * too, and nothing else is cast: a value a filter gives an ObjectId path of
 * the compiled schema (every `_id`, a membership's `tier_id`) is cast to an
 * ObjectId (24 hex characters in either case); the schemas' `lowercase` and
 * `trim` setters apply to the values a filter asks for (plain, `$ne` and
 * `$in`) and a write stores. A sort orders a missing field and null before
 * any value, as MongoDB does, and keeps the stored order for a tie it does
 * not break; `limit(0)` reads every row.
 *
 * The inbox's `create` runs the schema's validators (the required fields,
 * the body hash's and the lease id's patterns, the status enum and the
 * failure code's length) and its unique event id index, which refuses a
 * second row with MongoDB's duplicate-key code; it stores the status
 * `received` by default, the timestamps and `__v: 0`. A write with
 * `runValidators` runs the same checks on its `$set` values. A write applies
 * `$set` (a value given as undefined is left out, as Mongoose strips it) and
 * `$unset`, and stamps `updatedAt`. Any other operator or option throws, so a
 * query the adapters grow fails loudly. A refused write changes nothing.
 *
 * Every call is logged with its chain, on its model and in one shared log in
 * call order. `failWith` makes every read and write of a model reject (a
 * store that is down).
 */
type Row = Record<string, unknown>;
type Setter = (value: unknown) => unknown;
/** One schema check: the message of its failure, or null. */
type Check = (value: unknown) => string | null;

type FakeCall = {
  model: string;
  method: string;
  args: unknown[];
  chain: unknown[][];
};

/** MongoDB's duplicate-key refusal, as the driver raises it. */
class FakeDuplicateKeyError extends Error {
  readonly code = 11000;
  constructor(index: string) {
    super(`E11000 duplicate key error index: ${index}`);
    this.name = 'MongoServerError';
  }
}

/** A document a read that is not lean would answer. */
class FakeDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

function isRecord(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId)
  );
}

/** A deep copy that keeps ObjectIds and Dates as they are. */
function clone<T>(value: T): T {
  if (value instanceof Types.ObjectId) return value;
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map(clone) as T;
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, clone(field)]),
    ) as T;
  }
  return value;
}

const trim: Setter = (value) =>
  typeof value === 'string' ? value.trim() : value;
const lower: Setter = (value) =>
  typeof value === 'string' ? value.toLowerCase() : value;
const lowerTrim: Setter = (value) => lower(trim(value));

/** Mongoose's cast of a value for an ObjectId path; null and undefined pass. */
function castObjectId(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (value instanceof Types.ObjectId) return value;
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return new Types.ObjectId(value);
  }
  const error = new Error(
    `Cast to ObjectId failed for value "${String(value)}"`,
  );
  error.name = 'CastError';
  throw error;
}

type CollectionSpec = {
  name: string;
  /** The compiled schema's ObjectId paths that a filter of the adapters names. */
  objectIdPaths: readonly string[];
  /** The schema setters Mongoose runs on a filter's and a write's values. */
  setters: Readonly<Record<string, Setter>>;
};

/** A filter with its values cast as Mongoose casts them for `spec`'s schema. */
function castFilter(spec: CollectionSpec, filter: Row): Row {
  return Object.fromEntries(
    Object.entries(filter).map(([key, condition]) => {
      if (key === '$or' || key === '$and') {
        return [key, (condition as Row[]).map((b) => castFilter(spec, b))];
      }
      const cast = spec.objectIdPaths.includes(key)
        ? castObjectId
        : spec.setters[key];
      if (!cast) return [key, condition];
      if (!isRecord(condition)) return [key, cast(condition)];
      return [
        key,
        Object.fromEntries(
          Object.entries(condition).map(([operator, operand]) => [
            operator,
            operator === '$in'
              ? (operand as unknown[]).map(cast)
              : operator === '$ne'
                ? cast(operand)
                : operand,
          ]),
        ),
      ];
    }),
  );
}

type ReadState = {
  lean: boolean;
  select?: string;
  sort?: Record<string, unknown>;
  limit?: number;
};

/** One call's chain, logged as it is built, run by `exec`. */
function chainOf(
  call: FakeCall,
  allowed: readonly ('select' | 'sort' | 'limit' | 'lean')[],
  run: (state: ReadState) => Promise<unknown>,
) {
  const state: ReadState = { lean: false };
  const chain: Record<string, unknown> = {};
  const step = (name: string, apply: (arg: unknown) => void) => {
    chain[name] = (arg: unknown) => {
      call.chain.push(arg === undefined ? [name] : [name, arg]);
      apply(arg);
      return chain;
    };
  };
  if (allowed.includes('select')) {
    step('select', (fields) => (state.select = fields as string));
  }
  if (allowed.includes('sort')) {
    step('sort', (spec) => (state.sort = spec as Record<string, unknown>));
  }
  if (allowed.includes('limit')) {
    step('limit', (n) => (state.limit = n as number));
  }
  if (allowed.includes('lean')) step('lean', () => (state.lean = true));
  chain.exec = () => {
    call.chain.push(['exec']);
    return run(state);
  };
  return chain;
}

/** MongoDB's order of the value types these reads sort. */
function typeRank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (value instanceof Types.ObjectId) return 7;
  if (typeof value === 'boolean') return 8;
  if (value instanceof Date) return 9;
  throw new Error(`the fake store sorts no ${typeof value} value`);
}

function compareValues(left: unknown, right: unknown): number {
  const byType = typeRank(left) - typeRank(right);
  if (byType !== 0) return byType;
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  if (left instanceof Types.ObjectId && right instanceof Types.ObjectId) {
    const l = left.toHexString();
    const r = right.toHexString();
    return l < r ? -1 : l > r ? 1 : 0;
  }
  if (typeof left === 'number' && typeof right === 'number') {
    return left - right;
  }
  if (typeof left === 'string' && typeof right === 'string') {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return 0;
}

/** Rows in `spec` order; a stable sort, so a tie keeps the stored order. */
function sortRows(rows: Row[], spec: Record<string, unknown>): Row[] {
  const keys = Object.entries(spec).map(([field, direction]) => {
    if (direction !== 1 && direction !== -1) {
      throw new Error(
        `the fake store sorts by 1 or -1, not ${String(direction)}`,
      );
    }
    return [field, direction] as const;
  });
  return [...rows].sort((left, right) => {
    for (const [field, direction] of keys) {
      const order = compareValues(left[field], right[field]) * direction;
      if (order !== 0) return order;
    }
    return 0;
  });
}

/** An inclusion projection given as a list of field names, plus `_id`. */
function project(row: Row, fields: string | undefined): Row {
  if (fields === undefined) return clone(row);
  if (typeof fields !== 'string') {
    throw new Error('the fake store reads a projection as a field list only');
  }
  const keep = new Set(['_id', ...fields.split(/\s+/).filter(Boolean)]);
  return Object.fromEntries(
    Object.entries(clone(row)).filter(([key]) => keep.has(key)),
  );
}

const matchesPattern =
  (pattern: RegExp): Check =>
  (value) =>
    value == null ||
    value === '' ||
    (typeof value === 'string' && pattern.test(value))
      ? null
      : `does not match ${pattern}`;
const oneOf =
  (values: readonly string[]): Check =>
  (value) =>
    value == null || values.includes(value as string)
      ? null
      : `\`${String(value)}\` is not a valid enum value`;
const atMost =
  (length: number): Check =>
  (value) =>
    value == null || (typeof value === 'string' && value.length <= length)
      ? null
      : `is longer than ${length}`;

function validationError(key: string, failure: string): Error {
  const error = new Error(`Validation failed: ${key}: ${failure}`);
  error.name = 'ValidationError';
  return error;
}

const INBOX: CollectionSpec = {
  name: 'revenuecat_webhook_inbox',
  objectIdPaths: ['_id'],
  setters: {
    event_id: trim,
    event_type: trim,
    body_sha256: lower,
    processing_lease_id: lower,
    failure_code: trim,
  },
};
const INBOX_REQUIRED = ['event_id', 'event_type', 'body_sha256', 'status'];
const INBOX_CHECKS: Readonly<Record<string, Check>> = {
  body_sha256: matchesPattern(/^[a-f0-9]{64}$/),
  status: oneOf(['received', 'processing', 'processed', 'unmatched', 'failed']),
  processing_lease_id: matchesPattern(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  ),
  failure_code: atMost(64),
};

abstract class FakeModel {
  docs: Row[] = [];
  failWith: unknown = undefined;
  readonly calls: FakeCall[] = [];

  constructor(
    readonly spec: CollectionSpec,
    private readonly sharedLog: FakeCall[],
  ) {}

  protected log(method: string, args: unknown[]): FakeCall {
    const call: FakeCall = { model: this.spec.name, method, args, chain: [] };
    this.calls.push(call);
    this.sharedLog.push(call);
    return call;
  }

  protected matching(filter: Row): Row[] {
    const cast = castFilter(this.spec, filter);
    return this.docs.filter((doc) => mongoFilterMatches(doc, cast));
  }

  protected answer(row: Row, state: ReadState): unknown {
    const projected = project(row, state.select);
    return state.lean ? projected : new FakeDocument(projected);
  }
}

class FakeInboxModel extends FakeModel {
  /** The written value of `key`, through the schema's setter. */
  private written(key: string, value: unknown): unknown {
    const setter = this.spec.setters[key];
    return clone(setter ? setter(value) : value);
  }

  private check(row: Row): void {
    for (const [key, check] of Object.entries(INBOX_CHECKS)) {
      if (!(key in row)) continue;
      const failure = check(row[key]);
      if (failure) throw validationError(key, failure);
    }
  }

  private applyUpdate(row: Row, update: Row): void {
    // Refuse an operator before writing anything, so a refused write changes nothing.
    for (const operator of Object.keys(update)) {
      if (operator !== '$set' && operator !== '$unset') {
        throw new Error(`the fake store does not apply ${operator}`);
      }
    }
    for (const [operator, fields] of Object.entries(update)) {
      switch (operator) {
        case '$set':
          // Mongoose strips a key whose value is undefined from an update.
          for (const [key, value] of Object.entries(fields as Row)) {
            if (value !== undefined) row[key] = this.written(key, value);
          }
          break;
        case '$unset':
          for (const key of Object.keys(fields as Row)) delete row[key];
          break;
        default:
          throw new Error(`the fake store does not apply ${operator}`);
      }
    }
    row.updatedAt = new Date();
  }

  findOne(filter: Row) {
    const call = this.log('findOne', [filter]);
    return chainOf(call, ['lean'], async (state) => {
      if (this.failWith !== undefined) throw this.failWith;
      const found = this.matching(filter)[0];
      if (!found) return null;
      const row =
        !state.lean && found.status === undefined
          ? { ...found, status: 'received' }
          : found;
      return this.answer(row, state);
    });
  }

  async create(doc: Row): Promise<unknown> {
    this.log('create', [doc]);
    if (this.failWith !== undefined) throw this.failWith;
    const row: Row = { _id: new Types.ObjectId() };
    for (const [key, value] of Object.entries(doc)) {
      if (value !== undefined) row[key] = this.written(key, value);
    }
    if (row.status === undefined) row.status = 'received';
    for (const key of INBOX_REQUIRED) {
      if (row[key] == null || row[key] === '') {
        throw validationError(key, 'is required');
      }
    }
    this.check(row);
    if (this.docs.some((stored) => stored.event_id === row.event_id)) {
      throw new FakeDuplicateKeyError('uniq_revenuecat_webhook_event_id');
    }
    const now = new Date();
    Object.assign(row, { createdAt: now, updatedAt: now, __v: 0 });
    this.docs.push(row);
    return new FakeDocument(clone(row));
  }

  findOneAndUpdate(
    filter: Row,
    update: Row,
    options: { returnDocument?: 'before' | 'after'; runValidators?: boolean },
  ) {
    const call = this.log('findOneAndUpdate', [filter, update, options]);
    return chainOf(call, ['lean'], async (state) => {
      if (this.failWith !== undefined) throw this.failWith;
      for (const option of Object.keys(options ?? {})) {
        if (option !== 'returnDocument' && option !== 'runValidators') {
          throw new Error(`the fake store does not take the option ${option}`);
        }
      }
      if (options?.runValidators) {
        const set = Object.fromEntries(
          Object.entries((update.$set ?? {}) as Row)
            .filter(([, value]) => value !== undefined)
            .map(([key, value]) => [key, this.written(key, value)]),
        );
        this.check(set);
      }
      const found = this.matching(filter)[0];
      if (!found) return null;
      const before = clone(found);
      this.applyUpdate(found, update);
      return this.answer(
        options?.returnDocument === 'after' ? found : before,
        state,
      );
    });
  }

  updateOne(filter: Row, update: Row, ...options: unknown[]) {
    const call = this.log('updateOne', [filter, update, ...options]);
    return chainOf(call, [], async () => {
      if (this.failWith !== undefined) throw this.failWith;
      if (options.length > 0) {
        throw new Error('the fake store takes no updateOne options');
      }
      const found = this.matching(filter)[0];
      if (found) this.applyUpdate(found, update);
      const count = found ? 1 : 0;
      return { acknowledged: true, matchedCount: count, modifiedCount: count };
    });
  }
}

class FakeRefreshModel extends FakeModel {
  find(filter: Row) {
    const call = this.log('find', [filter]);
    return chainOf(call, ['select', 'sort', 'limit', 'lean'], async (state) => {
      if (this.failWith !== undefined) throw this.failWith;
      let rows = this.matching(filter);
      if (state.sort) rows = sortRows(rows, state.sort);
      if (state.limit) rows = rows.slice(0, state.limit);
      return rows.map((row) => this.answer(row, state));
    });
  }
}

/** The three models of one in-memory store, sharing one call log. */
export function fakeRevenueCatStore() {
  const log: FakeCall[] = [];
  return {
    log,
    inbox: new FakeInboxModel(INBOX, log),
    memberships: new FakeRefreshModel(
      {
        name: 'memberships',
        objectIdPaths: ['_id', 'tier_id'],
        setters: {
          provider_app_user_id: lowerTrim,
          provider_entitlement_id: trim,
          provider_product_id: trim,
        },
      },
      log,
    ),
    permits: new FakeRefreshModel(
      {
        name: 'gogopass_enrollment_permits',
        objectIdPaths: ['_id'],
        setters: { app_user_id: lowerTrim },
      },
      log,
    ),
  };
}
