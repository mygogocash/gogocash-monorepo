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
 */

type Row = Record<string, unknown>;

export type FakeCall = {
  method: 'find' | 'countDocuments';
  filter: Row;
  select?: string;
  sort?: Record<string, 1 | -1>;
  maxTimeMS?: number;
};

type FakeQuery<T> = {
  select(fields: string): FakeQuery<T>;
  sort(order: Record<string, 1 | -1>): FakeQuery<T>;
  maxTimeMS(ms: number): FakeQuery<T>;
  lean(): FakeQuery<T>;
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

export function fakeOfferStore(
  options: { uniqueKeys?: readonly (readonly string[])[] } = {},
): FakeOfferStore {
  const stored: Row[] = [];
  const calls: FakeCall[] = [];
  const uniqueKeys = options.uniqueKeys ?? [];

  const keyOf = (row: Row, key: readonly string[]) =>
    JSON.stringify(key.map((field) => row[field] ?? null));

  function query<T>(
    call: FakeCall,
    answer: (fields: string | undefined) => T,
  ): FakeQuery<T> {
    calls.push(call);
    const run = () => Promise.resolve().then(() => answer(call.select));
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
      lean: () => q,
      exec: run,
      then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    };
    return q;
  }

  const matching = (filter: Row) =>
    stored.filter((row) => mongoFilterMatches(row, filter));

  return {
    calls,
    model: {
      find: (filter: Row) => {
        const call: FakeCall = { method: 'find', filter };
        return query(call, (fields) => {
          const rows = matching(filter);
          if (call.sort) rows.sort(sortBy(call.sort));
          return rows.map((row) => project(row, fields));
        });
      },
      countDocuments: (filter: Row) =>
        query(
          { method: 'countDocuments', filter },
          () => matching(filter).length,
        ),
    },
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
  for (const method of ['select', 'sort', 'maxTimeMS', 'lean']) {
    query[method] = () => query;
  }
  return { find: () => query, countDocuments: () => query };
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

/** MongoDB's order: a missing value or null, then numbers, then text. */
function rank(value: unknown): number {
  if (value === undefined || value === null) return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  throw new Error(`fake store cannot order a ${typeof value}`);
}

function sortBy(order: Record<string, 1 | -1>) {
  return (left: Row, right: Row): number => {
    for (const [field, direction] of Object.entries(order)) {
      const a = left[field];
      const b = right[field];
      const byType = rank(a) - rank(b);
      if (byType !== 0) return byType * direction;
      if (a === b || a === undefined || a === null) continue;
      if ((a as number | string) < (b as number | string)) return -direction;
      if ((a as number | string) > (b as number | string)) return direction;
    }
    return 0;
  };
}
