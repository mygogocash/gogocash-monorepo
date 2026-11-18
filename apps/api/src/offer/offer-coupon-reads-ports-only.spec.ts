import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';

import type { OfferCatalogueReadPort } from './offer-catalogue-read.port';
import { OfferCouponReadPort } from './offer-coupon-read.port';
import { OfferService } from './offer.service';

/**
 * #6463 Part 13: the coupon reads that open no transaction go through
 * `OfferCouponReadPort` and `BrandNameLookupPort` and through nothing else.
 * The service here holds no coupon model, no offer model and no brand model, so
 * a call that skipped its port fails on the missing model (a bypass that sent
 * the same query and answered the same JSON could not be told apart by any
 * recording).
 */
const OFFER = new Types.ObjectId('64d000000000000000000011');
const BRAND = new Types.ObjectId('64d000000000000000000021');
const hex = (id: Types.ObjectId) => id.toHexString();
const NOW = new Date('2026-11-15T05:00:00.000Z');

type CouponPortStub = { [Method in keyof OfferCouponReadPort]: jest.Mock };

function couponPort(overrides: Partial<CouponPortStub> = {}): CouponPortStub {
  return {
    findOfferIdsInCountrySet: jest.fn().mockResolvedValue([hex(OFFER)]),
    listCoupons: jest.fn().mockResolvedValue([]),
    countCoupons: jest.fn().mockResolvedValue(0),
    findPublicCouponsOfOffer: jest.fn().mockResolvedValue([]),
    findPublicCoupons: jest.fn().mockResolvedValue([]),
    findLiveCouponsOfOffers: jest.fn().mockResolvedValue([]),
    ...overrides,
  };
}

function brandPort(names: Array<[string, string]> = []) {
  return {
    findEnabledBrandNames: jest
      .fn()
      .mockResolvedValue(names.map(([id, brand_name]) => ({ id, brand_name }))),
  };
}

function serviceOver(
  coupons: CouponPortStub,
  brands = brandPort(),
  catalogue: Partial<Record<keyof OfferCatalogueReadPort, jest.Mock>> = {},
) {
  const service = Object.create(OfferService.prototype) as OfferService;
  Object.assign(service, {
    couponRead: coupons,
    brandNames: brands,
    catalogueRead: catalogue,
  });
  return service;
}

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const live = (extra: Record<string, unknown> = {}) => ({
  _id: 'coupon-1',
  name: 'Live coupon',
  code: 'GRAB1',
  code_enabled: true,
  start_date: '2026-11-01',
  end_date: '2026-12-31',
  quantity: 0,
  quantity_used: 0,
  disabled: false,
  ...extra,
});

describe('OfferService coupon reads on the ports alone (#6463 Part 13)', () => {
  describe('getCoupon', () => {
    it('reads the page and the count with one query, the skip from the page and the limit as given', async () => {
      const port = couponPort({
        listCoupons: jest.fn().mockResolvedValue([{ _id: 'row-1' }]),
        countCoupons: jest.fn().mockResolvedValue(7),
      });

      const result = await serviceOver(port).getCoupon(3, 2, 'Alpha');

      expect(port.listCoupons).toHaveBeenCalledWith(
        { search: 'Alpha' },
        { skip: 4, limit: 2 },
      );
      expect(port.countCoupons).toHaveBeenCalledWith({ search: 'Alpha' });
      expect(result).toEqual({
        page: 3,
        limit: 2,
        total: 7,
        totalPages: 4,
        data: [{ _id: 'row-1' }],
      });
    });

    it('reads no country scope for a head office admin, and sends no offer list', async () => {
      const port = couponPort();

      await serviceOver(port).getCoupon(1, 10, 'x', HQ_ACCESS);

      expect(port.findOfferIdsInCountrySet).not.toHaveBeenCalled();
      expect(port.listCoupons.mock.calls[0][0]).not.toHaveProperty('offerIds');
    });

    it('sends the search as typed, spaces included', async () => {
      const port = couponPort();

      await serviceOver(port).getCoupon(1, 10, ' Alpha ');

      expect(port.listCoupons.mock.calls[0][0]).toEqual({ search: ' Alpha ' });
      expect(port.countCoupons).toHaveBeenCalledWith({ search: ' Alpha ' });
    });

    it.each(['', '   ', '\t \n'])(
      'sends no search for a blank one (%j)',
      async (search) => {
        const port = couponPort();

        await serviceOver(port).getCoupon(1, 10, search);

        expect(port.listCoupons.mock.calls[0][0]).toEqual({});
        expect(port.countCoupons).toHaveBeenCalledWith({});
      },
    );

    it('reads the offers of a country scope first and sends them with the search', async () => {
      const port = couponPort({
        findOfferIdsInCountrySet: jest
          .fn()
          .mockResolvedValue([hex(OFFER), 'second']),
      });

      await serviceOver(port).getCoupon(1, 10, 'a', TH_ACCESS);

      expect(port.findOfferIdsInCountrySet).toHaveBeenCalledWith(['TH']);
      expect(port.listCoupons).toHaveBeenCalledWith(
        { offerIds: [hex(OFFER), 'second'], search: 'a' },
        { skip: 0, limit: 10 },
      );
      expect(port.countCoupons).toHaveBeenCalledWith({
        offerIds: [hex(OFFER), 'second'],
        search: 'a',
      });
      expect(
        port.findOfferIdsInCountrySet.mock.invocationCallOrder[0],
      ).toBeLessThan(port.listCoupons.mock.invocationCallOrder[0]);
    });

    it('answers an empty page and reads no coupon when no offer is in scope', async () => {
      const port = couponPort({
        findOfferIdsInCountrySet: jest.fn().mockResolvedValue([]),
      });

      await expect(
        serviceOver(port).getCoupon(2, 25, '', TH_ACCESS),
      ).resolves.toEqual({
        page: 2,
        limit: 25,
        total: 0,
        totalPages: 0,
        data: [],
      });
      expect(port.listCoupons).not.toHaveBeenCalled();
      expect(port.countCoupons).not.toHaveBeenCalled();
    });

    it('reads the scope of an admin with no country as an empty set', async () => {
      const port = couponPort({
        findOfferIdsInCountrySet: jest.fn().mockResolvedValue([]),
      });

      await serviceOver(port).getCoupon(1, 10, '', {
        scope: { kind: 'region', regionIds: ['gone'] },
        countrySet: [],
      });

      expect(port.findOfferIdsInCountrySet).toHaveBeenCalledWith([]);
    });

    it('fails on a missing search before any coupon read for a head office admin', async () => {
      const port = couponPort();

      await expect(
        serviceOver(port).getCoupon(
          1,
          10,
          undefined as unknown as string,
          HQ_ACCESS,
        ),
      ).rejects.toBeInstanceOf(TypeError);
      expect(port.findOfferIdsInCountrySet).not.toHaveBeenCalled();
      expect(port.listCoupons).not.toHaveBeenCalled();
    });

    it('fails on a missing search after the scope read for a country admin, as it always did', async () => {
      const port = couponPort();

      await expect(
        serviceOver(port).getCoupon(
          1,
          10,
          undefined as unknown as string,
          TH_ACCESS,
        ),
      ).rejects.toBeInstanceOf(TypeError);
      expect(port.findOfferIdsInCountrySet).toHaveBeenCalledTimes(1);
      expect(port.listCoupons).not.toHaveBeenCalled();
    });

    it('divides the count by the limit, and a limit of 0 has no end', async () => {
      const port = couponPort({
        countCoupons: jest.fn().mockResolvedValue(7),
      });

      expect((await serviceOver(port).getCoupon(1, 3, '')).totalPages).toBe(3);
      expect((await serviceOver(port).getCoupon(1, 0, '')).totalPages).toBe(
        Infinity,
      );
    });

    it('passes the skip through as the page says, whatever it is: page 0 is a negative skip', async () => {
      const port = couponPort();

      await serviceOver(port).getCoupon(0, 10, '');

      expect(port.listCoupons.mock.calls[0][1]).toEqual({
        skip: -10,
        limit: 10,
      });
    });

    it('reads the count only after the list, and not at all when the list fails', async () => {
      const failing = couponPort({
        listCoupons: jest.fn().mockRejectedValue(new Error('down')),
      });

      await expect(serviceOver(failing).getCoupon(1, 10, '')).rejects.toThrow(
        'down',
      );
      expect(failing.countCoupons).not.toHaveBeenCalled();
    });

    it('fails when the scope read fails, and reads no coupon', async () => {
      const port = couponPort({
        findOfferIdsInCountrySet: jest
          .fn()
          .mockRejectedValue(new Error('down')),
      });

      await expect(
        serviceOver(port).getCoupon(1, 10, '', TH_ACCESS),
      ).rejects.toThrow('down');
      expect(port.listCoupons).not.toHaveBeenCalled();
    });
  });

  describe('getCouponId', () => {
    it('refuses an id that is not an id before any read', async () => {
      const port = couponPort();

      await expect(
        serviceOver(port).getCouponId('not-an-object-id'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(port.findPublicCouponsOfOffer).not.toHaveBeenCalled();
    });

    it("reads the shop's coupons by its hex id and answers the eligible ones through the public projection", async () => {
      const port = couponPort({
        findPublicCouponsOfOffer: jest
          .fn()
          .mockResolvedValue([
            live({ _id: 'shown', description: 'Shown' }),
            live({ _id: 'disabled', disabled: true }),
            live({ _id: 'expired', end_date: '2026-11-01' }),
            live({ _id: 'used-up', quantity: 5, quantity_used: 5 }),
          ]),
      });

      const result = await serviceOver(port).getCouponId(hex(OFFER), NOW);

      expect(port.findPublicCouponsOfOffer).toHaveBeenCalledWith(hex(OFFER));
      expect(result.map((coupon) => coupon._id)).toEqual(['shown']);
      expect(result[0]).not.toHaveProperty('disabled');
      expect(result[0]).toHaveProperty('remaining_quantity', null);
    });

    it('names the shop by its enabled brand through the brand port, reading the brands once', async () => {
      const brands = brandPort([[hex(BRAND), 'Recorded Brand']]);
      const port = couponPort({
        findPublicCouponsOfOffer: jest.fn().mockResolvedValue([
          live({
            _id: 'branded',
            offer_id: {
              _id: hex(OFFER),
              offer_name: 'Shop - CPS',
              brand_id: hex(BRAND),
            },
          }),
          live({
            _id: 'plain',
            offer_id: { _id: hex(OFFER), offer_name: 'Adidas MY - CPS' },
          }),
        ]),
      });

      const [branded, plain] = await serviceOver(port, brands).getCouponId(
        hex(OFFER),
        NOW,
      );

      expect(brands.findEnabledBrandNames).toHaveBeenCalledTimes(1);
      expect(brands.findEnabledBrandNames).toHaveBeenCalledWith([hex(BRAND)]);
      expect(branded.offer_id.offer_name_display).toBe('Recorded Brand');
      expect(plain.offer_id.offer_name_display).toBe('Adidas');
    });

    it('asks the brand port for the brands in the order the offers name them, each once', async () => {
      const second = new Types.ObjectId('64d000000000000000000022');
      const brands = brandPort();
      const port = couponPort({
        findPublicCouponsOfOffer: jest.fn().mockResolvedValue([
          live({
            _id: 'a',
            offer_id: { _id: 'o1', offer_name: 'S1', brand_id: hex(second) },
          }),
          live({
            _id: 'b',
            offer_id: { _id: 'o2', offer_name: 'S2', brand_id: hex(BRAND) },
          }),
          live({
            _id: 'c',
            offer_id: { _id: 'o3', offer_name: 'S3', brand_id: hex(second) },
          }),
        ]),
      });

      await serviceOver(port, brands).getCouponId(hex(OFFER), NOW);

      expect(brands.findEnabledBrandNames).toHaveBeenCalledWith([
        hex(second),
        hex(BRAND),
      ]);
    });

    it('reads no brand for coupons whose offers link none', async () => {
      const brands = brandPort();
      const port = couponPort({
        findPublicCouponsOfOffer: jest
          .fn()
          .mockResolvedValue([
            live({ offer_id: { _id: hex(OFFER), offer_name: 'Shop' } }),
            live({ _id: 'no-offer', offer_id: null }),
          ]),
      });

      await serviceOver(port, brands).getCouponId(hex(OFFER), NOW);

      expect(brands.findEnabledBrandNames).not.toHaveBeenCalled();
    });

    it('fails when the brand lookup fails, and answers nothing', async () => {
      const brands = {
        findEnabledBrandNames: jest.fn().mockRejectedValue(new Error('down')),
      };
      const port = couponPort({
        findPublicCouponsOfOffer: jest.fn().mockResolvedValue([
          live({
            offer_id: {
              _id: hex(OFFER),
              offer_name: 'S',
              brand_id: hex(BRAND),
            },
          }),
        ]),
      });

      await expect(
        serviceOver(
          port,
          brands as unknown as ReturnType<typeof brandPort>,
        ).getCouponId(hex(OFFER), NOW),
      ).rejects.toThrow('down');
    });
  });

  describe('getPublicCoupons', () => {
    it('reads the browse once, capped at 200 before the eligibility rule', async () => {
      const port = couponPort({
        findPublicCoupons: jest
          .fn()
          .mockResolvedValue([
            live({ _id: 'a' }),
            live({ _id: 'b', disabled: true }),
          ]),
      });

      const result = await serviceOver(port).getPublicCoupons(NOW);

      expect(port.findPublicCoupons).toHaveBeenCalledTimes(1);
      expect(port.findPublicCoupons).toHaveBeenCalledWith(200);
      expect(result.map((coupon) => coupon._id)).toEqual(['a']);
    });

    it('names each shop through the brand port with one lookup for the whole list', async () => {
      const brands = brandPort([[hex(BRAND), 'Recorded Brand']]);
      const port = couponPort({
        findPublicCoupons: jest.fn().mockResolvedValue([
          live({
            _id: 'a',
            offer_id: { _id: 'o1', offer_name: 'S1', brand_id: hex(BRAND) },
          }),
          live({
            _id: 'b',
            offer_id: { _id: 'o2', offer_name: 'S2', brand_id: hex(BRAND) },
          }),
        ]),
      });

      const result = await serviceOver(port, brands).getPublicCoupons(NOW);

      expect(brands.findEnabledBrandNames).toHaveBeenCalledTimes(1);
      expect(
        result.map((coupon) => coupon.offer_id.offer_name_display),
      ).toEqual(['Recorded Brand', 'Recorded Brand']);
    });
  });

  describe('the live coupons the brand card tags read', () => {
    const SAVED = process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
    beforeEach(() => {
      jest.useFakeTimers({ now: NOW });
    });
    afterEach(() => {
      jest.useRealTimers();
      if (SAVED === undefined) delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
      else process.env.AUTO_BRAND_CARD_TAGS_ENABLED = SAVED;
    });

    const extraOffers = [
      { _id: hex(OFFER), offer_name: 'Alpha' },
      {
        _id: hex(new Types.ObjectId('64d000000000000000000012')),
        offer_name: 'B',
      },
    ];
    const catalogue = () => ({
      findExtraStoreOffers: jest.fn().mockResolvedValue(extraOffers),
    });
    const tags = (result: Array<Record<string, any>>) =>
      result.map((offer) => offer.offer_display_tags.grab_coupon_tag);

    it('reads the coupons of the offers it shows with one call, ids as hex in the order of the offers, and tags the offer with a live coupon that has a code', async () => {
      process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '1';
      const port = couponPort({
        findLiveCouponsOfOffers: jest
          .fn()
          .mockResolvedValue([live({ offer_id: hex(OFFER) })]),
      });

      const result = await serviceOver(
        port,
        brandPort(),
        catalogue(),
      ).findAllExtra();

      expect(port.findLiveCouponsOfOffers).toHaveBeenCalledTimes(1);
      expect(port.findLiveCouponsOfOffers).toHaveBeenCalledWith([
        hex(OFFER),
        '64d000000000000000000012',
      ]);
      expect(tags(result)).toEqual([true, false]);
    });

    it('does not tag an offer for a coupon that has no code, is disabled or belongs to another offer', async () => {
      process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '1';
      const port = couponPort({
        findLiveCouponsOfOffers: jest
          .fn()
          .mockResolvedValue([
            live({ offer_id: hex(OFFER), code: '' }),
            live({ offer_id: hex(OFFER), disabled: true }),
            live({ offer_id: 'another' }),
          ]),
      });

      const result = await serviceOver(
        port,
        brandPort(),
        catalogue(),
      ).findAllExtra();

      expect(tags(result)).toEqual([false, false]);
    });

    it('reads no coupon while the switch is off', async () => {
      delete process.env.AUTO_BRAND_CARD_TAGS_ENABLED;
      const port = couponPort();

      await serviceOver(port, brandPort(), catalogue()).findAllExtra();

      expect(port.findLiveCouponsOfOffers).not.toHaveBeenCalled();
    });

    it('reads no coupon when there is no offer to show', async () => {
      process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '1';
      const port = couponPort();

      await serviceOver(port, brandPort(), {
        findExtraStoreOffers: jest.fn().mockResolvedValue([]),
      }).findAllExtra();

      expect(port.findLiveCouponsOfOffers).not.toHaveBeenCalled();
    });

    it('reads no coupon when no offer on the list has an id to read by', async () => {
      process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '1';
      const port = couponPort();

      const result = await serviceOver(port, brandPort(), {
        findExtraStoreOffers: jest
          .fn()
          .mockResolvedValue([{ offer_name: 'No id' }]),
      }).findAllExtra();

      expect(port.findLiveCouponsOfOffers).not.toHaveBeenCalled();
      expect(tags(result)).toEqual([false]);
    });

    it('fails when the coupon read fails, and shows no offer', async () => {
      process.env.AUTO_BRAND_CARD_TAGS_ENABLED = '1';
      const port = couponPort({
        findLiveCouponsOfOffers: jest.fn().mockRejectedValue(new Error('down')),
      });

      await expect(
        serviceOver(port, brandPort(), catalogue()).findAllExtra(),
      ).rejects.toThrow('down');
    });
  });
});
