import { Types } from 'mongoose';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import { projectFields } from 'src/test-support/project-fields';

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

/** A lean query that answers one value when executed. */
class LeanQuery<T> {
  constructor(private readonly answer: () => T) {}

  lean(): this {
    return this;
  }

  exec(): Promise<T> {
    return Promise.resolve(this.answer());
  }
}

/**
 * The read-only models of another module's collection (#6396 Part 9):
 * `findOne(filter).lean().exec()` answers the first row the filter keeps, in
 * insertion order, and `find(filter, projection).lean().exec()` every such
 * row, cut to an inclusion projection. Any operator or projection form the
 * fake does not know throws, so a changed query fails instead of matching
 * by accident.
 */
class FakeReadModel {
  readonly rows: Row[] = [];

  findOne(filter: Row = {}): LeanQuery<Row | null> {
    return new LeanQuery(() => {
      const row = this.rows.find((each) => mongoFilterMatches(each, filter));
      return row ? copyRow(row) : null;
    });
  }

  find(filter: Row = {}, projection?: Row): LeanQuery<Row[]> {
    return new LeanQuery(() =>
      this.rows
        .filter((each) => mongoFilterMatches(each, filter))
        .map((each) =>
          projection === undefined
            ? copyRow(each)
            : (projectFields(copyRow(each), projection) as Row),
        ),
    );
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
  let feeRates: FakeReadModel;
  let legalDocuments: FakeReadModel;

  describeMarketAvailabilityPortContract('fake store', () => ({
    port: () =>
      new MongoMarketAvailabilityAdapter(
        model as never,
        feeRates as never,
        legalDocuments as never,
      ),
    reset: async () => {
      model = new FakeMarketModel();
      feeRates = new FakeReadModel();
      legalDocuments = new FakeReadModel();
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
    // Each row gets an `_id`, as `insertOne` gives one, so a read that
    // hands back more than it asks for fails here as on MongoDB.
    storeFeeRate: async (row) => {
      feeRates.rows.push({ _id: new Types.ObjectId(), ...copyRow(row) });
    },
    storeLegalDocument: async (row) => {
      legalDocuments.rows.push({ _id: new Types.ObjectId(), ...copyRow(row) });
    },
    brokenPort: () =>
      new MongoMarketAvailabilityAdapter(
        brokenModel() as never,
        brokenModel() as never,
        brokenModel() as never,
      ),
  }));
});

describe('MongoMarketAvailabilityAdapter.readFeeRate (#6396 Part 9)', () => {
  it("hands back the fee query's own promise, adding no turn before a failure", () => {
    const answer = Promise.resolve(null);
    const exec = jest.fn(() => answer);
    const findOne = jest.fn(() => ({ lean: () => ({ exec }) }));
    const adapter = new MongoMarketAvailabilityAdapter(
      {} as never,
      { findOne } as never,
      {} as never,
    );
    expect(adapter.readFeeRate()).toBe(answer);
    expect(findOne).toHaveBeenCalledWith();
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
