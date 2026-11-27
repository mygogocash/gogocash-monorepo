import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * In-memory stand-ins for the five collections `MongoCustomerEntitlementAdapter`
 * reads and writes (#6404 Part 6): the REAL adapter runs over them in CI,
 * where the real-MongoDB specs skip. Each model answers exactly the chains
 * the adapter builds, and any other method is missing:
 *
 * - `findById(id)`, `findOne(filter)` and `find(filter)`, each with
 *   `.select(fields)`, `.lean()` and `.exec()`;
 * - `findOneAndUpdate(filter, update, options)`, with `.select(fields)`,
 *   `.lean()` and `.exec()` (without `.lean()` it answers a document);
 * - `countDocuments(filter).exec()`.
 *
 * Filters run through `mongoFilterMatches`, which compares within one type
 * (an ObjectId equals only an equal ObjectId, `{ f: null }` matches a missing
 * field too), plus `$elemMatch` over a list of documents, which it does not
 * read. What Mongoose does before the server sees a value is done here too,
 * and nothing else is cast: `findById` casts its id to an ObjectId (24 hex
 * characters in either case; other text rejects when the read runs); a value
 * a filter or a write gives an ObjectId path of the compiled schema (every
 * `_id`, a membership's `user_id`, `tier_id` and each period's `tier_id`) is
 * cast the same way, while the permits' `user_id`, which the schema compiles
 * as Mixed, is kept as sent; and the schemas' `lowercase` and `trim` setters
 * apply to the values a filter asks for and a write stores
 * (`users.revenuecat_app_user_id`, the permits' `app_user_id` and
 * `reservation_attempt_id`, and `trim` on the membership's provider texts,
 * the permit's last provider status and the member's badge).
 *
 * A write with `runValidators` runs, on its `$set` and `$setOnInsert` values,
 * the schema checks the adapter's writes meet, with Mongoose's rules (a
 * pattern lets null, undefined and empty text pass; an enum and a bound let
 * null and undefined pass): the RevenueCat app user id's UUID v4 pattern, a
 * membership's https-only management link and its environment, the permit's
 * status and its slot bounds (1 to 100). A failure is a `ValidationError`
 * that writes nothing. Required paths and `$unset` are not checked: no write
 * of the adapter unsets a required path.
 * A write applies `$set`, `$setOnInsert` (on an insert only), `$unset`,
 * `$inc` and `$push` with `$each` and `$slice` (a value given as undefined
 * is left out, as Mongoose strips it), and stamps `updatedAt` (and
 * `createdAt` on an insert), as the schemas' timestamps do. An upsert that
 * matches nothing inserts the filter's top-level equality fields plus the
 * update, with the schema defaults and the version key (`__v: 0`) Mongoose
 * writes on insert. The unique
 * indexes of `gogopass-index.contract.ts` refuse a write that would give two
 * rows one key, inside each index's partial filter, with MongoDB's
 * duplicate-key code, and the refused write changes nothing. Any other
 * operator throws, so a query the adapter grows fails loudly.
 *
 * Every call is logged with its chain, on the model and in one shared log in
 * call order. `failWith` makes every read and write of a model reject (a
 * store that is down).
 */
type Row = Record<string, unknown>;

export type FakeCall = {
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
export function clone<T>(value: T): T {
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

/** `mongoFilterMatches`, plus `$elemMatch` over a list of documents. */
function matches(doc: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') {
      return (condition as Row[]).some((branch) => matches(doc, branch));
    }
    if (key === '$and') {
      return (condition as Row[]).every((branch) => matches(doc, branch));
    }
    if (isRecord(condition) && '$elemMatch' in condition) {
      if (Object.keys(condition).length !== 1) {
        throw new Error('the fake store reads $elemMatch alone');
      }
      const value = doc[key];
      const query = condition.$elemMatch as Row;
      return (
        Array.isArray(value) &&
        value.some((element) => isRecord(element) && matches(element, query))
      );
    }
    return mongoFilterMatches(doc, { [key]: condition });
  });
}

/** Two stored values as a unique index compares them (missing as null). */
function sameKey(left: unknown, right: unknown): boolean {
  const l = left === undefined ? null : left;
  const r = right === undefined ? null : right;
  if (l instanceof Types.ObjectId || r instanceof Types.ObjectId) {
    return (
      l instanceof Types.ObjectId && r instanceof Types.ObjectId && l.equals(r)
    );
  }
  if (l instanceof Date || r instanceof Date) {
    return (
      l instanceof Date && r instanceof Date && l.getTime() === r.getTime()
    );
  }
  return l === r;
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

/** Mongoose's cast of a `findById` id: an ObjectId, or 24 hex characters. */
function castId(id: unknown): Types.ObjectId {
  if (id instanceof Types.ObjectId) return id;
  if (typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id)) {
    return new Types.ObjectId(id);
  }
  const error = new Error(`Cast to ObjectId failed for value "${String(id)}"`);
  error.name = 'CastError';
  throw error;
}

/** Mongoose's cast of a value for an ObjectId path; null and undefined pass. */
function castObjectIdValue(value: unknown): unknown {
  return value === null || value === undefined ? value : castId(value);
}

const lowerTrim = (value: unknown) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;

type UniqueIndex = {
  name: string;
  keys: readonly string[];
  /** The partial filter: only rows inside it are indexed. */
  inScope: (row: Row) => boolean;
};

/** One schema check: the message of its failure, or null. */
type Check = (value: unknown) => string | null;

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
const within =
  (min: number, max: number): Check =>
  (value) =>
    value == null || (typeof value === 'number' && value >= min && value <= max)
      ? null
      : `${String(value)} is outside ${min} to ${max}`;
const trim = (value: unknown) =>
  typeof value === 'string' ? value.trim() : value;

type CollectionSpec = {
  name: string;
  /** The schema checks Mongoose's update validators run on written values. */
  checks: Readonly<Record<string, Check>>;
  /** The compiled schema's ObjectId paths (`schema.path(p).instance`). */
  objectIdPaths: readonly string[];
  unique: readonly UniqueIndex[];
  /** The schema setters Mongoose runs on a filter's and a write's values. */
  setters: Readonly<Record<string, (value: unknown) => unknown>>;
  /** The defaults Mongoose writes on an upsert's insert. */
  insertDefaults: () => Row;
};

const always = () => true;
const nonEmptyText = (field: string) => (row: Row) =>
  typeof row[field] === 'string' && (row[field] as string) > '';

const FAKE_COLLECTIONS = {
  users: {
    name: 'users',
    checks: {
      revenuecat_app_user_id: matchesPattern(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
    },
    objectIdPaths: ['_id'],
    unique: [
      {
        name: 'uniq_user_revenuecat_app_user_id',
        keys: ['revenuecat_app_user_id'],
        inScope: nonEmptyText('revenuecat_app_user_id'),
      },
    ],
    setters: { revenuecat_app_user_id: lowerTrim, membership_tier: trim },
    insertDefaults: () => ({}),
  },
  membershiptiers: {
    name: 'membershiptiers',
    checks: {},
    objectIdPaths: ['_id'],
    unique: [],
    setters: {},
    insertDefaults: () => ({}),
  },
  memberships: {
    name: 'memberships',
    checks: {
      provider_management_url: matchesPattern(/^https:\/\//),
      provider_environment: oneOf(['production', 'sandbox']),
    },
    objectIdPaths: [
      '_id',
      'user_id',
      'tier_id',
      'provider_entitlement_periods.tier_id',
    ],
    unique: [
      { name: 'uniq_membership_user_id', keys: ['user_id'], inScope: always },
    ],
    setters: {
      provider_app_user_id: lowerTrim,
      provider_entitlement_id: trim,
      provider_product_id: trim,
      provider_store: trim,
      provider_management_url: trim,
      provider_status: trim,
    },
    insertDefaults: () => ({ provider_entitlement_periods: [] }),
  },
  gogopass_enrollment_permits: {
    name: 'gogopass_enrollment_permits',
    checks: {
      status: oneOf(['available', 'reserved', 'purchase_started', 'activated']),
      slot: within(1, 100),
    },
    // `user_id` is `@Prop({ type: Types.ObjectId })`, which compiles to Mixed.
    objectIdPaths: ['_id'],
    unique: [
      { name: 'uniq_gogopass_permit_slot', keys: ['slot'], inScope: always },
      {
        name: 'uniq_gogopass_permit_user',
        keys: ['user_id'],
        inScope: (row: Row) => row.user_id instanceof Types.ObjectId,
      },
      {
        name: 'uniq_gogopass_permit_app_user',
        keys: ['app_user_id'],
        inScope: nonEmptyText('app_user_id'),
      },
    ],
    setters: {
      app_user_id: lowerTrim,
      reservation_attempt_id: lowerTrim,
      last_provider_status: trim,
    },
    insertDefaults: () => ({ reconciliation_history: [] }),
  },
  quests: {
    name: 'quests',
    checks: {},
    objectIdPaths: ['_id'],
    unique: [],
    setters: {},
    insertDefaults: () => ({}),
  },
} satisfies Record<string, CollectionSpec>;

type ReadState = { select?: string; lean: boolean };

/** One call's chain, logged as it is built, run by `exec`. */
function chainOf(
  call: FakeCall,
  allowed: readonly string[],
  run: (state: ReadState) => Promise<unknown>,
) {
  const state: ReadState = { lean: false };
  const chain: Record<string, unknown> = {};
  if (allowed.includes('select')) {
    chain.select = (fields: unknown) => {
      call.chain.push(['select', fields]);
      state.select = fields as string;
      return chain;
    };
  }
  if (allowed.includes('lean')) {
    chain.lean = () => {
      call.chain.push(['lean']);
      state.lean = true;
      return chain;
    };
  }
  chain.exec = () => {
    call.chain.push(['exec']);
    return run(state);
  };
  return chain;
}

class FakeEntitlementModel {
  docs: Row[] = [];
  failWith: unknown = undefined;
  readonly calls: FakeCall[] = [];

  constructor(
    readonly spec: CollectionSpec,
    private readonly sharedLog: FakeCall[] = [],
  ) {}

  private log(method: string, args: unknown[]): FakeCall {
    const call: FakeCall = { model: this.spec.name, method, args, chain: [] };
    this.calls.push(call);
    this.sharedLog.push(call);
    return call;
  }

  private answer(row: Row | null, state: ReadState): unknown {
    if (!row) return null;
    const projected = project(row, state.select);
    return state.lean ? projected : new FakeDocument(projected);
  }

  /** A filter with the schema setters run on its values, as Mongoose casts it. */
  private castFilter(filter: Row): Row {
    return Object.fromEntries(
      Object.entries(filter).map(([key, condition]) => {
        if (key === '$or' || key === '$and') {
          return [key, (condition as Row[]).map((b) => this.castFilter(b))];
        }
        if (this.spec.objectIdPaths.includes(key)) {
          return [key, this.castObjectIdCondition(condition)];
        }
        const setter = this.spec.setters[key];
        if (!setter) return [key, condition];
        if (isRecord(condition) && Array.isArray(condition.$in)) {
          return [key, { ...condition, $in: condition.$in.map(setter) }];
        }
        if (isRecord(condition)) return [key, condition];
        return [key, setter(condition)];
      }),
    );
  }

  /** An ObjectId path's condition, its values cast as Mongoose casts them. */
  private castObjectIdCondition(condition: unknown): unknown {
    if (!isRecord(condition)) return castObjectIdValue(condition);
    return Object.fromEntries(
      Object.entries(condition).map(([operator, operand]) => [
        operator,
        operator === '$exists'
          ? operand
          : Array.isArray(operand)
            ? operand.map(castObjectIdValue)
            : castObjectIdValue(operand),
      ]),
    );
  }

  /** A written value, cast for the ObjectId paths at and under `key`. */
  private castWritten(key: string, value: unknown): unknown {
    if (this.spec.objectIdPaths.includes(key)) return castObjectIdValue(value);
    const nested = this.spec.objectIdPaths
      .filter((path) => path.startsWith(`${key}.`))
      .map((path) => path.slice(key.length + 1));
    if (nested.length === 0 || !Array.isArray(value)) return value;
    return value.map((element) =>
      isRecord(element)
        ? Object.fromEntries(
            Object.entries(element).map(([field, inner]) => [
              field,
              nested.includes(field) ? castObjectIdValue(inner) : inner,
            ]),
          )
        : element,
    );
  }

  private matching(filter: Row): Row[] {
    const cast = this.castFilter(filter);
    return this.docs.filter((doc) => matches(doc, cast));
  }

  private assertUnique(candidate: Row, except: Row | null): void {
    for (const index of this.spec.unique) {
      if (!index.inScope(candidate)) continue;
      const clash = this.docs.some(
        (row) =>
          row !== except &&
          index.inScope(row) &&
          index.keys.every((key) => sameKey(row[key], candidate[key])),
      );
      if (clash) throw new FakeDuplicateKeyError(index.name);
    }
  }

  /**
   * Mongoose's update validators over `$set` and `$setOnInsert`: a failure
   * writes nothing.
   */
  private validate(update: Row): void {
    const written = {
      ...((update.$setOnInsert ?? {}) as Row),
      ...((update.$set ?? {}) as Row),
    };
    for (const [key, value] of Object.entries(written)) {
      const check = this.spec.checks[key];
      if (!check || value === undefined) continue;
      const setter = this.spec.setters[key];
      const failure = check(setter ? setter(value) : value);
      if (failure) {
        const error = new Error(`Validation failed: ${key}: ${failure}`);
        error.name = 'ValidationError';
        throw error;
      }
    }
  }

  private applyUpdate(row: Row, update: Row, inserting: boolean): void {
    const now = new Date();
    for (const [operator, fields] of Object.entries(update)) {
      const entries = Object.entries(fields as Row);
      switch (operator) {
        case '$setOnInsert':
          if (!inserting) break;
          for (const [key, value] of entries) {
            if (value === undefined) continue;
            const setter = this.spec.setters[key];
            row[key] = clone(
              this.castWritten(key, setter ? setter(value) : value),
            );
          }
          break;
        case '$set':
          // Mongoose strips a key whose value is undefined from an update.
          for (const [key, value] of entries) {
            if (value === undefined) continue;
            const setter = this.spec.setters[key];
            row[key] = clone(
              this.castWritten(key, setter ? setter(value) : value),
            );
          }
          break;
        case '$unset':
          for (const [key] of entries) delete row[key];
          break;
        case '$inc':
          for (const [key, by] of entries) {
            const current = row[key] === undefined ? 0 : row[key];
            if (typeof current !== 'number' || typeof by !== 'number') {
              throw new Error(`the fake store increments numbers only: ${key}`);
            }
            row[key] = current + by;
          }
          break;
        case '$push':
          for (const [key, spec] of entries) {
            const push = spec as { $each?: unknown[]; $slice?: number };
            if (!Array.isArray(push.$each)) {
              throw new Error('the fake store pushes with $each only');
            }
            const list = Array.isArray(row[key])
              ? [...(row[key] as unknown[])]
              : [];
            list.push(...push.$each.map(clone));
            row[key] =
              typeof push.$slice === 'number' && push.$slice < 0
                ? list.slice(push.$slice)
                : list;
          }
          break;
        default:
          throw new Error(`the fake store does not apply ${operator}`);
      }
    }
    if (inserting && row.createdAt === undefined) row.createdAt = now;
    row.updatedAt = now;
  }

  /** The top-level equality fields an upsert's insert starts from. */
  private seedOf(filter: Row): Row {
    return Object.fromEntries(
      Object.entries(this.castFilter(filter)).filter(
        ([key, condition]) =>
          !key.startsWith('$') &&
          !(
            isRecord(condition) &&
            Object.keys(condition).some((k) => k.startsWith('$'))
          ),
      ),
    );
  }

  findById(id: unknown) {
    const call = this.log('findById', [id]);
    return chainOf(call, ['select', 'lean'], async (state) => {
      const wanted = castId(id);
      if (this.failWith !== undefined) throw this.failWith;
      const found = this.docs.find(
        (doc) => doc._id instanceof Types.ObjectId && doc._id.equals(wanted),
      );
      return this.answer(found ?? null, state);
    });
  }

  findOne(filter: Row) {
    const call = this.log('findOne', [filter]);
    return chainOf(call, ['select', 'lean'], async (state) => {
      if (this.failWith !== undefined) throw this.failWith;
      return this.answer(this.matching(filter)[0] ?? null, state);
    });
  }

  find(filter: Row) {
    const call = this.log('find', [filter]);
    return chainOf(call, ['select', 'lean'], async (state) => {
      if (this.failWith !== undefined) throw this.failWith;
      return this.matching(filter).map((row) => this.answer(row, state));
    });
  }

  countDocuments(filter: Row) {
    const call = this.log('countDocuments', [filter]);
    return chainOf(call, [], async () => {
      if (this.failWith !== undefined) throw this.failWith;
      return this.matching(filter).length;
    });
  }

  findOneAndUpdate(
    filter: Row,
    update: Row,
    options?: {
      returnDocument?: 'before' | 'after';
      upsert?: boolean;
      runValidators?: boolean;
      setDefaultsOnInsert?: boolean;
    },
  ) {
    const args =
      options === undefined ? [filter, update] : [filter, update, options];
    const call = this.log('findOneAndUpdate', args);
    return chainOf(call, ['select', 'lean'], async (state) => {
      if (this.failWith !== undefined) throw this.failWith;
      if (options?.runValidators) this.validate(update);
      const after = options?.returnDocument === 'after';
      const found = this.matching(filter)[0];
      if (found) {
        const next = clone(found);
        this.applyUpdate(next, update, false);
        this.assertUnique(next, found);
        const before = clone(found);
        for (const key of Object.keys(found)) delete found[key];
        Object.assign(found, next);
        return this.answer(after ? found : before, state);
      }
      if (!options?.upsert) return null;
      const inserted: Row = {
        _id: new Types.ObjectId(),
        ...this.seedOf(filter),
      };
      this.applyUpdate(inserted, update, true);
      // Mongoose writes the version key on an upsert's insert.
      inserted.__v = 0;
      if (options.setDefaultsOnInsert !== false) {
        for (const [key, value] of Object.entries(this.spec.insertDefaults())) {
          if (inserted[key] === undefined) inserted[key] = value;
        }
      }
      this.assertUnique(inserted, null);
      this.docs.push(inserted);
      return this.answer(after ? inserted : null, state);
    });
  }
}

/** The five models of one in-memory store, sharing one call log. */
export function fakeEntitlementStore() {
  const log: FakeCall[] = [];
  const model = (spec: CollectionSpec) => new FakeEntitlementModel(spec, log);
  return {
    log,
    users: model(FAKE_COLLECTIONS.users),
    tiers: model(FAKE_COLLECTIONS.membershiptiers),
    memberships: model(FAKE_COLLECTIONS.memberships),
    permits: model(FAKE_COLLECTIONS.gogopass_enrollment_permits),
    quests: model(FAKE_COLLECTIONS.quests),
  };
}

export type FakeEntitlementStore = ReturnType<typeof fakeEntitlementStore>;
