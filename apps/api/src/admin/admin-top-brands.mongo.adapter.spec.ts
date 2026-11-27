import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import { MongoAdminTopBrandsAdapter } from './admin-top-brands.mongo.adapter';
import type {
  AdminTopBrandsPort,
  TopBrandListEntry,
} from './admin-top-brands.port';

/**
 * #6402 Part 27c: each call `MongoAdminTopBrandsAdapter` sends, exactly as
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
      findOne: (...args: unknown[]) => log('findOne', args),
      findOneAndUpdate: (...args: unknown[]) => log('findOneAndUpdate', args),
    };
  };
  const adapter = new MongoAdminTopBrandsAdapter(
    model('TopBrandConfig') as never,
    model('Offer') as never,
    model('Brand') as never,
  );
  return { adapter, calls };
}

const ID_A = '6427f9000000000000000001';
const ID_B = '6427f9000000000000000002';
const DESKTOP: TopBrandListEntry[] = [
  { offerId: ID_A, brandId: ID_B, cashback: '' },
  { offerId: ID_B, cashback: '' },
];
const MOBILE: TopBrandListEntry[] = [{ offerId: ID_B, cashback: '' }];
/** The `$set` the service built, key for key. */
const SET_TEXT =
  `"brands":[{"offerId":"${ID_A}","brandId":"${ID_B}","cashback":""},{"offerId":"${ID_B}","cashback":""}],` +
  `"brandsDesktop":[{"offerId":"${ID_A}","brandId":"${ID_B}","cashback":""},{"offerId":"${ID_B}","cashback":""}],` +
  `"brandsMobile":[{"offerId":"${ID_B}","cashback":""}]`;
/** The field list of the editor's brand read. */
const BRAND_FIELDS =
  'brand_name logo logo_asset logo_circle logo_circle_asset banner banner_asset';

const asText = (value: unknown) => JSON.stringify(value);

describe('MongoAdminTopBrandsAdapter sends the calls the admin service sent (#6402 Part 27c)', () => {
  const cases: Array<
    [string, (port: AdminTopBrandsPort) => Promise<unknown>, Call]
  > = [
    [
      'topBrandConfig, any market: findOne with no argument at all, lean',
      (p) => p.topBrandConfig({ by: 'any-market' }),
      {
        model: 'TopBrandConfig',
        method: 'findOne',
        args: [],
        ran: ['lean', 'exec'],
      },
    ],
    [
      'topBrandConfig, one market: findOne by market, lean',
      (p) => p.topBrandConfig({ by: 'market', market: 'VN' }),
      {
        model: 'TopBrandConfig',
        method: 'findOne',
        args: [{ market: 'VN' }],
        ran: ['lean', 'exec'],
      },
    ],
    [
      'listedOffers: find by id, lean, no field list',
      (p) => p.listedOffers([ID_B, ID_A]),
      {
        model: 'Offer',
        method: 'find',
        args: [{ _id: { $in: [ID_B, ID_A] } }],
        ran: ['lean', 'exec'],
      },
    ],
    [
      'listedBrands: find by id, the seven fields (brand_name first), lean, awaited as it is with no exec',
      (p) => p.listedBrands([ID_A, 'NOT-AN-ID']),
      {
        model: 'Brand',
        method: 'find',
        args: [{ _id: { $in: [ID_A, 'NOT-AN-ID'] } }],
        ran: [`select:${BRAND_FIELDS}`, 'lean', 'then'],
      },
    ],
    [
      'offerBrandLinks: find by id, the id and brand id, lean',
      (p) => p.offerBrandLinks([ID_A, ID_B]),
      {
        model: 'Offer',
        method: 'find',
        args: [{ _id: { $in: [ID_A, ID_B] } }],
        ran: ['select:_id brand_id', 'lean', 'exec'],
      },
    ],
    [
      'activityOffers: find by id, the id, name and brand id, lean',
      (p) => p.activityOffers([ID_A, ID_B]),
      {
        model: 'Offer',
        method: 'find',
        args: [{ _id: { $in: [ID_A, ID_B] } }],
        ran: ['select:_id offer_name brand_id', 'lean', 'exec'],
      },
    ],
    [
      'activityBrands: find by id, the id and name, lean',
      (p) => p.activityBrands([ID_A, ID_B]),
      {
        model: 'Brand',
        method: 'find',
        args: [{ _id: { $in: [ID_A, ID_B] } }],
        ran: ['select:_id brand_name', 'lean', 'exec'],
      },
    ],
  ];

  it.each(cases)('%s', async (_label, call, expected) => {
    const { adapter, calls } = standIns();
    await call(adapter);
    expect(calls).toHaveLength(1);
    expect(asText(calls[0])).toBe(asText(expected));
  });

  it('writeTopBrandLists, any market: findOneAndUpdate on the empty filter, the three lists in order and no market, upsert and the before-document, lean', async () => {
    const { adapter, calls } = standIns(async () => null);

    await expect(
      adapter.writeTopBrandLists({ by: 'any-market' }, DESKTOP, MOBILE),
    ).resolves.toBeNull();

    expect(calls).toHaveLength(1);
    expect(asText(calls[0])).toBe(
      `{"model":"TopBrandConfig","method":"findOneAndUpdate","args":[{},{"$set":{${SET_TEXT}}},{"upsert":true,"returnDocument":"before"}],"ran":["lean","exec"]}`,
    );
  });

  it('writeTopBrandLists, one market: findOneAndUpdate by market, the three lists then the market, upsert and the before-document, lean', async () => {
    const { adapter, calls } = standIns(async () => null);

    await adapter.writeTopBrandLists(
      { by: 'market', market: 'VN' },
      DESKTOP,
      MOBILE,
    );

    expect(asText(calls)).toBe(
      `[{"model":"TopBrandConfig","method":"findOneAndUpdate","args":[{"market":"VN"},{"$set":{${SET_TEXT},"market":"VN"}},{"upsert":true,"returnDocument":"before"}],"ran":["lean","exec"]}]`,
    );
  });

  it('hands each list over as the service built it: the very same array for brands and the desktop list, and the one legacy list for the mobile list too', async () => {
    const { adapter, calls } = standIns(async () => null);
    const shared = [{ offerId: ID_A, cashback: '' }];

    await adapter.writeTopBrandLists({ by: 'any-market' }, shared, MOBILE);
    await adapter.writeTopBrandLists({ by: 'any-market' }, shared, shared);

    const set = (call: Call) =>
      (call.args[1] as { $set: Record<string, unknown> }).$set;
    expect(set(calls[0]).brands).toBe(shared);
    expect(set(calls[0]).brandsDesktop).toBe(shared);
    expect(set(calls[0]).brandsMobile).toBe(MOBILE);
    expect(set(calls[1]).brandsMobile).toBe(shared);
  });

  it('rethrows a store error from every method unchanged, and swallows none', async () => {
    const down = new Error('mongo down');
    const { adapter } = standIns(() => Promise.reject(down));
    for (const call of [
      () => adapter.topBrandConfig({ by: 'any-market' }),
      () => adapter.topBrandConfig({ by: 'market', market: 'TH' }),
      () => adapter.writeTopBrandLists({ by: 'any-market' }, DESKTOP, MOBILE),
      () =>
        adapter.writeTopBrandLists(
          { by: 'market', market: 'TH' },
          DESKTOP,
          MOBILE,
        ),
      () => adapter.listedOffers([ID_A]),
      () => adapter.listedBrands([ID_A]),
      () => adapter.offerBrandLinks([ID_A]),
      () => adapter.activityOffers([ID_A]),
      () => adapter.activityBrands([ID_A]),
    ]) {
      await expect(call()).rejects.toBe(down);
    }
  });

  it('an error code of 11000 is not caught either: a duplicate key reaches the service as the model threw it', async () => {
    const duplicate = Object.assign(new Error('E11000 (synthetic)'), {
      code: 11000,
    });
    const { adapter } = standIns(() => Promise.reject(duplicate));

    await expect(
      adapter.writeTopBrandLists({ by: 'any-market' }, DESKTOP, MOBILE),
    ).rejects.toBe(duplicate);
  });

  it('rejects, and does not throw at once, when a query cannot even be built', async () => {
    const broken = () => {
      throw new Error('cannot build the query');
    };
    const adapter = new MongoAdminTopBrandsAdapter(
      { findOne: broken, findOneAndUpdate: broken } as never,
      { find: broken } as never,
      { find: broken } as never,
    );
    const returned: Promise<unknown>[] = [
      adapter.topBrandConfig({ by: 'any-market' }),
      adapter.writeTopBrandLists(
        { by: 'market', market: 'TH' },
        DESKTOP,
        MOBILE,
      ),
      adapter.listedOffers([ID_A]),
      adapter.listedBrands([ID_A]),
      adapter.offerBrandLinks([ID_A]),
      adapter.activityOffers([ID_A]),
      adapter.activityBrands([ID_A]),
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
    it('a config leaves as its lean row with every ObjectId as text, at any depth, and a missing config as null', async () => {
      const row = {
        _id: new Types.ObjectId(ID_A),
        market: 'SG',
        brands: [{ offerId: new Types.ObjectId(ID_B), cashback: '' }],
        createdAt: new Date('2026-11-01T05:00:00.000Z'),
      };
      const { adapter } = standIns(async () => row);

      const read = await adapter.topBrandConfig({ by: 'any-market' });

      expectExactPortRow(read, ['_id', 'market', 'brands', 'createdAt']);
      expect(read).toEqual({
        _id: ID_A,
        market: 'SG',
        brands: [{ offerId: ID_B, cashback: '' }],
        createdAt: new Date('2026-11-01T05:00:00.000Z'),
      });
      for (const nothing of [null, undefined]) {
        const { adapter: empty } = standIns(async () => nothing);
        await expect(
          empty.topBrandConfig({ by: 'market', market: 'SG' }),
        ).resolves.toBeNull();
      }
    });

    it('a write answers the config it replaced as a plain row, and null when it inserted one', async () => {
      const row = { _id: new Types.ObjectId(ID_A), market: 'SG', brands: [] };
      const { adapter } = standIns(async () => row);
      await expect(
        adapter.writeTopBrandLists({ by: 'any-market' }, DESKTOP, MOBILE),
      ).resolves.toEqual({ _id: ID_A, market: 'SG', brands: [] });

      const { adapter: inserting } = standIns(async () => null);
      await expect(
        inserting.writeTopBrandLists({ by: 'any-market' }, DESKTOP, MOBILE),
      ).resolves.toBeNull();
    });

    it.each([
      ['listedOffers', (p: AdminTopBrandsPort) => p.listedOffers([ID_A])],
      ['listedBrands', (p: AdminTopBrandsPort) => p.listedBrands([ID_A])],
      ['offerBrandLinks', (p: AdminTopBrandsPort) => p.offerBrandLinks([ID_A])],
      ['activityOffers', (p: AdminTopBrandsPort) => p.activityOffers([ID_A])],
      ['activityBrands', (p: AdminTopBrandsPort) => p.activityBrands([ID_A])],
    ])(
      '%s leaves as its lean rows, every ObjectId as text at any depth, dates as dates',
      async (_method, read) => {
        const at = new Date('2026-11-01T05:00:00.000Z');
        const { adapter } = standIns(async () => [
          {
            _id: new Types.ObjectId(ID_A),
            brand_id: new Types.ObjectId(ID_B),
            nested: { deeper: [new Types.ObjectId(ID_B)] },
            createdAt: at,
          },
        ]);

        await expect(read(adapter)).resolves.toEqual([
          {
            _id: ID_A,
            brand_id: ID_B,
            nested: { deeper: [ID_B] },
            createdAt: at,
          },
        ]);
      },
    );
  });
});
