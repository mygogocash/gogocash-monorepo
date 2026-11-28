import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { findForbiddenEngagementFields } from '@gogocash/contracts';

import { Brand } from 'src/brand/schemas/brand.schema';
import { FlashSaleMarketLock } from './schemas/flash-sale-market-lock.schema';
import { Coupon } from 'src/offer/schemas/coupon.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import { FLASH_SALE_PORT_PROVIDER } from './flash-sale.mongo.adapter';
import { FlashSaleService } from './flash-sale.service';
import { FlashSaleCampaignRecord } from './schemas/flash-sale-campaign.schema';

const HOUR = 3_600_000;
/** 2026-10-01 12:00 Asia/Bangkok. */
const NOW = new Date('2026-10-01T05:00:00.000Z');
const ON = { FLASH_SALE_ENABLED: '1' };

const CAMPAIGN_ID = new Types.ObjectId('65a000000000000000000001');
const SHOPEE = new Types.ObjectId('64b000000000000000000001');
const LAZADA = new Types.ObjectId('64b000000000000000000002');
const AGODA = new Types.ObjectId('64b000000000000000000003');
const COUPON_A = new Types.ObjectId('64c000000000000000000001');
const COUPON_B = new Types.ObjectId('64c000000000000000000002');
const SHOPEE_BRAND = new Types.ObjectId('64d000000000000000000001');

/** A chainable Mongoose query stub that resolves to `result`. */
function query(result: unknown) {
  const q: Record<string, unknown> = {};
  for (const method of ['select', 'sort', 'limit', 'session', 'lean']) {
    q[method] = jest.fn(() => q);
  }
  q.exec = jest.fn(async () => result);
  return q;
}

function campaignDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: CAMPAIGN_ID,
    market: 'TH',
    title: '11.11 Flash Sale',
    subtitle: 'Top deals for 3 hours only',
    starts_at: new Date(NOW.getTime() - HOUR),
    ends_at: new Date(NOW.getTime() + 2 * HOUR),
    enabled: true,
    items: [
      { kind: 'offer', ref_id: AGODA, position: 2 },
      { kind: 'coupon', ref_id: COUPON_A, position: 0 },
      { kind: 'coupon', ref_id: COUPON_B, position: 1 },
    ],
    ...overrides,
  };
}

function couponDoc(
  id: Types.ObjectId,
  offerId: Types.ObjectId,
  overrides: Record<string, unknown> = {},
) {
  return {
    _id: id,
    name: `Coupon ${id.toHexString().slice(-1)}`,
    offer_id: offerId,
    discount: 10,
    discount_type: 'percent',
    start_date: '2026-09-01',
    end_date: '2026-12-31',
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    // A leaky stub: the service must never pass these through.
    code: 'LEAKME',
    ...overrides,
  };
}

function offerDoc(
  id: Types.ObjectId,
  name: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    _id: id,
    offer_name: name.toLowerCase(),
    offer_name_display: name,
    source: 'involve',
    offer_id: 1000 + name.length,
    merchant_id: 2000 + name.length,
    logo_desktop: `https://media.gogocash.co/offers/${name}.webp`,
    banner_mobile: `https://media.gogocash.co/offers/${name}-banner.webp`,
    tracking_link: `https://invol.co/aff_c?offer=${name}`,
    ...overrides,
  };
}

describe('FlashSaleService.getCurrent', () => {
  const campaignFindOne = jest.fn();
  const couponFind = jest.fn();
  const offerFind = jest.fn();
  const brandFind = jest.fn();
  let savedMediaOrigin: string | undefined;

  beforeAll(() => {
    savedMediaOrigin = process.env.R2_PUBLIC_BASE_URL;
    delete process.env.R2_PUBLIC_BASE_URL;
  });

  afterAll(() => {
    if (savedMediaOrigin === undefined) delete process.env.R2_PUBLIC_BASE_URL;
    else process.env.R2_PUBLIC_BASE_URL = savedMediaOrigin;
  });

  async function build(): Promise<FlashSaleService> {
    const moduleRef = await Test.createTestingModule({
      providers: [
        FlashSaleService,
        FLASH_SALE_PORT_PROVIDER,
        {
          provide: getModelToken(FlashSaleCampaignRecord.name),
          useValue: { findOne: campaignFindOne },
        },
        { provide: getModelToken(Coupon.name), useValue: { find: couponFind } },
        { provide: getModelToken(Offer.name), useValue: { find: offerFind } },
        { provide: getModelToken(Brand.name), useValue: { find: brandFind } },
        {
          provide: getModelToken(FlashSaleMarketLock.name),
          useValue: { updateOne: jest.fn() },
        },
      ],
    }).compile();
    return moduleRef.get(FlashSaleService);
  }

  function stubCampaign(doc: unknown) {
    const q = query(doc);
    campaignFindOne.mockReturnValue(q);
    return q;
  }

  function stubLiveCatalog() {
    couponFind.mockReturnValue(
      query([couponDoc(COUPON_A, SHOPEE), couponDoc(COUPON_B, LAZADA)]),
    );
    offerFind.mockReturnValue(
      query([
        offerDoc(SHOPEE, 'Shopee'),
        offerDoc(LAZADA, 'Lazada'),
        offerDoc(AGODA, 'Agoda'),
      ]),
    );
  }

  beforeEach(() => {
    campaignFindOne.mockReset();
    couponFind.mockReset();
    offerFind.mockReset();
    brandFind.mockReset();
    brandFind.mockReturnValue(query([]));
  });

  describe('flag off', () => {
    it.each([undefined, '0', 'true'])(
      'returns the documented none shape for FLASH_SALE_ENABLED=%j without touching the database',
      async (value) => {
        const service = await build();
        const env = value === undefined ? {} : { FLASH_SALE_ENABLED: value };

        const response = await service.getCurrent('TH', NOW, env);

        expect(response).toEqual({
          status: 'none',
          serverNow: NOW.toISOString(),
          campaign: null,
        });
        expect(campaignFindOne).not.toHaveBeenCalled();
        expect(couponFind).not.toHaveBeenCalled();
        expect(offerFind).not.toHaveBeenCalled();
      },
    );
  });

  describe('market scoping', () => {
    it.each(['Thailand', 'T', 'THA', '12', 'T H'])(
      'answers none for an unusable country %j without a query',
      async (country) => {
        const service = await build();
        const response = await service.getCurrent(country, NOW, ON);
        expect(response).toEqual({
          status: 'none',
          serverNow: NOW.toISOString(),
          campaign: null,
        });
        expect(campaignFindOne).not.toHaveBeenCalled();
      },
    );

    it('reads Thailand when the country is omitted or blank', async () => {
      const service = await build();
      stubCampaign(null);
      await service.getCurrent(undefined, NOW, ON);
      await service.getCurrent('   ', new Date(NOW.getTime() + 31_000), ON);
      expect(campaignFindOne).toHaveBeenCalledTimes(2);
      for (const [filter] of campaignFindOne.mock.calls) {
        expect(filter.market).toBe('TH');
      }
    });

    it('upper-cases the ISO-2 code and never falls back to another market', async () => {
      const service = await build();
      stubCampaign(null);
      const response = await service.getCurrent(' vn ', NOW, ON);
      expect(campaignFindOne.mock.calls[0][0].market).toBe('VN');
      expect(response.status).toBe('none');
      expect(campaignFindOne).toHaveBeenCalledTimes(1);
    });

    it('only reads enabled campaigns that have not ended and open within 12 hours', async () => {
      const service = await build();
      const q = stubCampaign(null);
      await service.getCurrent('TH', NOW, ON);

      expect(campaignFindOne).toHaveBeenCalledWith({
        market: 'TH',
        enabled: true,
        ends_at: { $gt: NOW },
        starts_at: { $lte: new Date(NOW.getTime() + 12 * HOUR) },
      });
      expect(q.sort).toHaveBeenCalledWith({ starts_at: 1, _id: 1 });
    });
  });

  describe('upcoming', () => {
    it('shows the campaign without items and resolves nothing', async () => {
      const service = await build();
      stubCampaign(
        campaignDoc({
          starts_at: new Date(NOW.getTime() + 2 * HOUR),
          ends_at: new Date(NOW.getTime() + 5 * HOUR),
        }),
      );

      const response = await service.getCurrent('TH', NOW, ON);

      expect(response).toEqual({
        status: 'upcoming',
        serverNow: NOW.toISOString(),
        campaign: {
          id: CAMPAIGN_ID.toHexString(),
          title: '11.11 Flash Sale',
          subtitle: 'Top deals for 3 hours only',
          startsAt: '2026-10-01T07:00:00.000Z',
          endsAt: '2026-10-01T10:00:00.000Z',
        },
      });
      expect(response.campaign).not.toHaveProperty('items');
      expect(couponFind).not.toHaveBeenCalled();
      expect(offerFind).not.toHaveBeenCalled();
    });

    it('is unreadable more than 12 hours before the start, even if the store returns it', async () => {
      const service = await build();
      stubCampaign(
        campaignDoc({
          starts_at: new Date(NOW.getTime() + 12 * HOUR + 1),
          ends_at: new Date(NOW.getTime() + 14 * HOUR),
        }),
      );
      const response = await service.getCurrent('TH', NOW, ON);
      expect(response.status).toBe('none');
      expect(response.campaign).toBeNull();
    });

    it('is readable exactly 12 hours before the start', async () => {
      const service = await build();
      stubCampaign(
        campaignDoc({
          starts_at: new Date(NOW.getTime() + 12 * HOUR),
          ends_at: new Date(NOW.getTime() + 14 * HOUR),
        }),
      );
      const response = await service.getCurrent('TH', NOW, ON);
      expect(response.status).toBe('upcoming');
    });

    it('sends a null subtitle when the admin left it blank', async () => {
      const service = await build();
      stubCampaign(
        campaignDoc({
          subtitle: null,
          starts_at: new Date(NOW.getTime() + HOUR),
          ends_at: new Date(NOW.getTime() + 3 * HOUR),
        }),
      );
      const response = await service.getCurrent('TH', NOW, ON);
      expect(response.campaign?.subtitle).toBeNull();
    });
  });

  describe('live', () => {
    it('lists re-checked items in admin order with server values only', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      stubLiveCatalog();

      const response = await service.getCurrent('TH', NOW, ON);

      expect(response.status).toBe('live');
      expect(response.serverNow).toBe(NOW.toISOString());
      expect(response.campaign?.startsAt).toBe('2026-10-01T04:00:00.000Z');
      expect(response.campaign?.endsAt).toBe('2026-10-01T07:00:00.000Z');
      expect(response.campaign?.items).toEqual([
        {
          kind: 'coupon',
          id: COUPON_A.toHexString(),
          brandId: SHOPEE.toHexString(),
          brandName: 'Shopee',
          logoUrl: 'https://media.gogocash.co/offers/Shopee.webp',
          imageUrl: 'https://media.gogocash.co/offers/Shopee-banner.webp',
          title: 'Coupon 1',
          value: { type: 'percent', percent: 10 },
        },
        expect.objectContaining({
          kind: 'coupon',
          id: COUPON_B.toHexString(),
          brandId: LAZADA.toHexString(),
        }),
        expect.objectContaining({
          kind: 'brand',
          id: AGODA.toHexString(),
          brandId: AGODA.toHexString(),
          brandName: 'Agoda',
          value: null,
        }),
      ]);
    });

    it("gives brand items the offer's customer cashback text and keeps it off coupons", async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      couponFind.mockReturnValue(
        query([couponDoc(COUPON_A, SHOPEE), couponDoc(COUPON_B, LAZADA)]),
      );
      offerFind.mockReturnValue(
        query([
          offerDoc(SHOPEE, 'Shopee', { commission_store: '6' }),
          offerDoc(LAZADA, 'Lazada'),
          offerDoc(AGODA, 'Agoda', { commission_store: '4.5' }),
        ]),
      );

      const response = await service.getCurrent('TH', NOW, ON);

      const items = response.campaign?.items ?? [];
      const brand = items.find((item) => item.kind === 'brand');
      expect(brand).toMatchObject({
        id: AGODA.toHexString(),
        cashbackRate: '4.5%',
        value: null,
      });
      for (const coupon of items.filter((item) => item.kind === 'coupon')) {
        expect(coupon).not.toHaveProperty('cashbackRate');
      }
      const select = offerFind.mock.results[0].value.select as jest.Mock;
      const [fields] = select.mock.calls[0] as [string];
      // #3129: the member-rate fields, never the partner's own terms.
      expect(fields.split(/\s+/)).toEqual(
        expect.arrayContaining(['commission_store', 'product_type']),
      );
      expect(fields.split(/\s+/)).not.toContain('commissions');
      expect(findForbiddenEngagementFields(response)).toEqual([]);
    });

    it('carries no tracking link, destination or voucher code anywhere in the body', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      stubLiveCatalog();

      const response = await service.getCurrent('TH', NOW, ON);

      expect(findForbiddenEngagementFields(response)).toEqual([]);
      const body = JSON.stringify(response);
      expect(body).not.toContain('LEAKME');
      expect(body).not.toContain('invol.co');
    });

    it('scopes coupons to live rows and offers to active, in-market rows', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      stubLiveCatalog();

      await service.getCurrent('TH', NOW, ON);

      const [couponFilter] = couponFind.mock.calls[0];
      expect(couponFilter).toEqual({
        _id: { $in: [COUPON_A, COUPON_B] },
        archived_at: { $exists: false },
      });
      const [offerFilter] = offerFind.mock.calls[0];
      expect(offerFilter._id.$in.map(String).sort()).toEqual(
        [SHOPEE, LAZADA, AGODA].map(String).sort(),
      );
      expect(offerFilter.disabled).toEqual({ $ne: true });
      expect(offerFilter.status).toEqual({
        $nin: ['pending_review', 'rejected'],
      });
      expect(offerFilter.partner_availability).toEqual({ $ne: 'unavailable' });
      // The shop-detail gate: every card opens /shop/{brandId}.
      expect(offerFilter.source).toEqual({ $ne: 'manual' });
      expect(offerFilter.offer_id).toEqual({ $type: 'number', $gt: 0 });
      expect(offerFilter.merchant_id).toEqual({ $type: 'number', $gt: 0 });
      expect(offerFilter.$and).toEqual([
        {
          $or: [
            { is_global: true },
            { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
          ],
        },
      ]);
    });

    it.each([
      ['disabled', { disabled: true }],
      ['expired', { end_date: '2026-09-30' }],
      ['not started', { start_date: '2026-10-02' }],
      [
        'sold out',
        { quantity: 10, quantity_used: 10, unlimited_amount_enabled: false },
      ],
      ['unlinked to a brand', { offer_id: undefined }],
    ])('drops a %s coupon', async (_label, overrides) => {
      const service = await build();
      stubCampaign(campaignDoc());
      couponFind.mockReturnValue(
        query([
          couponDoc(COUPON_A, SHOPEE, overrides),
          couponDoc(COUPON_B, LAZADA),
        ]),
      );
      offerFind.mockReturnValue(
        query([
          offerDoc(SHOPEE, 'Shopee'),
          offerDoc(LAZADA, 'Lazada'),
          offerDoc(AGODA, 'Agoda'),
        ]),
      );

      const response = await service.getCurrent('TH', NOW, ON);

      expect(response.campaign?.items?.map((item) => item.id)).toEqual([
        COUPON_B.toHexString(),
        AGODA.toHexString(),
      ]);
    });

    it('drops a coupon whose brand is out of market or inactive (not returned by the scoped query)', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      couponFind.mockReturnValue(
        query([couponDoc(COUPON_A, SHOPEE), couponDoc(COUPON_B, LAZADA)]),
      );
      offerFind.mockReturnValue(query([offerDoc(LAZADA, 'Lazada')]));

      const response = await service.getCurrent('TH', NOW, ON);

      expect(response.campaign?.items?.map((item) => item.id)).toEqual([
        COUPON_B.toHexString(),
      ]);
    });

    it.each([
      ['a manual offer', { source: 'manual' }],
      ['an offer without a numeric offer_id', { offer_id: '123' }],
      ['an offer with merchant_id 0', { merchant_id: 0 }],
      ['an offer without a merchant_id', { merchant_id: undefined }],
    ])(
      'drops %s the store returned anyway, as a brand card and as a coupon parent (the shop page would 404)',
      async (_label, overrides) => {
        const service = await build();
        stubCampaign(campaignDoc());
        couponFind.mockReturnValue(
          query([couponDoc(COUPON_A, SHOPEE), couponDoc(COUPON_B, LAZADA)]),
        );
        offerFind.mockReturnValue(
          query([
            offerDoc(SHOPEE, 'Shopee', overrides),
            offerDoc(LAZADA, 'Lazada'),
            offerDoc(AGODA, 'Agoda', overrides),
          ]),
        );

        const response = await service.getCurrent('TH', NOW, ON);

        expect(response.campaign?.items?.map((item) => item.id)).toEqual([
          COUPON_B.toHexString(),
        ]);
      },
    );

    it('serves the linked Brand media and never a partner-hosted logo or banner', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      couponFind.mockReturnValue(
        query([couponDoc(COUPON_A, SHOPEE), couponDoc(COUPON_B, LAZADA)]),
      );
      offerFind.mockReturnValue(
        query([
          offerDoc(SHOPEE, 'Shopee', {
            brand_id: SHOPEE_BRAND,
            logo_desktop: 'https://cdn.partner.example/shopee.png',
            banner_mobile: 'https://cdn.partner.example/shopee-banner.png',
          }),
          offerDoc(LAZADA, 'Lazada', {
            logo_desktop: 'https://cdn.partner.example/x.png',
            banner_mobile: 'https://tracker.example/pixel.gif',
          }),
          offerDoc(AGODA, 'Agoda'),
        ]),
      );
      brandFind.mockReturnValue(
        query([
          {
            _id: SHOPEE_BRAND,
            brand_name: 'Shopee',
            logo_circle: 'https://media.gogocash.co/brands/shopee-circle.webp',
            banner: 'https://media.gogocash.co/brand-banners/shopee.webp',
          },
        ]),
      );

      const response = await service.getCurrent('TH', NOW, ON);

      const [brandFilter] = brandFind.mock.calls[0];
      expect(brandFilter).toEqual({
        _id: { $in: [SHOPEE_BRAND] },
        disabled: { $ne: true },
      });
      const items = response.campaign?.items ?? [];
      expect(items[0]).toMatchObject({
        id: COUPON_A.toHexString(),
        logoUrl: 'https://media.gogocash.co/brands/shopee-circle.webp',
        imageUrl: 'https://media.gogocash.co/brand-banners/shopee.webp',
      });
      expect(items[1]).toMatchObject({
        id: COUPON_B.toHexString(),
        logoUrl: null,
        imageUrl: null,
      });
      const body = JSON.stringify(response);
      expect(body).not.toContain('partner.example');
      expect(body).not.toContain('tracker.example');
    });

    it('does not read Brands when no surviving offer links one', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      stubLiveCatalog();

      await service.getCurrent('TH', NOW, ON);

      expect(brandFind).not.toHaveBeenCalled();
    });

    it('answers none when zero items survive the re-check', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      couponFind.mockReturnValue(query([]));
      offerFind.mockReturnValue(query([]));

      const response = await service.getCurrent('TH', NOW, ON);

      expect(response).toEqual({
        status: 'none',
        serverNow: NOW.toISOString(),
        campaign: null,
      });
    });

    it('is live from exactly startsAt', async () => {
      const service = await build();
      stubCampaign(campaignDoc({ starts_at: NOW }));
      stubLiveCatalog();
      const response = await service.getCurrent('TH', NOW, ON);
      expect(response.status).toBe('live');
    });

    it('is over at exactly endsAt, even if the store returns it', async () => {
      const service = await build();
      stubCampaign(campaignDoc({ ends_at: NOW }));
      stubLiveCatalog();
      const response = await service.getCurrent('TH', NOW, ON);
      expect(response.status).toBe('none');
    });

    it('ignores item refs with an unknown kind or a malformed id', async () => {
      const service = await build();
      stubCampaign(
        campaignDoc({
          items: [
            { kind: 'product', ref_id: COUPON_A, position: 0 },
            { kind: 'offer', ref_id: 'nope', position: 1 },
            { kind: 'offer', ref_id: AGODA, position: 2 },
          ],
        }),
      );
      offerFind.mockReturnValue(query([offerDoc(AGODA, 'Agoda')]));

      const response = await service.getCurrent('TH', NOW, ON);

      expect(couponFind).not.toHaveBeenCalled();
      expect(response.campaign?.items?.map((item) => item.id)).toEqual([
        AGODA.toHexString(),
      ]);
    });
  });

  describe('30 second cache per market', () => {
    it('serves repeat reads from memory with a fresh serverNow', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      stubLiveCatalog();

      await service.getCurrent('TH', NOW, ON);
      const later = new Date(NOW.getTime() + 29_999);
      const second = await service.getCurrent('TH', later, ON);

      expect(campaignFindOne).toHaveBeenCalledTimes(1);
      expect(couponFind).toHaveBeenCalledTimes(1);
      expect(second.serverNow).toBe(later.toISOString());
      expect(second.status).toBe('live');
    });

    it('refetches after 30 seconds', async () => {
      const service = await build();
      stubCampaign(null);
      await service.getCurrent('TH', NOW, ON);
      await service.getCurrent('TH', new Date(NOW.getTime() + 30_000), ON);
      expect(campaignFindOne).toHaveBeenCalledTimes(2);
    });

    it('never serves a cached upcoming answer past startsAt', async () => {
      const service = await build();
      const startsAt = new Date(NOW.getTime() + 5_000);
      stubCampaign(
        campaignDoc({
          starts_at: startsAt,
          ends_at: new Date(NOW.getTime() + 2 * HOUR),
        }),
      );
      stubLiveCatalog();

      expect((await service.getCurrent('TH', NOW, ON)).status).toBe('upcoming');
      const atStart = await service.getCurrent('TH', startsAt, ON);

      expect(campaignFindOne).toHaveBeenCalledTimes(2);
      expect(atStart.status).toBe('live');
    });

    it('never serves a cached live answer past endsAt', async () => {
      const service = await build();
      const endsAt = new Date(NOW.getTime() + 5_000);
      stubCampaign(campaignDoc({ ends_at: endsAt }));
      stubLiveCatalog();

      expect((await service.getCurrent('TH', NOW, ON)).status).toBe('live');
      stubCampaign(null);
      const atEnd = await service.getCurrent('TH', endsAt, ON);

      expect(campaignFindOne).toHaveBeenCalledTimes(2);
      expect(atEnd.status).toBe('none');
    });

    it('never serves a cached coupon past its own Bangkok end', async () => {
      const service = await build();
      // No end_time: live through 2026-10-01 23:59:59.999 Bangkok.
      const couponEnd = new Date('2026-10-01T16:59:59.999Z');
      stubCampaign(
        campaignDoc({
          starts_at: new Date(couponEnd.getTime() - HOUR),
          ends_at: new Date(couponEnd.getTime() + HOUR),
        }),
      );
      couponFind.mockReturnValue(
        query([
          couponDoc(COUPON_A, SHOPEE, { end_date: '2026-10-01' }),
          couponDoc(COUPON_B, LAZADA),
        ]),
      );
      offerFind.mockReturnValue(
        query([
          offerDoc(SHOPEE, 'Shopee'),
          offerDoc(LAZADA, 'Lazada'),
          offerDoc(AGODA, 'Agoda'),
        ]),
      );

      const before = await service.getCurrent(
        'TH',
        new Date(couponEnd.getTime() - 10_000),
        ON,
      );
      expect(before.campaign?.items?.map((item) => item.id)).toContain(
        COUPON_A.toHexString(),
      );

      // 5 s after Bangkok midnight, inside the 30 s TTL: the entry must have
      // expired with the coupon, so the re-read drops it.
      const after = await service.getCurrent(
        'TH',
        new Date(couponEnd.getTime() + 5_000),
        ON,
      );
      expect(campaignFindOne).toHaveBeenCalledTimes(2);
      expect(after.campaign?.items?.map((item) => item.id)).not.toContain(
        COUPON_A.toHexString(),
      );
    });

    it('keeps markets apart', async () => {
      const service = await build();
      stubCampaign(null);
      await service.getCurrent('TH', NOW, ON);
      await service.getCurrent('VN', NOW, ON);
      await service.getCurrent('TH', NOW, ON);
      expect(campaignFindOne).toHaveBeenCalledTimes(2);
    });

    it('drops a market entry on invalidate, so an admin save shows at once on this replica', async () => {
      const service = await build();
      stubCampaign(null);
      await service.getCurrent('TH', NOW, ON);
      service.invalidate('TH');
      await service.getCurrent('TH', NOW, ON);
      expect(campaignFindOne).toHaveBeenCalledTimes(2);
    });

    it('still answers none immediately when the flag is turned off with a warm cache', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      stubLiveCatalog();
      await service.getCurrent('TH', NOW, ON);

      const response = await service.getCurrent('TH', NOW, {});

      expect(response.status).toBe('none');
      expect(response.campaign).toBeNull();
    });

    it('coalesces concurrent misses into one database read', async () => {
      const service = await build();
      stubCampaign(campaignDoc());
      stubLiveCatalog();

      const responses = await Promise.all(
        Array.from({ length: 5 }, () => service.getCurrent('TH', NOW, ON)),
      );

      expect(campaignFindOne).toHaveBeenCalledTimes(1);
      expect(couponFind).toHaveBeenCalledTimes(1);
      expect(new Set(responses.map((r) => r.status))).toEqual(
        new Set(['live']),
      );
    });

    it('does not cache a read that was in flight when an admin save invalidated it', async () => {
      const service = await build();
      stubCampaign(null);

      const inFlight = service.getCurrent('TH', NOW, ON);
      service.invalidate('TH');
      await inFlight;
      await service.getCurrent('TH', NOW, ON);

      expect(campaignFindOne).toHaveBeenCalledTimes(2);
    });

    it('does not cache a failed read', async () => {
      const service = await build();
      campaignFindOne.mockReturnValueOnce({
        sort: () => ({
          lean: () => ({
            exec: async () => {
              throw new Error('mongo down');
            },
          }),
        }),
      });

      await expect(service.getCurrent('TH', NOW, ON)).rejects.toThrow(
        'mongo down',
      );
      stubCampaign(null);
      const response = await service.getCurrent('TH', NOW, ON);

      expect(response.status).toBe('none');
      expect(campaignFindOne).toHaveBeenCalledTimes(2);
    });
  });
});
