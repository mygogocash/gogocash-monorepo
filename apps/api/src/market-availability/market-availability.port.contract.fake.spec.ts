import { MongoMarketAvailabilityAdapter } from './market-availability.mongo.adapter';
import { describeMarketAvailabilityPortContract } from './market-availability.port.contract';

/**
 * The market-availability port's shared contract, run in CI (#6396 Part 3).
 *
 * `market-availability.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB replica set and stays the authority, but it skips in CI. Here
 * the real adapter runs over an in-memory model. The fake stores each field
 * as given: it does not fill defaults or recast values.
 */

const STORE_ONLY = new Set(['_id', '__v']);

type Row = Record<string, unknown>;

/** A copy a caller can mutate without changing the stored row. */
function copyRow(row: Row): Row {
  const out: Row = {};
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Date) out[key] = new Date(value.getTime());
    else if (Array.isArray(value)) out[key] = [...value];
    else out[key] = value;
  }
  return out;
}

/** `find().lean().exec()`, in insertion order, with no filter or sort. */
class FindQuery {
  constructor(private readonly rows: Row[]) {}

  lean(): this {
    return this;
  }

  exec(): Promise<Row[]> {
    return Promise.resolve(this.rows.map(copyRow));
  }
}

/**
 * The model the adapter calls: `find().lean().exec()` and a thenable
 * `updateOne` (no `exec()`), matching today's market write.
 */
class FakeMarketModel {
  readonly rows: Row[] = [];

  find(): FindQuery {
    return new FindQuery(this.rows);
  }

  updateOne(
    filter: { market?: unknown },
    update: { $set?: Row },
  ): Promise<{ acknowledged: true }> {
    const set = copyRow(update.$set ?? {});
    const index = this.rows.findIndex((row) => row.market === filter.market);
    if (index >= 0) {
      this.rows[index] = { ...this.rows[index], ...set };
    } else {
      this.rows.push(set);
    }
    return Promise.resolve({ acknowledged: true });
  }
}

/** A model whose every call fails, as a database that is down. */
function brokenModel(): unknown {
  const failure = () => Promise.reject(new Error('database unavailable'));
  const query: Record<string, unknown> = {
    lean: () => query,
    exec: failure,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => failure().then(onFulfilled, onRejected),
  };
  return new Proxy({}, { get: () => () => query });
}

describe('MongoMarketAvailabilityAdapter on the fake store (CI)', () => {
  let model: FakeMarketModel;

  describeMarketAvailabilityPortContract('fake store', () => ({
    port: () => new MongoMarketAvailabilityAdapter(model as never),
    reset: async () => {
      model = new FakeMarketModel();
    },
    stored: async () =>
      model.rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !STORE_ONLY.has(key)),
        ),
      ),
    storeRaw: async (row) => {
      model.rows.push(copyRow(row));
    },
    brokenPort: () =>
      new MongoMarketAvailabilityAdapter(brokenModel() as never),
  }));
});
