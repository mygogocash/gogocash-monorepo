import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  SEA_ADMIN_REGION,
  resolveAccessFromUser,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { MongoBrandNameLookupAdapter } from './brand-name-lookup.mongo.adapter';
import { MongoOfferBrowseReadAdapter } from './offer-browse-read.mongo.adapter';
import { MongoOfferCouponReadAdapter } from './offer-coupon-read.mongo.adapter';
import { MongoOfferCouponWriteAdapter } from './offer-coupon-write.mongo.adapter';
import { MongoOfferCreateAdapter } from './offer-create.mongo.adapter';
import { OfferService } from './offer.service';

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

const VN_OFFER_ID = '507f1f77bcf86cd799439011';

function makeOfferService(
  over: {
    offerModel?: Record<string, unknown>;
    couponModel?: Record<string, unknown>;
    categoryIntegrity?: Record<string, unknown>;
  } = {},
) {
  const service = new OfferService(
    (over.offerModel ?? {}) as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    (over.couponModel ?? {}) as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { upload: jest.fn() } as never,
    (over.categoryIntegrity ?? {
      withNormalWrite: async ({ legacy }: { legacy: () => Promise<unknown> }) =>
        legacy(),
    }) as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  // The stand-in model sits under the real adapter, so what these tests see of
  // each read and write is what the adapter sends (#6463 Parts 10, 13, 15 and
  // 16). No stand-in here opens a transaction, so the transaction port has no
  // connection.
  Object.assign(service, {
    browseRead: new MongoOfferBrowseReadAdapter(
      (over.offerModel ?? {}) as never,
    ),
    couponRead: new MongoOfferCouponReadAdapter(
      (over.couponModel ?? {}) as never,
      (over.offerModel ?? {}) as never,
    ),
    couponWrites: new MongoOfferCouponWriteAdapter(
      (over.couponModel ?? {}) as never,
      (over.offerModel ?? {}) as never,
    ),
    transactions: new MongoTransactionAdapter({} as never),
    brandNames: new MongoBrandNameLookupAdapter({} as never),
    offerCreate: new MongoOfferCreateAdapter((over.offerModel ?? {}) as never),
  });
  return service;
}

describe('OfferService geo scope', () => {
  it('returns an empty admin page when the requested market is outside countrySet', async () => {
    const offerModel = {
      find: jest.fn(),
    };
    const service = makeOfferService({ offerModel });

    await expect(
      service.findAll(1, 20, '', '', undefined, true, {
        market: 'VN',
        countrySet: TH_ACCESS.countrySet,
      }),
    ).resolves.toEqual({
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 0,
      data: [],
    });
    expect(offerModel.find).not.toHaveBeenCalled();
  });

  it('blocks reading a VN offer with a Thailand country token', async () => {
    const service = makeOfferService({
      offerModel: {
        findById: jest.fn().mockReturnValue({
          lean: jest.fn().mockResolvedValue({
            _id: VN_OFFER_ID,
            countries: 'Vietnam',
            countries_iso: ['VN'],
          }),
        }),
      },
    });

    await expect(service.findOneAdmin(VN_OFFER_ID, TH_ACCESS)).rejects.toThrow(
      ADMIN_GEO_OUT_OF_SCOPE,
    );
  });

  it('defaults a country-team create to their assigned country', async () => {
    // The legacy create answers a document; the adapter answers its row.
    const create = jest
      .fn()
      .mockImplementation((doc: { countries: string }) =>
        Promise.resolve({ toObject: () => ({ _id: 'offer-vn', ...doc }) }),
      );
    const service = makeOfferService({
      offerModel: { create },
    });

    const created = await service.createAdminOffer(
      {
        brand_name: 'Shopee VN',
        affiliate_tracking_link: 'https://track.example/shopee-vn',
      },
      {},
      VN_ACCESS,
    );

    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]).toEqual([
      expect.objectContaining({
        countries: 'Vietnam',
        countries_iso: ['VN'],
      }),
    ]);
    expect(created).toEqual(
      expect.objectContaining({
        countries: 'Vietnam',
        countries_iso: ['VN'],
      }),
    );
  });

  it('blocks a country team from creating a worldwide offer', async () => {
    const service = makeOfferService();

    await expect(
      service.createAdminOffer(
        {
          brand_name: 'Global Shop',
          affiliate_tracking_link: 'https://track.example/global',
          is_global: true,
        },
        {},
        TH_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('returns an empty coupon page when no in-scope offers match', async () => {
    const offerModel = {
      distinct: jest.fn().mockResolvedValue([]),
    };
    const couponModel = {
      find: jest.fn(),
    };
    const service = makeOfferService({ offerModel, couponModel });

    await expect(service.getCoupon(1, 25, '', TH_ACCESS)).resolves.toEqual({
      page: 1,
      limit: 25,
      total: 0,
      totalPages: 0,
      data: [],
    });
    expect(couponModel.find).not.toHaveBeenCalled();
  });

  // #5645 review, L2: an admin with no country lists no coupon.
  it('returns an empty coupon page for an admin with no country', async () => {
    const offerModel = {
      distinct: jest.fn().mockResolvedValue([]),
    };
    const couponModel = {
      find: jest.fn(),
      countDocuments: jest.fn(),
    };
    const service = makeOfferService({ offerModel, couponModel });

    await expect(
      service.getCoupon(1, 25, '', {
        scope: { kind: 'region', regionIds: ['gone'] },
        countrySet: [],
      }),
    ).resolves.toEqual({
      page: 1,
      limit: 25,
      total: 0,
      totalPages: 0,
      data: [],
    });
    expect(couponModel.find).not.toHaveBeenCalled();
    expect(couponModel.countDocuments).not.toHaveBeenCalled();
  });

  it('blocks a Thailand token from writing a Vietnam coupon', async () => {
    const service = makeOfferService({
      offerModel: {
        findById: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnValue({
            lean: jest.fn().mockReturnValue({
              exec: jest.fn().mockResolvedValue({
                _id: VN_OFFER_ID,
                countries_iso: ['VN'],
              }),
            }),
          }),
        }),
      },
    });

    await expect(
      service.updateCoupon(
        {
          name: 'VN10',
          code: 'VN10',
          offer_id: VN_OFFER_ID,
        } as never,
        TH_ACCESS,
        { id: '65f0c0ffee1234567890abce', label: 'th-ops' },
      ),
    ).rejects.toThrow(ADMIN_GEO_OUT_OF_SCOPE);
  });
});

/*
 * #5438 slice 3 (review round 3, L4): the admin read sends a held partner
 * currency only while PROGRAM_CAP_CURRENCY_GUARD_ENABLED is 1, so the page
 * never offers an accept the route refuses.
 */
describe('OfferService.findOneAdmin and a held partner currency (#5438)', () => {
  const GUARD = 'PROGRAM_CAP_CURRENCY_GUARD_ENABLED';
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env[GUARD];
  });
  afterEach(() => {
    if (previous === undefined) delete process.env[GUARD];
    else process.env[GUARD] = previous;
  });

  function serviceWith(record: Record<string, unknown>) {
    const query = (value: unknown) => ({
      lean: jest.fn().mockResolvedValue(value),
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
    });
    return makeOfferService({
      offerModel: {
        findById: jest.fn().mockReturnValue(query(record)),
        find: jest.fn().mockReturnValue(query([])),
      },
    });
  }
  const held = {
    _id: VN_OFFER_ID,
    countries_iso: ['TH'],
    currency: 'THB',
    max_cap: 500,
    partner_currency_held: { currency: 'VND', kept: 'THB', since: '' },
  };

  it('sends the record at 1', async () => {
    process.env[GUARD] = '1';
    await expect(
      serviceWith(held).findOneAdmin(VN_OFFER_ID, TH_ACCESS),
    ).resolves.toMatchObject({
      partner_currency_held: { currency: 'VND', kept: 'THB' },
    });
  });

  it.each([undefined, 'dry-run'])(
    'drops it with the switch %p',
    async (value) => {
      if (value === undefined) delete process.env[GUARD];
      else process.env[GUARD] = value;
      const shown = await serviceWith(held).findOneAdmin(
        VN_OFFER_ID,
        TH_ACCESS,
      );
      expect(shown).not.toHaveProperty('partner_currency_held');
      expect(shown).toMatchObject({ max_cap: 500 });
    },
  );
});

/*
 * #5645 review, L1: an admin whose regions resolve to no countries holds no
 * market, so it reads no worldwide offer either. The scope comes from the
 * real resolver over stored regions; head office, a region with countries
 * and a country team still read a worldwide offer.
 */
describe('OfferService.findOneAdmin by a region with no countries (#5645)', () => {
  const regions = [
    SEA_ADMIN_REGION,
    { slug: 'retired', label: 'Retired', countryCodes: [] },
  ];
  const regionLead = (regionIds: string[]) =>
    resolveAccessFromUser({ scope: { kind: 'region', regionIds } }, regions);

  function serviceWith(record: Record<string, unknown>) {
    const query = (value: unknown) => ({
      lean: jest.fn().mockResolvedValue(value),
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue([]),
      }),
    });
    return makeOfferService({
      offerModel: {
        findById: jest.fn().mockReturnValue(query(record)),
        find: jest.fn().mockReturnValue(query([])),
      },
    });
  }
  const worldwide = {
    _id: VN_OFFER_ID,
    countries: 'International',
    countries_iso: ['INTERNATIONAL'],
  };

  it.each([
    ['an empty region', ['retired']],
    ['an unknown region slug', ['gone']],
  ])(
    '%s is refused a worldwide offer with the out-of-scope 403',
    async (_who, regionIds) => {
      await expect(
        serviceWith(worldwide).findOneAdmin(VN_OFFER_ID, regionLead(regionIds)),
      ).rejects.toThrow(new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE));
    },
  );

  it.each([
    ['head office', HQ_ACCESS],
    ['a region with countries', regionLead(['sea'])],
    ['a country team', TH_ACCESS],
  ])('%s still reads a worldwide offer', async (_who, access) => {
    await expect(
      serviceWith(worldwide).findOneAdmin(VN_OFFER_ID, access),
    ).resolves.toMatchObject({ _id: VN_OFFER_ID });
  });
});
