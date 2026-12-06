import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoProductAccessAdapter } from './product-access.mongo.adapter';
import {
  describeProductAccessMemberReadsContract,
  MEMBER_READ_MS_PER_ACCOUNT,
} from './product-access.port.contract';

/**
 * The product-access member reads contract, run in CI (#6396 Part 10).
 *
 * `product-access.port.contract.mongo.spec.ts` runs the same suite on a real
 * MongoDB replica set and stays the authority, but it skips in CI. Here the
 * shipped adapter runs over an in-memory `users` model that reads every
 * filter with `mongoFilterMatches` (MongoDB's rules; it throws on an operator
 * it does not know). It models only what the adapter sends:
 * - `find(filter).select(inclusion).maxTimeMS(ms).lean()`, rows as stored,
 *   with the projection applied and `_id` kept;
 * - `countDocuments(filter, { maxTimeMS })`;
 * - `exists(filter)`, `{ _id }` or null;
 * - `aggregate([{ $match }, { $group: { _id: '$field', count: { $sum: 1 } } }],
 *   { maxTimeMS }).exec()`, a missing field grouped under null.
 * Anything else throws, checked before any row is read.
 *
 * The slow store spends `MEMBER_READ_MS_PER_ACCOUNT` of simulated time on
 * each stored account: a read whose `maxTimeMS` is shorter fails with
 * MongoDB's MaxTimeMSExpired (code 50), and a read with no bound or a long
 * enough one answers in full. Nothing sleeps.
 *
 * The access and grant cases of the port (Part 2) run on MongoDB only.
 */

type Row = Record<string, unknown>;

function maxTimeExpired(): Error {
  return Object.assign(new Error('operation exceeded time limit'), {
    code: 50,
    codeName: 'MaxTimeMSExpired',
  });
}

function refuseOptions(options: unknown): number | undefined {
  if (options === undefined) return undefined;
  const keys = Object.keys(options as Row);
  if (keys.some((key) => key !== 'maxTimeMS')) {
    throw new Error(`fake users: unexpected options ${keys.join(', ')}`);
  }
  return (options as { maxTimeMS?: number }).maxTimeMS;
}

function project(row: Row, projection: Row | undefined): Row {
  if (!projection) return { ...row };
  const kept: Row = { _id: row._id };
  for (const field of Object.keys(projection)) {
    if (field in row) kept[field] = row[field];
  }
  return kept;
}

class FakeUserModel {
  readonly rows: Row[] = [];

  constructor(private readonly msPerAccount = 0) {}

  private run<T>(bound: number | undefined, answer: () => T): Promise<T> {
    const storeMs = this.rows.length * this.msPerAccount;
    if (bound !== undefined && bound < storeMs) {
      return Promise.reject(maxTimeExpired());
    }
    try {
      return Promise.resolve(answer());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  find(filter: Row, ...rest: unknown[]) {
    if (rest.length > 0)
      throw new Error('fake users: find takes a filter only');
    let projection: Row | undefined;
    let bound: number | undefined;
    let lean = false;
    const query = {
      select: (fields: Row) => {
        if (Object.values(fields).some((value) => value !== 1)) {
          throw new Error('fake users: select takes an inclusion only');
        }
        projection = fields;
        return query;
      },
      maxTimeMS: (ms: number) => {
        bound = ms;
        return query;
      },
      lean: () => {
        lean = true;
        return query;
      },
      then: (
        onFulfilled?: (value: Row[]) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) =>
        this.run(bound, () => {
          if (!lean) throw new Error('fake users: find answers lean only');
          return this.rows
            .filter((row) => mongoFilterMatches(row, filter))
            .map((row) => project(row, projection));
        }).then(onFulfilled, onRejected),
    };
    return query;
  }

  countDocuments(filter: Row, options?: Row): Promise<number> {
    const bound = refuseOptions(options);
    return this.run(
      bound,
      () => this.rows.filter((row) => mongoFilterMatches(row, filter)).length,
    );
  }

  exists(filter: Row, ...rest: unknown[]) {
    if (rest.length > 0) throw new Error('fake users: exists takes a filter');
    return this.run(undefined, () => {
      const found = this.rows.find((row) => mongoFilterMatches(row, filter));
      return found ? { _id: found._id } : null;
    });
  }

  aggregate(pipeline: Row[], options?: Row): { exec(): Promise<Row[]> } {
    const bound = refuseOptions(options);
    const [match, groupStage, ...rest] = pipeline;
    const spec = (groupStage?.$group ?? {}) as Row;
    const id = spec._id;
    if (
      rest.length > 0 ||
      !match?.$match ||
      typeof id !== 'string' ||
      !id.startsWith('$') ||
      Object.keys(spec).sort().join() !== '_id,count' ||
      JSON.stringify(spec.count) !== JSON.stringify({ $sum: 1 })
    ) {
      throw new Error('fake users: unexpected pipeline');
    }
    const field = id.slice(1);
    return {
      exec: () =>
        this.run(bound, () => {
          const counted = new Map<unknown, number>();
          for (const row of this.rows) {
            if (!mongoFilterMatches(row, match.$match as Row)) continue;
            const key = row[field] ?? null;
            counted.set(key, (counted.get(key) ?? 0) + 1);
          }
          return [...counted].map(([_id, count]) => ({ _id, count }));
        }),
    };
  }
}

/** A users model whose every read fails, as a database that is down. */
function brokenUserModel(): unknown {
  const down = () => Promise.reject(new Error('database unavailable'));
  const query: Row = {
    select: () => query,
    maxTimeMS: () => query,
    lean: () => query,
    then: (
      onFulfilled?: (value: unknown) => unknown,
      onRejected?: (reason: unknown) => unknown,
    ) => down().then(onFulfilled, onRejected),
  };
  return {
    find: () => query,
    countDocuments: down,
    exists: down,
    aggregate: () => ({ exec: down }),
  };
}

describe('MongoProductAccessAdapter member reads on the fake store (CI)', () => {
  let users: FakeUserModel;
  let slowUsers: FakeUserModel;

  describeProductAccessMemberReadsContract('fake store', () => ({
    port: () =>
      new MongoProductAccessAdapter({} as never, {} as never, users as never),
    reset: async () => {
      users = new FakeUserModel();
      slowUsers = new FakeUserModel(MEMBER_READ_MS_PER_ACCOUNT);
    },
    storeUser: async (row) => {
      const _id = new Types.ObjectId();
      users.rows.push({ _id, ...row });
      slowUsers.rows.push({ _id, ...row });
      return _id.toHexString();
    },
    brokenPort: () =>
      new MongoProductAccessAdapter(
        {} as never,
        {} as never,
        brokenUserModel() as never,
      ),
    slowPort: () =>
      new MongoProductAccessAdapter(
        {} as never,
        {} as never,
        slowUsers as never,
      ),
  }));
});
