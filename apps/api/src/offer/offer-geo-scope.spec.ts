import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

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
  return new OfferService(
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
    const create = jest
      .fn()
      .mockImplementation((doc: { countries: string }) =>
        Promise.resolve({ _id: 'offer-vn', ...doc }),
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

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        countries: 'Vietnam',
        countries_iso: ['VN'],
      }),
    );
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
