import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import { MongoAdminBannersAdapter } from './admin-banners.mongo.adapter';
import type { AdminBannersPort, BannerFields } from './admin-banners.port';

/**
 * #6402 Part 27: each call `MongoAdminBannersAdapter` sends, exactly as
 * `AdminService` sent it before the move. The model stand-ins log every call
 * with its arguments and the query methods run on it; a query offers only
 * `.exec()`, so an added `lean`, `select`, `sort` or a missing `.exec()`
 * fails here. The arguments are compared as JSON text, which pins the key
 * order of every filter, update and option (the object-row recordings
 * compare parsed JSON and cannot see it; the recorded wire texts can, but
 * skip in CI).
 */
type Call = { model: string; method: string; args: unknown[]; ran: string[] };

function standIns(answer: () => Promise<unknown> = async () => null) {
  const calls: Call[] = [];
  const model = (name: string) => {
    const query = (call: Call) => ({
      exec: () => {
        call.ran.push('exec');
        return answer();
      },
    });
    const log = (method: string, args: unknown[]) => {
      const call: Call = { model: name, method, args, ran: [] };
      calls.push(call);
      return query(call);
    };
    return {
      findOne: (...args: unknown[]) => log('findOne', args),
      findOneAndUpdate: (...args: unknown[]) => log('findOneAndUpdate', args),
    };
  };
  const adapter = new MongoAdminBannersAdapter(
    model('Banner') as never,
    model('SpecificPageBanner') as never,
    model('AllBrandBanner') as never,
  );
  return { adapter, calls };
}

const ID = '6427f7000000000000000001';
const FIELDS: BannerFields = {
  target: 'all-shops',
  market: 'VN',
  image_1: null,
  link_1: 'https://shop.example.invalid/one',
  link_kind_1: 'external',
  enabled_1: undefined,
};
const OPTIONS = { upsert: true, returnDocument: 'after' };

const asText = (value: unknown) => JSON.stringify(value);

describe('MongoAdminBannersAdapter sends the calls the admin service sent (#6402 Part 27)', () => {
  const reads: Array<
    [string, (port: AdminBannersPort) => Promise<unknown>, string, unknown[]]
  > = [
    [
      'homeBanner by market',
      (p) => p.homeBanner({ by: 'market', market: 'TH' }),
      'Banner',
      [{ market: 'TH' }],
    ],
    [
      'homeBanner untagged',
      (p) => p.homeBanner({ by: 'untagged' }),
      'Banner',
      [{ market: { $exists: false } }],
    ],
    [
      'homeBanner by id (its text, which Mongoose casts)',
      (p) => p.homeBanner({ by: 'id', id: ID }),
      'Banner',
      [{ _id: ID }],
    ],
    [
      'pageBanner by market',
      (p) => p.pageBanner({ by: 'market', target: 'all-shops', market: 'TH' }),
      'SpecificPageBanner',
      [{ target: 'all-shops', market: 'TH' }],
    ],
    [
      'pageBanner untagged',
      (p) => p.pageBanner({ by: 'untagged', target: 'all-brands' }),
      'SpecificPageBanner',
      [{ target: 'all-brands', market: { $exists: false } }],
    ],
    [
      'pageBanner by id',
      (p) => p.pageBanner({ by: 'id', id: ID }),
      'SpecificPageBanner',
      [{ _id: ID }],
    ],
    [
      'legacyAllBrandBanner (no argument at all)',
      (p) => p.legacyAllBrandBanner(),
      'AllBrandBanner',
      [],
    ],
  ];

  it.each(reads)(
    '%s: one hydrated findOne, run by exec',
    async (_label, call, model, args) => {
      const { adapter, calls } = standIns();
      await call(adapter);
      expect(asText(calls)).toBe(
        asText([{ model, method: 'findOne', args, ran: ['exec'] }]),
      );
    },
  );

  const writes: Array<
    [string, (port: AdminBannersPort) => Promise<unknown>, string, unknown]
  > = [
    [
      'writeHomeBanner by market',
      (p) => p.writeHomeBanner({ by: 'market', market: 'VN' }, FIELDS),
      'Banner',
      { market: 'VN' },
    ],
    [
      'writeHomeBanner untagged',
      (p) => p.writeHomeBanner({ by: 'untagged' }, FIELDS),
      'Banner',
      { market: { $exists: false } },
    ],
    [
      'writeHomeBanner by id',
      (p) => p.writeHomeBanner({ by: 'id', id: ID }, FIELDS),
      'Banner',
      { _id: ID },
    ],
    [
      'writePageBanner by market',
      (p) =>
        p.writePageBanner(
          { by: 'market', target: 'all-shops', market: 'VN' },
          FIELDS,
        ),
      'SpecificPageBanner',
      { target: 'all-shops', market: 'VN' },
    ],
    [
      'writePageBanner untagged',
      (p) => p.writePageBanner({ by: 'untagged', target: 'all-shops' }, FIELDS),
      'SpecificPageBanner',
      { target: 'all-shops', market: { $exists: false } },
    ],
    [
      'writePageBanner by id',
      (p) => p.writePageBanner({ by: 'id', id: ID }, FIELDS),
      'SpecificPageBanner',
      { _id: ID },
    ],
  ];

  it.each(writes)(
    "%s: one findOneAndUpdate of the caller's own fields, upserted, run by exec",
    async (_label, call, model, filter) => {
      const { adapter, calls } = standIns(async () => ({ _id: ID }));
      await expect(call(adapter)).resolves.toBeUndefined();
      expect(asText(calls)).toBe(
        asText([
          {
            model,
            method: 'findOneAndUpdate',
            args: [filter, { $set: FIELDS }, OPTIONS],
            ran: ['exec'],
          },
        ]),
      );
      const [, update] = calls[0].args as [unknown, { $set: unknown }];
      expect(update.$set).toBe(FIELDS);
    },
  );

  it("answers a document's toObject(), with an ObjectId id as its text", async () => {
    const id = new Types.ObjectId(ID);
    const { adapter } = standIns(async () => ({
      _id: id,
      toObject: () => ({ _id: id, market: 'TH', link_1: '' }),
    }));

    const row = await adapter.homeBanner({ by: 'market', market: 'TH' });

    expectExactPortRow(row, ['_id', 'market', 'link_1']);
    expect(row).toEqual({ _id: ID, market: 'TH', link_1: '' });
  });

  it('copies a plain answer as it is, and keeps an id that is not an ObjectId', async () => {
    const stored = { _id: 'banner-doc', link_1: 'quest', link_kind_1: 'app' };
    const { adapter } = standIns(async () => stored);

    const row = await adapter.pageBanner({ by: 'id', id: 'banner-doc' });

    expect(row).toEqual(stored);
    expect(row).not.toBe(stored);
  });

  it('answers null for no row', async () => {
    const { adapter } = standIns(async () => null);
    await expect(adapter.legacyAllBrandBanner()).resolves.toBeNull();
  });

  it.each([...reads, ...writes].map(([label, call]) => [label, call] as const))(
    '%s: a store error reaches the caller as the model threw it',
    async (_label, call) => {
      const failure = Object.assign(new Error('E11000 synthetic'), {
        code: 11000,
      });
      const { adapter } = standIns(async () => {
        throw failure;
      });
      await expect(call(adapter)).rejects.toBe(failure);
    },
  );
});
