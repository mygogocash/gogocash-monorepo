import { Types } from 'mongoose';

import { MongoTrackingTestOrdersAdapter } from './tracking-test-orders.mongo.adapter';
import { describeTrackingTestOrdersPortContract } from './tracking-test-orders.port.contract';

/**
 * The port contract on the real adapter over an in-memory store, so CI (which
 * skips the replica-set spec) runs it too (#6767; written by the stage-1
 * codemod after the fakes of #6697 and #6753). The store compares values the
 * way MongoDB does: an ObjectId matches only an equal ObjectId, a Date only an
 * equal Date, a null matches a missing field, and a comparison never matches a
 * value of another type. It does not cast, it copies every row in and out,
 * and it throws on an operator, an update or an option it does not model.
 * Validators are not modelled: a write the schema would refuse is stored.
 */

type Row = Record<string, unknown>;
type Sort = Record<string, 1 | -1 | 'asc' | 'desc'>;
type QueryState = {
  sort?: Sort;
  limit?: number;
  skip?: number;
  projection?: unknown;
  lean?: boolean;
};

const CLOCK = new Date('2026-11-18T00:00:00.000Z');
const STORE_DOWN = 'database unavailable';
const TIMESTAMPS = true;
const VERSION_KEY = false;
/** The schema's literal defaults, applied on insert. */
const DEFAULTS: Row = {
  result: 'waiting',
};

function comparable(value: unknown): readonly [string, unknown] {
  if (value === undefined || value === null) return ['null', null];
  if (value instanceof Types.ObjectId) return ['objectId', value.toHexString()];
  if (value instanceof Date) return ['date', value.getTime()];
  return [typeof value, value];
}

function sameValue(value: unknown, wanted: unknown): boolean {
  if (Array.isArray(value))
    return value.some((item) => sameValue(item, wanted));
  const [valueType, valueKey] = comparable(value);
  const [wantedType, wantedKey] = comparable(wanted);
  return valueType === wantedType && valueKey === wantedKey;
}

function order(left: unknown, right: unknown): number {
  const [leftType, leftKey] = comparable(left);
  const [rightType, rightKey] = comparable(right);
  if (leftType === 'null' && rightType === 'null') return 0;
  if (leftType === 'null') return -1;
  if (rightType === 'null') return 1;
  if (leftType !== rightType) {
    throw new Error(
      'fake: cannot order a ' + leftType + ' against a ' + rightType,
    );
  }
  const a = leftKey as number | string;
  const b = rightKey as number | string;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compares(op: string, value: unknown, bound: unknown): boolean {
  const [valueType] = comparable(value);
  const [boundType] = comparable(bound);
  if (valueType !== boundType || valueType === 'null') return false;
  const o = order(value, bound);
  if (op === '$gt') return o > 0;
  if (op === '$gte') return o >= 0;
  if (op === '$lt') return o < 0;
  return o <= 0;
}

function isOperators(value: unknown): value is Row {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value instanceof Types.ObjectId ||
    value instanceof Date
  ) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length > 0 && keys.every((key) => key.startsWith('$'));
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$or') return (condition as Row[]).some((b) => matches(row, b));
    if (key === '$and')
      return (condition as Row[]).every((b) => matches(row, b));
    if (key === '$nor')
      return !(condition as Row[]).some((b) => matches(row, b));
    if (key.startsWith('$') || key.includes('.')) {
      throw new Error('fake: unsupported filter key ' + key);
    }
    const value = row[key];
    if (!isOperators(condition)) return sameValue(value, condition);
    return Object.entries(condition).every(([op, arg]) => {
      if (op === '$eq') return sameValue(value, arg);
      if (op === '$ne') return !sameValue(value, arg);
      if (op === '$in')
        return (arg as unknown[]).some((item) => sameValue(value, item));
      if (op === '$nin')
        return !(arg as unknown[]).some((item) => sameValue(value, item));
      if (op === '$exists') return (value !== undefined) === Boolean(arg);
      if (op === '$gt' || op === '$gte' || op === '$lt' || op === '$lte') {
        return compares(op, value, arg);
      }
      throw new Error('fake: unsupported operator ' + op);
    });
  });
}

function copy<T>(value: T): T {
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (value instanceof Types.ObjectId) return value;
  if (Array.isArray(value)) return value.map(copy) as T;
  if (value !== null && typeof value === 'object') {
    const out: Row = {};
    for (const [key, item] of Object.entries(value)) out[key] = copy(item);
    return out as T;
  }
  return value;
}

function sortRows(rows: Row[], spec: Sort): Row[] {
  const keys = Object.entries(spec).map(
    ([key, dir]) => [key, dir === -1 || dir === 'desc' ? -1 : 1] as const,
  );
  return [...rows].sort((a, b) => {
    for (const [key, dir] of keys) {
      const o = order(a[key], b[key]);
      if (o !== 0) return o * dir;
    }
    return 0;
  });
}

/** An inclusion or exclusion projection, keeping the stored field order. */
function project(row: Row, spec: unknown): Row {
  if (spec === undefined || spec === null) return row;
  const fields: Record<string, number> =
    typeof spec === 'string'
      ? Object.fromEntries(
          spec
            .split(/\s+/)
            .filter(Boolean)
            .map((f) => (f.startsWith('-') ? [f.slice(1), 0] : [f, 1])),
        )
      : (spec as Record<string, number>);
  const include = Object.keys(fields).filter((k) => fields[k] === 1);
  const exclude = Object.keys(fields).filter((k) => fields[k] === 0);
  if (include.length > 0 && exclude.some((k) => k !== '_id')) {
    throw new Error('fake: a projection mixes inclusion and exclusion');
  }
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    const keep =
      include.length > 0
        ? (key === '_id' && !exclude.includes('_id')) || include.includes(key)
        : !exclude.includes(key);
    if (keep) out[key] = value;
  }
  return out;
}

function applyUpdate(row: Row, update: Row, inserting: boolean): Row {
  const next = copy(row);
  for (const [op, fields] of Object.entries(update)) {
    if (!op.startsWith('$'))
      throw new Error('fake: a replacement update is not modelled');
    for (const key of Object.keys(fields as Row)) {
      if (key.includes('.'))
        throw new Error('fake: a dotted path is not modelled');
    }
    if (op === '$setOnInsert') {
      if (inserting) Object.assign(next, copy(fields as Row));
    } else if (op === '$set') {
      Object.assign(next, copy(fields as Row));
    } else if (op === '$unset') {
      for (const key of Object.keys(fields as Row)) delete next[key];
    } else if (op === '$inc') {
      for (const [key, by] of Object.entries(fields as Row)) {
        next[key] = ((next[key] as number | undefined) ?? 0) + (by as number);
      }
    } else {
      throw new Error('fake: unsupported update ' + op);
    }
  }
  if (TIMESTAMPS) {
    next.updatedAt = new Date(CLOCK.getTime());
    if (inserting) next.createdAt = new Date(CLOCK.getTime());
  }
  return next;
}

const KNOWN_OPTIONS = new Set([
  'returnDocument',
  'new',
  'upsert',
  'runValidators',
  'lean',
]);
function checkOptions(name: string, options: unknown): void {
  for (const key of Object.keys((options as Row | undefined) ?? {})) {
    if (!KNOWN_OPTIONS.has(key))
      throw new Error('fake: ' + name + ' option ' + key + ' is not modelled');
  }
}

/** A hydrated answer: the row plus toObject(), as a document gives it. */
function asDocument(row: Row | null, lean: boolean | undefined): unknown {
  if (row === null) return null;
  if (lean) return row;
  return { ...row, toObject: () => copy(row) };
}

/** A model the generated adapter can drive, over `rows`. */
function fakeModel(rows: Row[]): unknown {
  const pick = (filter: Row | undefined) =>
    rows.filter((row) => matches(row, filter ?? {}));
  const query = (run: (state: QueryState) => unknown) => {
    const state: QueryState = {};
    const chain = {
      sort(spec: Sort) {
        state.sort = spec;
        return chain;
      },
      limit(n: number) {
        if (!Number.isSafeInteger(n) || n < 0)
          throw new Error('fake: limit ' + n);
        state.limit = n;
        return chain;
      },
      skip(n: number) {
        state.skip = n;
        return chain;
      },
      select(spec: unknown) {
        state.projection = spec;
        return chain;
      },
      maxTimeMS() {
        return chain;
      },
      lean() {
        state.lean = true;
        return chain;
      },
      exec: async () => run(state),
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) =>
        Promise.resolve()
          .then(() => run(state))
          .then(onFulfilled, onRejected),
    };
    return chain;
  };
  const list = (
    filter: Row | undefined,
    projection: unknown,
    state: QueryState,
  ) => {
    let found = pick(filter);
    if (state.sort) found = sortRows(found, state.sort);
    if (state.skip) found = found.slice(state.skip);
    // MongoDB reads a limit of 0 as no limit.
    if (state.limit) found = found.slice(0, state.limit);
    return found.map((row) =>
      project(copy(row), state.projection ?? projection),
    );
  };
  const insert = (doc: Row): Row => {
    const row: Row = { ...copy(DEFAULTS), ...copy(doc) };
    if (row._id === undefined) row._id = new Types.ObjectId();
    if (rows.some((r) => sameValue(r._id, row._id))) {
      throw new Error('fake: E11000 duplicate key error on _id');
    }
    if (TIMESTAMPS) {
      row.createdAt ??= new Date(CLOCK.getTime());
      row.updatedAt ??= new Date(CLOCK.getTime());
    }
    if (VERSION_KEY) row.__v = 0;
    rows.push(row);
    return row;
  };
  const modify = (
    filter: Row,
    update: Row,
    options: Row | undefined,
    many: boolean,
  ) => {
    const found = many ? pick(filter) : pick(filter).slice(0, 1);
    if (found.length === 0 && options?.upsert === true) {
      const seed: Row = {};
      for (const [key, value] of Object.entries(filter)) {
        if (!key.startsWith('$') && !isOperators(value)) seed[key] = value;
      }
      const created = insert(applyUpdate(seed, update, true));
      return { before: [] as Row[], after: [created], upserted: created };
    }
    const after = found.map((row) => {
      const next = applyUpdate(row, update, false);
      rows[rows.indexOf(row)] = next;
      return next;
    });
    return { before: found, after, upserted: undefined as Row | undefined };
  };
  return {
    find: (filter?: Row, projection?: unknown, options?: unknown) => {
      checkOptions('find', options);
      return query((state) =>
        list(filter, projection, state).map((row) =>
          asDocument(row, state.lean),
        ),
      );
    },
    findOne: (filter?: Row, projection?: unknown, options?: unknown) => {
      checkOptions('findOne', options);
      return query((state) =>
        asDocument(
          list(filter, projection, { ...state, limit: 1 })[0] ?? null,
          state.lean,
        ),
      );
    },
    findById: (id: unknown, projection?: unknown) =>
      query((state) =>
        asDocument(
          list({ _id: id }, projection, { ...state, limit: 1 })[0] ?? null,
          state.lean,
        ),
      ),
    countDocuments: (filter?: Row) => query(() => pick(filter).length),
    exists: (filter?: Row) =>
      query(() => {
        const first = pick(filter)[0];
        return first ? { _id: first._id } : null;
      }),
    create: async (doc: Row) => {
      if (Array.isArray(doc))
        throw new Error('fake: create takes one document');
      return asDocument(copy(insert(doc)), false);
    },
    findOneAndUpdate: (filter: Row, update: Row, options?: Row) => {
      checkOptions('findOneAndUpdate', options);
      return query((state) => {
        const { before, after } = modify(filter, update, options, false);
        const wantAfter =
          options?.returnDocument === 'after' || options?.new === true;
        const row = (wantAfter ? after[0] : before[0]) ?? null;
        return asDocument(row ? copy(row) : null, state.lean);
      });
    },
    findByIdAndUpdate: (id: unknown, update: Row, options?: Row) => {
      checkOptions('findByIdAndUpdate', options);
      return query((state) => {
        const { before, after } = modify({ _id: id }, update, options, false);
        const wantAfter =
          options?.returnDocument === 'after' || options?.new === true;
        const row = (wantAfter ? after[0] : before[0]) ?? null;
        return asDocument(row ? copy(row) : null, state.lean);
      });
    },
    updateOne: (filter: Row, update: Row, options?: Row) => {
      checkOptions('updateOne', options);
      return query(() => {
        const { after, upserted } = modify(filter, update, options, false);
        return {
          acknowledged: true,
          matchedCount: upserted ? 0 : after.length,
          modifiedCount: upserted ? 0 : after.length,
          upsertedCount: upserted ? 1 : 0,
          upsertedId: upserted?._id ?? null,
        };
      });
    },
    updateMany: (filter: Row, update: Row, options?: Row) => {
      checkOptions('updateMany', options);
      return query(() => {
        const { after, upserted } = modify(filter, update, options, true);
        return {
          acknowledged: true,
          matchedCount: upserted ? 0 : after.length,
          modifiedCount: upserted ? 0 : after.length,
          upsertedCount: upserted ? 1 : 0,
          upsertedId: upserted?._id ?? null,
        };
      });
    },
    deleteOne: (filter: Row) =>
      query(() => {
        const first = pick(filter)[0];
        if (first) rows.splice(rows.indexOf(first), 1);
        return { acknowledged: true, deletedCount: first ? 1 : 0 };
      }),
    deleteMany: (filter: Row) =>
      query(() => {
        const gone = pick(filter);
        for (const row of gone) rows.splice(rows.indexOf(row), 1);
        return { acknowledged: true, deletedCount: gone.length };
      }),
  };
}

/** A model whose every call fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error(STORE_DOWN));
  const chain: Record<string, unknown> = {
    sort: () => chain,
    limit: () => chain,
    skip: () => chain,
    select: () => chain,
    maxTimeMS: () => chain,
    lean: () => chain,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy({}, { get: () => () => chain });
}

describe('MongoTrackingTestOrdersAdapter on the fake store (CI)', () => {
  const rows: Row[] = [];

  describeTrackingTestOrdersPortContract('fake store', () => ({
    port: () => new MongoTrackingTestOrdersAdapter(fakeModel(rows) as never),
    reset: async () => {
      rows.length = 0;
    },
    stored: async () =>
      rows.map((row) => {
        const out = copy(row);
        delete out.__v;
        return out;
      }),
    store: async (...added: Row[]) => {
      for (const row of added) rows.push(copy(row));
    },
    brokenPort: () =>
      new MongoTrackingTestOrdersAdapter(brokenModel() as never),
  }));
});
