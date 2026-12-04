import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

/**
 * An in-memory stand-in for one collection, for the offer read ports' contract
 * on a store CI can run (#6463 Part 9). The real MongoDB specs skip in CI.
 *
 * It answers exactly the calls the read adapters send: `find` and
 * `countDocuments`, with `select`, `sort`, `maxTimeMS`, `lean` and `exec`. Any
 * other call or option is a missing method, so an adapter that adds a `limit`,
 * a `skip` or a `hint` fails instead of being ignored. Filters run through
 * `mongoFilterMatches`, which reads values as MongoDB does (an ObjectId matches
 * only an ObjectId, `null` also matches a missing field) and throws on an
 * operator it does not know, so a changed filter fails loudly. The unique keys
 * the real collection has are kept, so a seed the real index would refuse is
 * refused here too.
 *
 * `browse: true` (#6463 Part 10) is for the one port that pages and reads one
 * offer. It adds what that adapter sends and the others never do, and nothing
 * else changes for the other ports:
 *
 * - `skip`, `limit` (zero is no limit, as on the server), `findOne` and
 *   `findById`; `findOne` sorts before it takes the first row, so a sort
 *   it was given decides which row it answers (#6463 Part 18, the quest);
 * - a read that never called `lean()` answers documents, as Mongoose does: an
 *   object with `toObject()`, which is not a plain object, so an adapter that
 *   hands a document out fails `expectPlainRow`;
 * - an `_id` the filter names as text (equal, `$in`, `$nin`, `$ne`) is read as
 *   the ObjectId Mongoose casts it to, because the model casts it before the
 *   server sees it; no other path is cast;
 * - `$type: 'number'`, which the shared filter reader does not know;
 * - a sort by a date or by `_id`.
 * Each call also records `lean`, `skip` and `limit` when it was given them.
 */

type Row = Record<string, unknown>;

export type FakeCall = {
  method: 'find' | 'findOne' | 'findById' | 'countDocuments';
  /** Absent when the adapter called `find()` with no filter. */
  filter?: Row;
  select?: string;
  sort?: Record<string, 1 | -1>;
  maxTimeMS?: number;
  skip?: number;
  limit?: number;
  lean?: boolean;
};

type FakeQuery<T> = {
  select(fields: string): FakeQuery<T>;
  sort(order: Record<string, 1 | -1>): FakeQuery<T>;
  maxTimeMS(ms: number): FakeQuery<T>;
  lean(): FakeQuery<T>;
  skip?(count: number): FakeQuery<T>;
  limit?(count: number): FakeQuery<T>;
  exec(): Promise<T>;
  then(
    onFulfilled?: (value: T) => unknown,
    onRejected?: (reason: unknown) => unknown,
  ): Promise<unknown>;
};

export type FakeOfferStore = {
  /** What an adapter holds in place of a Mongoose model. */
  model: unknown;
  /** Every query the adapter has sent since the last `clear`. */
  calls: FakeCall[];
  clear(): void;
  insert(docs: readonly Row[]): void;
  rows(): Row[];
};

/** A 24-hex string stands for an ObjectId, as the MongoDB harness stores it. */
export function storedWithObjectIds(
  doc: Row,
  idFields: readonly string[],
): Row {
  const out: Row = { ...doc };
  for (const field of ['_id', ...idFields]) {
    const value = out[field];
    if (typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value)) {
      out[field] = new Types.ObjectId(value);
    }
  }
  return out;
}

/**
 * What a read that never called `lean()` answers in `browse` mode: a document
 * with `toObject()`. It is not a plain object, as a Mongoose document is not.
 */
class FakeDocument {
  constructor(private readonly row: Row) {}

  toObject(): Row {
    return clonePlain(this.row) as Row;
  }
}

export function fakeOfferStore(
  options: {
    uniqueKeys?: readonly (readonly string[])[];
    browse?: boolean;
  } = {},
): FakeOfferStore {
  const stored: Row[] = [];
  const calls: FakeCall[] = [];
  const uniqueKeys = options.uniqueKeys ?? [];
  const browse = options.browse === true;

  const keyOf = (row: Row, key: readonly string[]) =>
    JSON.stringify(key.map((field) => row[field] ?? null));

  function query<T>(
    call: FakeCall,
    answer: (hydrated: boolean) => T,
  ): FakeQuery<T> {
    calls.push(call);
    let lean = false;
    const run = () => Promise.resolve().then(() => answer(browse && !lean));
    const q: FakeQuery<T> = {
      select(fields) {
        call.select = fields;
        return q;
      },
      sort(order) {
        call.sort = order;
        return q;
      },
      maxTimeMS(ms) {
        call.maxTimeMS = ms;
        return q;
      },
      lean() {
        lean = true;
        if (browse) call.lean = true;
        return q;
      },
      exec: run,
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    };
    if (browse) {
      q.skip = (count) => {
        call.skip = count;
        return q;
      };
      q.limit = (count) => {
        call.limit = count;
        return q;
      };
    }
    return q;
  }

  const matching = (filter: Row) =>
    stored.filter((row) =>
      browse ? browseMatches(row, filter) : mongoFilterMatches(row, filter),
    );

  const shown = (row: Row, fields: string | undefined, hydrated: boolean) => {
    const projected = project(row, fields);
    return hydrated ? new FakeDocument(projected) : projected;
  };

  const model: Record<string, unknown> = {
    find: (filter?: Row) => {
      const call: FakeCall = { method: 'find', filter };
      return query(call, (hydrated) => {
        const rows = matching(filter ?? {});
        if (call.sort) rows.sort(sortBy(call.sort));
        const skipped = rows.slice(call.skip ?? 0);
        const page =
          call.limit && call.limit > 0 ? skipped.slice(0, call.limit) : skipped;
        return page.map((row) => shown(row, call.select, hydrated));
      });
    },
    countDocuments: (filter: Row) =>
      query(
        { method: 'countDocuments', filter },
        () => matching(filter).length,
      ),
  };
  if (browse) {
    const one = (call: FakeCall) =>
      query(call, (hydrated) => {
        const rows = matching(call.filter);
        if (call.sort) rows.sort(sortBy(call.sort));
        const [row] = rows;
        return row ? shown(row, call.select, hydrated) : null;
      });
    model.findOne = (filter: Row) => one({ method: 'findOne', filter });
    model.findById = (id: unknown) =>
      one({ method: 'findById', filter: { _id: id } });
  }

  return {
    calls,
    model,
    clear() {
      stored.length = 0;
      calls.length = 0;
    },
    insert(docs) {
      for (const doc of docs) {
        for (const key of uniqueKeys) {
          if (stored.some((row) => keyOf(row, key) === keyOf(doc, key))) {
            throw new Error(`E11000 duplicate ${key.join(', ')}`);
          }
        }
        stored.push({ ...doc });
      }
    },
    rows: () => stored.map((row) => ({ ...row })),
  };
}

/** A model whose every read fails, as a database that is down. */
export function brokenOfferStore(): unknown {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query = {
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  } as Record<string, unknown>;
  for (const method of [
    'select',
    'sort',
    'maxTimeMS',
    'lean',
    'skip',
    'limit',
  ]) {
    query[method] = () => query;
  }
  return {
    find: () => query,
    findOne: () => query,
    findById: () => query,
    countDocuments: () => query,
  };
}

/** A whole-name inclusion projection, as a lean read with `select` answers. */
function project(row: Row, fields: string | undefined): Row {
  if (fields === undefined) return { ...row };
  const names = fields.split(/\s+/).filter(Boolean);
  for (const name of names) {
    if (name.includes('.') || name.startsWith('-')) {
      throw new Error(`fake store reads whole-field inclusions, got ${name}`);
    }
  }
  const keep = new Set(['_id', ...names]);
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.has(key)),
  );
}

/** MongoDB's order: a missing value or null, numbers, text, ObjectIds, dates. */
function rank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  if (value instanceof Types.ObjectId) return 7;
  if (value instanceof Date) return 9;
  throw new Error(`fake store cannot order a ${typeof value}`);
}

/** The value a sort compares: an ObjectId by its bytes, a date by its time. */
function orderable(value: unknown): number | string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date) return value.getTime();
  return value as number | string;
}

function sortBy(order: Record<string, 1 | -1>) {
  return (left: Row, right: Row): number => {
    for (const [field, direction] of Object.entries(order)) {
      const a = left[field];
      const b = right[field];
      const byType = rank(a) - rank(b);
      if (byType !== 0) return byType * direction;
      if (a === b || a === undefined || a === null) continue;
      if (orderable(a) < orderable(b)) return -direction;
      if (orderable(a) > orderable(b)) return direction;
    }
    return 0;
  };
}

const HEX_ID = /^[a-f0-9]{24}$/i;

/** The ObjectId Mongoose casts an `_id` given as text to; anything else as is. */
function castId(value: unknown): unknown {
  return typeof value === 'string' && HEX_ID.test(value)
    ? new Types.ObjectId(value)
    : value;
}

function castIdCondition(condition: unknown): unknown {
  if (Array.isArray(condition)) return condition.map(castId);
  if (
    condition !== null &&
    typeof condition === 'object' &&
    !(condition instanceof Types.ObjectId) &&
    !(condition instanceof Date) &&
    !(condition instanceof RegExp)
  ) {
    return Object.fromEntries(
      Object.entries(condition).map(([operator, operand]) => [
        operator,
        castIdCondition(operand),
      ]),
    );
  }
  return castId(condition);
}

/**
 * A filter read as `browse` mode reads it: the top-level `_id` cast as Mongoose
 * casts it, and `$type: 'number'` (the shared reader knows only `string` and
 * `date`) read here.
 */
function browseMatches(row: Row, filter: Row): boolean {
  const cast: Row =
    '_id' in filter ? { ...filter, _id: castIdCondition(filter._id) } : filter;
  const rest: Row = {};
  for (const [field, condition] of Object.entries(cast)) {
    const operators =
      condition !== null &&
      typeof condition === 'object' &&
      !Array.isArray(condition)
        ? (condition as Row)
        : undefined;
    if (operators && operators.$type === 'number') {
      if (typeof row[field] !== 'number') return false;
      const { $type: _type, ...others } = operators;
      if (
        Object.keys(others).length > 0 &&
        !mongoFilterMatches(row, { [field]: others })
      ) {
        return false;
      }
      continue;
    }
    rest[field] = condition;
  }
  return mongoFilterMatches(row, rest);
}

/** A deep copy of plain data, ObjectIds and dates kept as such. */
function clonePlain(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return new Types.ObjectId(value);
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clonePlain);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, clonePlain(inner)]),
    );
  }
  return value;
}
