import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { TRACKING_TAP_MEMBER_OFFER_TIME_INDEX } from 'src/tracking-tap/schemas/tracking-tap.schema';
import { CONVERSION_ORDER_NUMBER_KEYS_INDEX } from 'src/withdraw/schemas/conversion.schema';

/**
 * In-memory stand-ins for the five models `MongoUniversalSearchAdapter` holds,
 * for the port's contract on a store CI can run (#6402 Part 8). The real
 * MongoDB specs skip in CI.
 *
 * Each model answers exactly the call the adapter sends, `find` then
 * `select`, `sort`, `limit`, `maxTimeMS`, `hint`, `lean` and `exec`; any
 * other method is missing, so an adapter that adds one fails instead of being
 * ignored. Every call is kept in `calls`, in the order it was built.
 *
 * - Filters run through `mongoFilterMatches`, which compares values as MongoDB
 *   does (an ObjectId matches only an equal ObjectId, a null matches a missing
 *   field) and throws on an operator it does not know. Nothing is cast.
 * - A projection is a space-separated list or `{ field: 1 }` entries, dotted
 *   fields included; `_id` comes too. A dotted field keeps its parent object,
 *   emptied of the fields not asked for, as MongoDB does.
 * - A sort is one field, newest first (`-1`); a missing or null value sorts
 *   last, as MongoDB puts it going down.
 * - A hint must name an index the collection has, or the read fails as
 *   MongoDB's planner does.
 * - A read that is not lean answers documents, not plain rows.
 * - `failWith` makes every read fail with that value; `throwAtBuild` makes
 *   `find` throw as it is called.
 */
type Row = Record<string, unknown>;
type Sort = Record<string, 1 | -1>;

export type FakeSearchCall = {
  model: string;
  filter: Row;
  select?: unknown;
  sort?: Sort;
  limit?: number;
  maxTimeMS?: number;
  hint?: unknown;
  lean: boolean;
};

/** What a read that is not lean answers: a document, not a plain row. */
class FakeSearchDocument {
  constructor(fields: Row) {
    Object.assign(this, fields);
  }
}

/** A deep copy of plain data; ObjectIds and dates are kept as such. */
function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Row).map(([key, inner]) => [key, copy(inner)]),
    ) as T;
  }
  return value;
}

function fieldsOf(projection: unknown): string[] {
  if (typeof projection === 'string') {
    return projection.split(/\s+/).filter(Boolean);
  }
  if (
    projection &&
    typeof projection === 'object' &&
    Object.values(projection).every((value) => value === 1)
  ) {
    return Object.keys(projection);
  }
  throw new Error(`the fake reads no projection like ${String(projection)}`);
}

function isObject(value: unknown): value is Row {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    !(value instanceof Types.ObjectId)
  );
}

/** An inclusion projection, as MongoDB answers it, `_id` first. */
function project(doc: Row, fields: readonly string[]): Row {
  const out: Row = {};
  if (doc._id !== undefined) out._id = doc._id;
  for (const field of fields) {
    const [head, tail, ...rest] = field.split('.');
    if (rest.length > 0) throw new Error(`the fake reads no path ${field}`);
    const value = doc[head];
    if (value === undefined) continue;
    if (tail === undefined) {
      out[head] = value;
      continue;
    }
    if (!isObject(value)) continue;
    const parent = (out[head] ?? {}) as Row;
    if (value[tail] !== undefined) parent[tail] = value[tail];
    out[head] = parent;
  }
  return out;
}

function sortValue(value: unknown): number | string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' || typeof value === 'string') return value;
  throw new Error(`the fake sorts no value like ${String(value)}`);
}

function sorted(rows: Row[], sort: Sort | undefined): Row[] {
  if (!sort) return rows;
  const entries = Object.entries(sort);
  if (entries.length !== 1 || entries[0][1] !== -1) {
    throw new Error(
      `the fake sorts only one field newest first, not ${JSON.stringify(sort)}`,
    );
  }
  const [field] = entries[0];
  // Stable: rows that tie keep the order they were stored in.
  return [...rows].sort((a, b) => {
    const left = sortValue(a[field]);
    const right = sortValue(b[field]);
    if (left === right) return 0;
    if (left === null) return 1;
    if (right === null) return -1;
    return left < right ? 1 : -1;
  });
}

const PLANNER_ERROR = () =>
  Object.assign(
    new Error(
      'error processing query: planner returned error :: caused by :: hint provided does not correspond to an existing index',
    ),
    { name: 'MongoServerError', code: 2 },
  );

export class FakeSearchModel {
  docs: Row[] = [];
  /** When set, every read fails with it. */
  failWith: unknown = undefined;
  /** When set, `find` throws it as it is called. */
  throwAtBuild: unknown = undefined;

  constructor(
    readonly name: string,
    private readonly indexes: readonly string[],
    readonly calls: FakeSearchCall[],
  ) {}

  find(filter: Row) {
    if (this.throwAtBuild !== undefined) throw this.throwAtBuild;
    const call: FakeSearchCall = { model: this.name, filter, lean: false };
    this.calls.push(call);
    const query = {
      select: (projection: unknown) => {
        call.select = projection;
        return query;
      },
      sort: (sort: Sort) => {
        call.sort = sort;
        return query;
      },
      limit: (limit: number) => {
        call.limit = limit;
        return query;
      },
      maxTimeMS: (ms: number) => {
        call.maxTimeMS = ms;
        return query;
      },
      hint: (hint: unknown) => {
        call.hint = hint;
        return query;
      },
      lean: () => {
        call.lean = true;
        return query;
      },
      exec: async (): Promise<unknown[]> => {
        if (this.failWith !== undefined) throw this.failWith;
        if (
          call.hint !== undefined &&
          !this.indexes.includes(String(call.hint))
        ) {
          throw PLANNER_ERROR();
        }
        const fields = call.select === undefined ? null : fieldsOf(call.select);
        const rows = sorted(
          this.docs.filter((doc) => mongoFilterMatches(doc, filter)),
          call.sort,
        ).slice(0, call.limit ?? undefined);
        return rows.map((doc) => {
          const row = copy(fields ? project(doc, fields) : doc);
          return call.lean ? row : new FakeSearchDocument(row);
        });
      },
    };
    return query;
  }
}

export type FakeSearchModels = {
  conversions: FakeSearchModel;
  claims: FakeSearchModel;
  taps: FakeSearchModel;
  payouts: FakeSearchModel;
  compensations: FakeSearchModel;
  /** Every read of every model, in the order it was built. */
  calls: FakeSearchCall[];
};

/** Five empty models sharing one call log, in the adapter's order. */
export function fakeSearchModels(): FakeSearchModels {
  const calls: FakeSearchCall[] = [];
  return {
    conversions: new FakeSearchModel(
      'Conversion',
      ['_id_', CONVERSION_ORDER_NUMBER_KEYS_INDEX],
      calls,
    ),
    claims: new FakeSearchModel('MissionOrder', ['_id_'], calls),
    taps: new FakeSearchModel(
      'TrackingTap',
      ['_id_', TRACKING_TAP_MEMBER_OFFER_TIME_INDEX],
      calls,
    ),
    payouts: new FakeSearchModel('Withdraw', ['_id_'], calls),
    compensations: new FakeSearchModel('WalletAdjustment', ['_id_'], calls),
    calls,
  };
}
