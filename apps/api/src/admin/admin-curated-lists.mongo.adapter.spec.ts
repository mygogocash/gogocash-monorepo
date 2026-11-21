import mongoose, { Types } from 'mongoose';

import type { NormalizedLandingRail } from 'src/offer/landing-rail.contract';
import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import { MongoAdminCuratedListsAdapter } from './admin-curated-lists.mongo.adapter';
import type { AdminCuratedListsPort } from './admin-curated-lists.port';

/**
 * #6402 Part 27b: each call `MongoAdminCuratedListsAdapter` sends, exactly as
 * `AdminService` sent it before the move. The model stand-ins log every call
 * with its arguments and the query methods run on it (`then` for a query that
 * is awaited as it is). The arguments are compared as JSON text, which pins
 * the key order of every filter, update and option (the object-row recordings
 * compare parsed JSON and cannot see it; the recorded wire texts can, but
 * skip in CI).
 */
type Call = { model: string; method: string; args: unknown[]; ran: string[] };

function standIns(answer: () => Promise<unknown> = async () => []) {
  const calls: Call[] = [];
  const model = (name: string) => {
    const log = (method: string, args: unknown[]) => {
      const call: Call = { model: name, method, args, ran: [] };
      calls.push(call);
      const query = {
        lean: () => {
          call.ran.push('lean');
          return query;
        },
        select: (fields: string) => {
          call.ran.push(`select:${fields}`);
          return query;
        },
        exec: () => {
          call.ran.push('exec');
          return answer();
        },
        then: (
          onFulfilled?: (value: unknown) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => {
          call.ran.push('then');
          return answer().then(onFulfilled, onRejected);
        },
      };
      return query;
    };
    return {
      find: (...args: unknown[]) => log('find', args),
      deleteMany: (...args: unknown[]) => log('deleteMany', args),
      updateOne: (...args: unknown[]) => log('updateOne', args),
    };
  };
  const adapter = new MongoAdminCuratedListsAdapter(
    model('LandingRailConfig') as never,
    model('Offer') as never,
  );
  return { adapter, calls };
}

const ID_A = '6427f9000000000000000001';
const ID_B = '6427f9000000000000000002';
const RAIL: NormalizedLandingRail = {
  railId: 'trending',
  title: 'Trending',
  emoji: 'T',
  link: '/brand',
  cardVariant: 'brandLogoBadge',
  position: 2,
  enabled: true,
  brands: [{ offerId: ID_A, cashback: '' }],
  brandsDesktop: [{ offerId: ID_A, cashback: '' }],
  brandsMobile: [{ offerId: ID_B, cashback: '' }],
};
/** The `$set` the service built, key for key. */
const SET_TEXT =
  '"railId":"trending","title":"Trending","emoji":"T","link":"/brand","cardVariant":"brandLogoBadge","position":2,"enabled":true,' +
  `"brands":[{"offerId":"${ID_A}","cashback":""}],"brandsDesktop":[{"offerId":"${ID_A}","cashback":""}],"brandsMobile":[{"offerId":"${ID_B}","cashback":""}]`;

const asText = (value: unknown) => JSON.stringify(value);

describe('MongoAdminCuratedListsAdapter sends the calls the admin service sent (#6402 Part 27b)', () => {
  const cases: Array<
    [string, (port: AdminCuratedListsPort) => Promise<unknown>, Call]
  > = [
    [
      'landingRails, every market: find with no argument at all, lean',
      (p) => p.landingRails({ by: 'every-market' }),
      {
        model: 'LandingRailConfig',
        method: 'find',
        args: [],
        ran: ['lean', 'exec'],
      },
    ],
    [
      'landingRails, one market: find by market, lean',
      (p) => p.landingRails({ by: 'market', market: 'VN' }),
      {
        model: 'LandingRailConfig',
        method: 'find',
        args: [{ market: 'VN' }],
        ran: ['lean', 'exec'],
      },
    ],
    [
      'removeLandingRailsExcept, every market: the rail ids not kept',
      (p) =>
        p.removeLandingRailsExcept({ by: 'every-market' }, [
          'b-rail',
          'a-rail',
        ]),
      {
        model: 'LandingRailConfig',
        method: 'deleteMany',
        args: [{ railId: { $nin: ['b-rail', 'a-rail'] } }],
        ran: ['exec'],
      },
    ],
    [
      'removeLandingRailsExcept, one market: the market first, then the ids not kept',
      (p) =>
        p.removeLandingRailsExcept({ by: 'market', market: 'TH' }, ['a-rail']),
      {
        model: 'LandingRailConfig',
        method: 'deleteMany',
        args: [{ market: 'TH', railId: { $nin: ['a-rail'] } }],
        ran: ['exec'],
      },
    ],
    [
      'removeLandingRailsExcept, an empty keep list',
      (p) => p.removeLandingRailsExcept({ by: 'market', market: 'TH' }, []),
      {
        model: 'LandingRailConfig',
        method: 'deleteMany',
        args: [{ market: 'TH', railId: { $nin: [] } }],
        ran: ['exec'],
      },
    ],
    [
      'railOffers: find by id, hydrated, no select',
      (p) => p.railOffers([ID_B, ID_A]),
      {
        model: 'Offer',
        method: 'find',
        args: [{ _id: { $in: [ID_B, ID_A] } }],
        ran: ['exec'],
      },
    ],
    [
      'curatableOffers: find by id, the four fields, lean',
      (p) => p.curatableOffers([ID_A, 'NOT-AN-ID']),
      {
        model: 'Offer',
        method: 'find',
        args: [{ _id: { $in: [ID_A, 'NOT-AN-ID'] } }],
        ran: [
          'select:_id disabled status countries_iso countries',
          'lean',
          'exec',
        ],
      },
    ],
  ];

  it.each(cases)('%s', async (_label, call, expected) => {
    const { adapter, calls } = standIns();
    await call(adapter);
    expect(calls).toHaveLength(1);
    expect(asText(calls[0])).toBe(asText(expected));
  });

  it('writeLandingRail, every market: updateOne by rail id, the ten fields in order and no market, upsert, awaited as it is', async () => {
    const { adapter, calls } = standIns(async () => ({ acknowledged: true }));

    await expect(
      adapter.writeLandingRail({ by: 'every-market' }, RAIL),
    ).resolves.toBe('written');

    expect(calls).toHaveLength(1);
    expect(asText(calls[0])).toBe(
      `{"model":"LandingRailConfig","method":"updateOne","args":[{"railId":"trending"},{"$set":{${SET_TEXT}}},{"upsert":true}],"ran":["then"]}`,
    );
  });

  it('writeLandingRail, one market: updateOne by rail id then market, the ten fields then the market, upsert, awaited as it is', async () => {
    const { adapter, calls } = standIns(async () => ({ acknowledged: true }));

    await expect(
      adapter.writeLandingRail({ by: 'market', market: 'VN' }, RAIL),
    ).resolves.toBe('written');

    expect(asText(calls)).toBe(
      `[{"model":"LandingRailConfig","method":"updateOne","args":[{"railId":"trending","market":"VN"},{"$set":{${SET_TEXT},"market":"VN"}},{"upsert":true}],"ran":["then"]}]`,
    );
  });

  it('hands each list over as the service built it, the same entries for brands and the desktop list', async () => {
    const { adapter, calls } = standIns(async () => ({ acknowledged: true }));
    const shared = [{ offerId: ID_A, cashback: '' }];

    await adapter.writeLandingRail(
      { by: 'every-market' },
      { ...RAIL, brands: shared, brandsDesktop: shared },
    );

    const set = (calls[0].args[1] as { $set: Record<string, unknown> }).$set;
    expect(set.brands).toBe(shared);
    expect(set.brandsDesktop).toBe(shared);
    expect(set.brandsMobile).toBe(RAIL.brandsMobile);
  });

  describe("writeLandingRail answers 'duplicate' for the error the service caught, and rethrows every other one unchanged", () => {
    const write = (reason: unknown) => {
      const { adapter } = standIns(() => Promise.reject(reason));
      return adapter.writeLandingRail({ by: 'market', market: 'TH' }, RAIL);
    };

    it.each([
      [
        'a driver error with code 11000',
        new mongoose.mongo.MongoServerError({
          message: 'E11000 duplicate key (synthetic)',
          code: 11000,
        }),
      ],
      ['any object whose code is the number 11000', { code: 11000 }],
    ])('%s answers duplicate', async (_label, reason) => {
      await expect(write(reason)).resolves.toBe('duplicate');
    });

    it.each([
      [
        'code 11001',
        Object.assign(new Error('E11001 (synthetic)'), { code: 11001 }),
      ],
      [
        'code 11000 as text',
        Object.assign(new Error('synthetic'), { code: '11000' }),
      ],
      [
        'a duplicate only inside writeErrors',
        Object.assign(new Error('bulk (synthetic)'), {
          writeErrors: [{ code: 11000 }],
        }),
      ],
      ['an error with no code', new Error('mongo down')],
      ['a rejection that is text', 'mongo down'],
      ['a rejection that is null', null],
    ])('%s is rethrown, the same value', async (_label, reason) => {
      const caught = await write(reason).then(
        () => 'resolved',
        (error: unknown) => error,
      );
      expect(caught).toBe(reason);
    });
  });

  it('rethrows a store error from every other method unchanged', async () => {
    const down = new Error('mongo down');
    const { adapter } = standIns(() => Promise.reject(down));
    for (const call of [
      () => adapter.landingRails({ by: 'every-market' }),
      () => adapter.landingRails({ by: 'market', market: 'TH' }),
      () => adapter.removeLandingRailsExcept({ by: 'every-market' }, []),
      () => adapter.railOffers([ID_A]),
      () => adapter.curatableOffers([ID_A]),
    ]) {
      await expect(call()).rejects.toBe(down);
    }
  });

  it('rejects, and does not throw at once, when a query cannot even be built', async () => {
    const broken = () => {
      throw new Error('cannot build the query');
    };
    const adapter = new MongoAdminCuratedListsAdapter(
      { find: broken, deleteMany: broken, updateOne: broken } as never,
      { find: broken } as never,
    );
    const returned: Promise<unknown>[] = [
      adapter.landingRails({ by: 'every-market' }),
      adapter.removeLandingRailsExcept({ by: 'market', market: 'TH' }, []),
      adapter.writeLandingRail({ by: 'market', market: 'TH' }, RAIL),
      adapter.railOffers([ID_A]),
      adapter.curatableOffers([ID_A]),
    ];
    for (const result of returned) expect(result).toBeInstanceOf(Promise);
    // Settled together, so a method that resolves fails this test, and
    // leaves no rejection of the others unhandled.
    const settled = await Promise.allSettled(returned);
    expect(settled).toEqual(
      returned.map(() => ({
        status: 'rejected',
        reason: new Error('cannot build the query'),
      })),
    );
  });

  describe('the rows', () => {
    it('a rail leaves as its lean row with every ObjectId as text, at any depth', async () => {
      const row = {
        _id: new Types.ObjectId(ID_A),
        railId: 'trending',
        brands: [{ offerId: new Types.ObjectId(ID_B), cashback: '' }],
        createdAt: new Date('2026-11-01T05:00:00.000Z'),
      };
      const { adapter } = standIns(async () => [row]);

      const [read] = await adapter.landingRails({ by: 'every-market' });

      expectExactPortRow(read, ['_id', 'railId', 'brands', 'createdAt']);
      expect(read).toEqual({
        _id: ID_A,
        railId: 'trending',
        brands: [{ offerId: ID_B, cashback: '' }],
        createdAt: new Date('2026-11-01T05:00:00.000Z'),
      });
    });

    it("an offer leaves as its document's toObject(), every ObjectId as text, and a row that is plain already stays as it is", async () => {
      const document = {
        _id: new Types.ObjectId(ID_A),
        brand_id: 'not read from the document',
        toObject: () => ({
          _id: new Types.ObjectId(ID_A),
          brand_id: new Types.ObjectId(ID_B),
          extra_point: 1,
        }),
      };
      const plain = { _id: 'offer-1', commission_store: 8 };
      const { adapter } = standIns(async () => [document, plain]);

      const read = await adapter.railOffers([ID_A]);

      expect(read).toEqual([
        { _id: ID_A, brand_id: ID_B, extra_point: 1 },
        { _id: 'offer-1', commission_store: 8 },
      ]);
    });

    it('a curated-list offer leaves as its lean row, its id as text', async () => {
      const { adapter } = standIns(async () => [
        { _id: new Types.ObjectId(ID_A), disabled: true },
      ]);

      await expect(adapter.curatableOffers([ID_A])).resolves.toEqual([
        { _id: ID_A, disabled: true },
      ]);
    });
  });
});
