import { Types } from 'mongoose';

import { INVOLVE_MINT_QUOTA_MATCH } from './involve-mint-quota.port';
import { MongoInvolveMintQuotaAdapter } from './involve-mint-quota.mongo.adapter';
import { describeInvolveMintQuotaPortContract } from './involve-mint-quota.port.contract';

type Doc = Record<string, unknown>;

describe('MongoInvolveMintQuotaAdapter contract on stand-ins (#6398 Part 3)', () => {
  let docs: Doc[];

  const matchesQuota = (row: Doc) => row.source !== 'involve_xtra_click';

  const deeplinkModel = {
    find: jest.fn((filter: Doc) => ({
      select: () => ({
        lean: () => ({
          exec: async () =>
            docs.filter(
              (row) =>
                matchesQuota(row) &&
                (!filter.createdAt ||
                  new Date(String(row.createdAt)).getTime() >=
                    (filter.createdAt as { $gte: Date }).$gte.getTime()),
            ),
        }),
      }),
    })),
    aggregate: jest.fn(async (pipeline: Doc[]) => {
      const match = pipeline[0].$match as Doc;
      const rows = docs.filter((row) => {
        for (const [key, value] of Object.entries(match)) {
          if (key === 'source' && (value as Doc).$ne) {
            if (row.source === (value as Doc).$ne) return false;
          }
        }
        return matchesQuota(row);
      });
      const byUser = new Map<string, Set<number>>();
      for (const row of rows) {
        const key = String(row.user_id);
        const set = byUser.get(key) ?? new Set<number>();
        set.add(Number(row.merchant_id));
        byUser.set(key, set);
      }
      return [...byUser.entries()].map(([id, merchants]) => ({
        _id: new Types.ObjectId(id.length === 24 ? id : undefined),
        n: merchants.size,
      }));
    }),
    distinct: jest.fn(async (_field: string, filter: Doc) => {
      const userId = String((filter.user_id as Types.ObjectId).toHexString());
      const merchants = new Set<number>();
      for (const row of docs) {
        if (
          String(row.user_id) === userId &&
          matchesQuota(row) &&
          Object.entries(INVOLVE_MINT_QUOTA_MATCH).every(([key, value]) => {
            const expected = (value as Doc).$ne;
            return row[key] !== expected;
          })
        ) {
          merchants.add(Number(row.merchant_id));
        }
      }
      return [...merchants];
    }),
  };

  describeInvolveMintQuotaPortContract('fake store', () => ({
    port: () => new MongoInvolveMintQuotaAdapter(deeplinkModel as never),
    reset: async () => {
      docs = [];
    },
    seedLinks: async (rows) => {
      docs.push(...rows);
    },
    links: async () => docs.map((row) => ({ ...row })),
  }));
});
