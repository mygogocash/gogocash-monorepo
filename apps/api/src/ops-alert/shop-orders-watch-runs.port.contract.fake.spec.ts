import { MongoShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.mongo.adapter';
import { describeShopOrdersWatchRunsPortContract } from './shop-orders-watch-runs.port.contract';

/**
 * The watch-runs port contract on an in-memory fake (#6401 Part 5). CI runs
 * this file. `shop-orders-watch-runs.port.contract.mongo.spec.ts` runs the
 * same suite on a real MongoDB and skips in CI.
 *
 * The fake does not cast ids. It copies rows. `upsert: false` does not
 * insert. `replaceOne` replaces the whole day, so an extra field on that
 * day is removed and every other day stays. A read raises code 50 only when
 * `maxTimeMS` is a finite number at or below the contract bound
 * (3000 + 2 * 200 + 150). A missing limit, or a limit three times too
 * large, returns at once.
 */

const STORE_DOWN = 'database unavailable';
const MS_PER_ROW = 200;
const SLOW_ROWS = 20;
const SLOW_READ_MS = SLOW_ROWS * MS_PER_ROW;
/** 3000 ms limit, two rows, and the 150 ms margin. Same formula as the contract. */
const TIME_LIMIT_BOUND = 3000 + 2 * MS_PER_ROW + 150;

type Row = Record<string, unknown>;

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(copyValue);
  if (value !== null && typeof value === 'object') {
    const copy: Row = {};
    for (const [key, item] of Object.entries(value)) {
      copy[key] = copyValue(item);
    }
    return copy;
  }
  return value;
}

function copyRow(row: Row): Row {
  return copyValue(row) as Row;
}

function sameId(left: unknown, right: unknown): boolean {
  return left === right;
}

function compareIds(left: unknown, right: unknown): number {
  if (typeof left !== 'string' || typeof right !== 'string') return 0;
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function idIsOlderThan(id: unknown, clause: unknown): boolean {
  if (typeof id !== 'string' || clause === null || typeof clause !== 'object') {
    return false;
  }
  const older = clause as { $lt?: unknown; $lte?: unknown };
  if (typeof older.$lt === 'string') return id < older.$lt;
  if (typeof older.$lte === 'string') return id <= older.$lte;
  return false;
}

/** A model whose every call fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error(STORE_DOWN));
  const chain: Record<string, unknown> = {
    sort: () => chain,
    limit: () => chain,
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

/**
 * Reads that cost more than the contract bound unless `maxTimeMS` stops
 * them. The fake does not wait. It fails when the limit is at or below the
 * bound, and answers when the limit is missing or too large to stop it.
 */
function slowModel(): unknown {
  const limitError = Object.assign(new Error('operation exceeded time limit'), {
    code: 50,
  });
  const read = (answer: unknown) => {
    let limit: number | null = null;
    let sawLimit = false;
    const finish = () => {
      if (
        sawLimit &&
        limit !== null &&
        Number.isFinite(limit) &&
        limit <= TIME_LIMIT_BOUND
      ) {
        return Promise.reject(limitError);
      }
      return Promise.resolve(answer);
    };
    const chain: Record<string, unknown> = {
      sort: () => chain,
      limit: () => chain,
      maxTimeMS: (ms: number) => {
        sawLimit = true;
        limit = ms;
        return chain;
      },
      lean: () => chain,
      exec: () => finish(),
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => finish().then(onFulfilled, onRejected),
    };
    return chain;
  };
  return {
    find: () => read([]),
    findOne: () => read(null),
    replaceOne: () => ({ exec: () => Promise.resolve({}) }),
    deleteMany: () => ({ exec: () => Promise.resolve({}) }),
  };
}

function runsModel(rows: Row[]): unknown {
  return {
    replaceOne(
      filter: { _id?: unknown },
      doc: Row,
      options?: { upsert?: boolean },
    ) {
      const index = rows.findIndex((row) => sameId(row._id, filter._id));
      const next = copyRow(doc);
      if (next._id === undefined) next._id = filter._id;
      if (index >= 0) rows[index] = next;
      else if (options?.upsert === true) rows.push(next);
      return { exec: () => Promise.resolve({ acknowledged: true }) };
    },
    updateOne(filter: { _id?: unknown }, update: { $set?: Row }) {
      const index = rows.findIndex((row) => sameId(row._id, filter._id));
      if (index >= 0 && update.$set) {
        rows[index] = { ...copyRow(rows[index]!), ...copyRow(update.$set) };
      }
      return { exec: () => Promise.resolve({ acknowledged: true }) };
    },
    deleteMany(filter: { _id?: unknown }) {
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        if (idIsOlderThan(rows[index]!._id, filter._id)) rows.splice(index, 1);
      }
      return { exec: () => Promise.resolve({ acknowledged: true }) };
    },
    find(_filter: unknown, projection?: { shops?: number }) {
      let direction: number | null = null;
      let cap: number | null = null;
      const chain = {
        sort(spec: { _id?: unknown }) {
          direction = spec._id === 1 || spec._id === -1 ? spec._id : null;
          return chain;
        },
        limit(count: number) {
          cap = count;
          return chain;
        },
        maxTimeMS() {
          return chain;
        },
        lean() {
          return chain;
        },
        exec() {
          const ordered =
            direction === null
              ? rows.slice()
              : rows
                  .slice()
                  .sort(
                    (left, right) =>
                      direction! * compareIds(left._id, right._id),
                  );
          const capped = cap === null ? ordered : ordered.slice(0, cap);
          return Promise.resolve(
            capped.map((row) => {
              const copy = copyRow(row);
              if (projection?.shops === 0) delete copy.shops;
              return copy;
            }),
          );
        },
      };
      return chain;
    },
    findOne(filter: { _id?: unknown }) {
      const chain = {
        maxTimeMS() {
          return chain;
        },
        lean() {
          return chain;
        },
        exec() {
          const found = rows.find((row) => sameId(row._id, filter._id));
          return Promise.resolve(found ? copyRow(found) : null);
        },
      };
      return chain;
    },
  };
}

describe('MongoShopOrdersWatchRunsAdapter on the fake store (CI)', () => {
  const rows: Row[] = [];

  describeShopOrdersWatchRunsPortContract('fake store', () => ({
    port: () => new MongoShopOrdersWatchRunsAdapter(runsModel(rows) as never),
    reset: async () => {
      rows.length = 0;
    },
    stored: async () =>
      rows.map((row) => {
        const copy = copyRow(row);
        delete copy.__v;
        return copy;
      }),
    store: async (row) => {
      rows.push(copyRow(row));
    },
    brokenPort: () =>
      new MongoShopOrdersWatchRunsAdapter(brokenModel() as never),
    slowPort: () => new MongoShopOrdersWatchRunsAdapter(slowModel() as never),
    msPerRow: MS_PER_ROW,
    slowReadMs: SLOW_READ_MS,
    isTimeLimitError: (error) =>
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 50,
  }));
});
