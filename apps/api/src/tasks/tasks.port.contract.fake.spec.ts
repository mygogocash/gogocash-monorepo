import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoTasksAdapter } from './tasks.mongo.adapter';
import { describeTasksPortContract } from './tasks.port.contract';

/**
 * The tasks port contract on an in-memory fake (#6401 Part 10a). CI runs this
 * file. `tasks.port.contract.mongo.spec.ts` runs the same suite on a real
 * MongoDB and skips in CI.
 *
 * The fake is of the two models the adapter takes, so the real adapter runs
 * over it. It does not cast: an ObjectId matches only an equal ObjectId and a
 * string only an equal string. It honours exactly what the adapter asks of it
 * and no more: the filter (read by the shared `mongoFilterMatches`, which
 * throws on an operator it does not know), a selection that names its keys,
 * `lean`, and an update made only of `$set`, applied to the first row that
 * matches. Rows come back in the order they were stored, as a collection with
 * no index returns them, and each read hands out copies, so a later write never
 * changes a row a caller already holds. It keeps no update stamp.
 */

const STORE_DOWN = 'database unavailable';

type Row = Record<string, unknown>;

function copyValue(value: unknown): unknown {
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Types.ObjectId) return value;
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

const copyRow = (row: Row): Row => copyValue(row) as Row;

/** The row as the store keeps it: `_id` and `user_id` are ObjectIds, not text. */
function stored(row: Row): Row {
  const copy = copyRow(row);
  if (copy._id === undefined) copy._id = new Types.ObjectId();
  for (const field of ['_id', 'user_id']) {
    if (typeof copy[field] === 'string') {
      copy[field] = new Types.ObjectId(copy[field]);
    }
  }
  return copy;
}

/** What MongoDB returns for a selection: the named keys, and `_id` unless it is 0. */
function project(row: Row, projection: unknown): Row {
  if (projection === undefined || projection === null) return row;
  if (typeof projection !== 'object') {
    throw new Error('the fake reads only an object selection');
  }
  const spec = projection as Record<string, unknown>;
  const included = Object.entries(spec)
    .filter(([, value]) => value === 1)
    .map(([key]) => key);
  if (included.length === 0) {
    throw new Error('the fake reads only a selection that names its keys');
  }
  const out: Row = {};
  if (spec._id !== 0 && '_id' in row) out._id = row._id;
  for (const key of included) {
    if (key in row) out[key] = row[key];
  }
  return out;
}

/** A promise-like that runs on `then` or `exec`, as a query does. */
function thenable(run: () => Promise<unknown>): Record<string, unknown> {
  return {
    exec: () => run(),
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => run().then(onFulfilled, onRejected),
    catch: (onRejected?: (reason: unknown) => unknown) =>
      run().catch(onRejected),
  };
}

/** A query whose `lean` returns the same query. */
function leanQuery(run: () => Promise<unknown>): Record<string, unknown> {
  const query = thenable(run);
  query.lean = () => query;
  return query;
}

/** One model over one list of rows: `find`, `findOne` and `updateOne`, and nothing else. */
function fakeModel(rows: Row[]) {
  return {
    find: (filter: Row, projection?: unknown, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no find options');
      return leanQuery(async () =>
        rows
          .filter((row) => mongoFilterMatches(row, filter))
          .map((row) => project(copyRow(row), projection)),
      );
    },
    findOne: (filter: Row, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no findOne options');
      return leanQuery(async () => {
        const found = rows.find((row) => mongoFilterMatches(row, filter));
        return found ? copyRow(found) : null;
      });
    },
    updateOne: (filter: Row, update: Row, ...rest: unknown[]) => {
      if (rest.length > 0) throw new Error('the fake reads no update options');
      const operators = Object.keys(update);
      if (operators.length !== 1 || operators[0] !== '$set') {
        throw new Error('the fake applies only an update made of $set');
      }
      return thenable(async () => {
        const found = rows.find((row) => mongoFilterMatches(row, filter));
        if (!found) return { acknowledged: true, matchedCount: 0 };
        Object.assign(found, copyValue(update.$set));
        return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
      });
    },
  };
}

/** A model whose every call fails with `error`, as a database that is down. */
function brokenModel(error: Error) {
  const down = () => leanQuery(() => Promise.reject(error));
  return { find: down, findOne: down, updateOne: down };
}

describe('MongoTasksAdapter on the fake store (CI)', () => {
  const conversions: Row[] = [];
  const transitions: Row[] = [];

  describeTasksPortContract('fake store', () => ({
    port: () =>
      new MongoTasksAdapter(
        fakeModel(conversions) as never,
        fakeModel(transitions) as never,
      ),
    reset: async () => {
      conversions.length = 0;
      transitions.length = 0;
    },
    storeConversions: async (rows) => {
      conversions.push(...rows.map(stored));
    },
    storeTransitions: async (rows) => {
      transitions.push(...rows.map(stored));
    },
    storedConversion: async (hexId) => {
      const found = conversions.find(
        (row) =>
          row._id instanceof Types.ObjectId &&
          row._id.equals(new Types.ObjectId(hexId)),
      );
      return found ? copyRow(found) : null;
    },
    idOf: (hexId) => new Types.ObjectId(hexId),
    updateStampField: null,
    brokenPort: () => {
      const error = new Error(STORE_DOWN);
      return new MongoTasksAdapter(
        brokenModel(error) as never,
        brokenModel(error) as never,
      );
    },
  }));

  describe('a store error', () => {
    const id = new Types.ObjectId('6561c0000000000000000001');
    const address = {
      source: 'involve',
      provider_account: 'th',
      provider_conversion_id: 'p-1',
    };
    it.each<[string, (adapter: MongoTasksAdapter) => Promise<unknown>]>([
      [
        'nonCanonicalApprovedConversionIds',
        (a) => a.nonCanonicalApprovedConversionIds(),
      ],
      [
        'nonCanonicalApprovedConversion',
        (a) => a.nonCanonicalApprovedConversion(id),
      ],
      [
        'keepPartnerPaidWord',
        (a) => a.keepPartnerPaidWord(id, 'paid', { partner_status: 'paid' }),
      ],
      ['conversionTransitions', (a) => a.conversionTransitions(address)],
    ])('from %s reaches the caller as it came', async (_name, call) => {
      const storeError = Object.assign(new Error('mongo down'), { code: 6 });
      const adapter = new MongoTasksAdapter(
        brokenModel(storeError) as never,
        brokenModel(storeError) as never,
      );
      await expect(call(adapter)).rejects.toBe(storeError);
    });
  });
});
