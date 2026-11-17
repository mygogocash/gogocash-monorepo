import { MongoUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.mongo.adapter';
import { describeUntaggedOrderAlertSettingsPortContract } from './untagged-order-alert-settings.port.contract';

/**
 * The settings port contract on an in-memory fake (#6401 Part 5). CI runs
 * this file. `untagged-order-alert-settings.port.contract.mongo.spec.ts`
 * runs the same suite on a real MongoDB and skips in CI.
 *
 * The fake does not cast ids. It copies rows. `upsert: false` does not
 * insert. An insert applies `$setOnInsert` then `$set` and fills
 * `createdAt`, `updatedAt` and `__v` the way Mongoose timestamps do. An
 * update applies `$set` only, so `createdAt` and any extra field stay.
 */

const CLOCK = new Date('2026-11-16T05:00:00.000Z');
const STORE_DOWN = 'database unavailable';

type Row = Record<string, unknown>;

type SettingsUpdate = {
  $set?: Row;
  $setOnInsert?: Row;
};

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

function query(run: () => Promise<unknown>): Record<string, unknown> {
  const ready = {
    lean: () => ready,
    exec: () => run(),
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => run().then(onFulfilled, onRejected),
  };
  return ready;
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

function settingsModel(rows: Row[]): unknown {
  return {
    findById(id: unknown) {
      return query(async () => {
        const found = rows.find((row) => row._id === id);
        return found ? copyRow(found) : null;
      });
    },
    findByIdAndUpdate(
      id: unknown,
      update: SettingsUpdate,
      options?: { upsert?: boolean },
    ) {
      return query(async () => {
        const index = rows.findIndex((row) => row._id === id);
        if (index < 0) {
          if (options?.upsert !== true) return null;
          const created = copyRow(update.$setOnInsert ?? {});
          Object.assign(created, copyRow(update.$set ?? {}));
          if (created._id === undefined) created._id = id;
          if (!(created.createdAt instanceof Date)) {
            created.createdAt = new Date(CLOCK.getTime());
          }
          created.updatedAt = new Date(CLOCK.getTime());
          created.__v = 0;
          rows.push(created);
          return copyRow(created);
        }
        const next = copyRow(rows[index]!);
        Object.assign(next, copyRow(update.$set ?? {}));
        next.updatedAt = new Date(CLOCK.getTime());
        rows[index] = next;
        return copyRow(next);
      });
    },
  };
}

describe('MongoUntaggedOrderAlertSettingsAdapter on the fake store (CI)', () => {
  const rows: Row[] = [];

  describeUntaggedOrderAlertSettingsPortContract('fake store', () => ({
    port: () =>
      new MongoUntaggedOrderAlertSettingsAdapter(settingsModel(rows) as never),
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
      new MongoUntaggedOrderAlertSettingsAdapter(brokenModel() as never),
  }));
});
