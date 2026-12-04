import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { MongoMarketsSummaryAdapter } from './markets-summary.mongo.adapter';
import { describeMarketsSummaryPortContract } from './markets-summary.port.contract';

/**
 * The markets-summary port's shared contract, run in CI (#6396 Part 9).
 *
 * `markets-summary.port.contract.mongo.spec.ts` runs the same suite on a
 * real MongoDB replica set and stays the authority, but it skips in CI. Here
 * the real adapter runs over in-memory models. `aggregate(pipeline,
 * options).exec()` reads one `$match` (MongoDB's rules, through
 * `mongoFilterMatches`, which throws on an operator it does not know) and
 * one `$group` on a field with `{ $sum: 1 }`, a missing field under null
 * as MongoDB groups it. Any other pipeline throws.
 */

type Row = Record<string, unknown>;

class FakeCountModel {
  readonly rows: Row[] = [];

  aggregate(pipeline: Row[], _options?: Row): { exec(): Promise<Row[]> } {
    return {
      exec: async () => {
        const [match, group, ...rest] = pipeline;
        const spec = (group?.$group ?? {}) as Row;
        const id = spec._id;
        if (
          rest.length > 0 ||
          !match?.$match ||
          typeof id !== 'string' ||
          !id.startsWith('$') ||
          JSON.stringify(spec.count) !== JSON.stringify({ $sum: 1 })
        ) {
          throw new Error('fake: unexpected pipeline');
        }
        const field = id.slice(1);
        const counted = new Map<unknown, number>();
        for (const row of this.rows) {
          if (!mongoFilterMatches(row, match.$match as Row)) continue;
          const key = row[field] ?? null;
          counted.set(key, (counted.get(key) ?? 0) + 1);
        }
        return [...counted].map(([_id, count]) => ({ _id, count }));
      },
    };
  }
}

/** A model whose every call fails, as a database that is down. */
function brokenModel(): unknown {
  return {
    aggregate: () => ({
      exec: () => Promise.reject(new Error('database unavailable')),
    }),
  };
}

describe('MongoMarketsSummaryAdapter on the fake store (CI)', () => {
  let users: FakeCountModel;
  let withdraws: FakeCountModel;

  describeMarketsSummaryPortContract('fake store', () => ({
    port: () =>
      new MongoMarketsSummaryAdapter(users as never, withdraws as never),
    reset: async () => {
      users = new FakeCountModel();
      withdraws = new FakeCountModel();
    },
    storeUser: async (row) => {
      users.rows.push({ ...row });
    },
    storeWithdraw: async (row) => {
      withdraws.rows.push({ ...row });
    },
    parentId: () => new Types.ObjectId(),
    brokenPort: () =>
      new MongoMarketsSummaryAdapter(
        brokenModel() as never,
        brokenModel() as never,
      ),
  }));
});
