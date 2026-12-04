import { BadRequestException, Logger } from '@nestjs/common';
import { MongoBrandReadAdapter } from 'src/brand/brand-read.mongo.adapter';
import {
  ENGAGEMENT_FORBIDDEN_ITEM_FIELDS,
  HOME_FEED_INTERLEAVE_PATTERN,
  HOME_FEED_SNAPSHOT_TTL_MS,
  decodeHomeFeedCursor,
  encodeHomeFeedCursor,
  findForbiddenEngagementFields,
  homeFeedSnapshotBucket,
  type HomeFeedItem,
  type HomeFeedItemKind,
  type HomeFeedResponse,
} from '@gogocash/contracts';
import { Types } from 'mongoose';
import { toCouponFlashSaleItem } from '../flash-sale/flash-sale-items';
import {
  internalMediaFieldsIn,
  storedMediaAsset,
} from '../test-support/stored-media-asset';
import type { HomeFeedQueryDto } from './dto/home-feed-query.dto';
import { MongoHomeFeedAdapter } from './home-feed.mongo.adapter';
import {
  HOME_FEED_ENABLED_ENV,
  HomeFeedService,
  interleaveHomeFeedPools,
  isHomeFeedEnabled,
} from './home-feed.service';

/**
 * S13 - `GET /offer/home-feed` (plan D9). The models are chain mocks behind
 * `MongoHomeFeedAdapter`, so each pool test asserts two things: the Mongo
 * filter the adapter sends (the efficient path) and that rows a sloppy or
 * stale query returns anyway are dropped in memory (the correctness path).
 */

const ON = { [HOME_FEED_ENABLED_ENV]: '1' };
// 12:00 Bangkok on 2026-09-27.
const NOW = new Date('2026-09-27T05:00:00.000Z');
const MEDIA = 'https://media.gogocash.co';

function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(n.toString(16).padStart(24, '0'));
}

function chainModel(rows: unknown[] | (() => Promise<unknown[]>)) {
  const chain = {
    select: jest.fn().mockReturnThis(),
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(() =>
      typeof rows === 'function' ? rows() : Promise.resolve(rows),
    ),
  };
  return { find: jest.fn().mockReturnValue(chain), chain };
}

const OFFER_A = oid(0xa1);
const OFFER_B = oid(0xb1);
const OFFER_C = oid(0xc1);
const OFFER_VN = oid(0xd1);
const OFFER_DISABLED = oid(0xd2);
const OFFER_MANUAL = oid(0xd3);
const OFFER_NO_MINT = oid(0xd4);
const OFFER_PENDING = oid(0xd5);
const BRAND_A = oid(0xba);

const offerRows = () => [
  {
    _id: OFFER_A,
    brand_id: BRAND_A,
    offer_id: 101,
    merchant_id: 201,
    offer_name: 'alpha-th',
    offer_name_display: 'Alpha',
    countries_iso: ['TH'],
    commission_store: 5,
    tracking_link: 'https://track.example/alpha',
    competitor_rates: [{ platform: 'x', net_rate_percent: 9 }],
  },
  {
    _id: OFFER_B,
    offer_id: 102,
    merchant_id: 202,
    offer_name: 'Bravo',
    is_global: true,
    countries_iso: [],
    commissions: [{ rate: '10%' }],
    logo: 'https://cdn.partner.example/bravo.png',
    tracking_link: 'https://track.example/bravo',
  },
  {
    _id: OFFER_C,
    offer_id: 103,
    merchant_id: 203,
    offer_name: 'charlie',
    offer_name_display: 'Charlie',
    countries_iso: ['INTERNATIONAL'],
    logo_circle: `${MEDIA}/offers/charlie.png`,
  },
  // Everything below must never reach a card, even if the query returned it.
  {
    _id: OFFER_VN,
    offer_id: 104,
    merchant_id: 204,
    offer_name: 'Vn Only',
    countries_iso: ['VN'],
  },
  {
    _id: OFFER_DISABLED,
    offer_id: 105,
    merchant_id: 205,
    offer_name: 'Disabled',
    countries_iso: ['TH'],
    disabled: true,
  },
  {
    _id: OFFER_MANUAL,
    offer_id: 106,
    merchant_id: 206,
    offer_name: 'Manual',
    countries_iso: ['TH'],
    source: 'manual',
  },
  {
    _id: OFFER_NO_MINT,
    offer_id: 0,
    merchant_id: 207,
    offer_name: 'No Mint',
    countries_iso: ['TH'],
  },
  {
    _id: OFFER_PENDING,
    offer_id: 108,
    merchant_id: 208,
    offer_name: 'Pending',
    countries_iso: ['TH'],
    status: 'pending_review',
  },
];

const brandRows = () => [
  {
    _id: BRAND_A,
    brand_name: 'Alpha Brand',
    logo_circle: `${MEDIA}/brands/alpha-circle.png`,
    banner: `${MEDIA}/brands/alpha-banner.jpg`,
  },
];

const C1 = oid(0x1001);
const C2 = oid(0x1002);
const C3 = oid(0x1003);

function coupon(overrides: Record<string, unknown>) {
  return {
    name: 'Coupon',
    start_date: '2026-09-01',
    end_date: '2026-10-01',
    quantity: 0,
    quantity_used: 0,
    disabled: false,
    ...overrides,
  };
}

const couponRows = () => [
  // Listed out of order on purpose: C2 before C1 shares C1's end instant.
  coupon({
    _id: C2,
    offer_id: OFFER_B,
    name: '10% off Bravo',
    discount: 10,
    discount_type: 'percent',
    code: '',
  }),
  coupon({
    _id: C1,
    offer_id: OFFER_A,
    name: '฿20 off Alpha',
    discount: 20,
    discount_type: 'cash',
    discount_currency: 'thb',
    min_spend: '300',
    min_spend_currency: 'THB',
    code: 'ALPHA20SECRET',
    code_enabled: true,
    link: 'https://track.example/coupon-link',
  }),
  coupon({
    _id: C3,
    offer_id: OFFER_C,
    name: 'Charlie coupon',
    discount: 0,
    discount_type: 'percent',
    end_date: '2026-12-31',
  }),
  coupon({ _id: oid(0x10f1), offer_id: OFFER_A, disabled: true }),
  coupon({ _id: oid(0x10f2), offer_id: OFFER_A, end_date: '2026-09-26' }),
  coupon({ _id: oid(0x10f3), offer_id: OFFER_A, start_date: '2026-10-05' }),
  coupon({
    _id: oid(0x10f4),
    offer_id: OFFER_A,
    quantity: 5,
    quantity_used: 5,
    unlimited_amount_enabled: false,
  }),
  // Ends 12:03 Bangkok, inside this snapshot's 5-minute life.
  coupon({
    _id: oid(0x10f5),
    offer_id: OFFER_A,
    end_date: '2026-09-27',
    end_time: '12:03',
  }),
  coupon({ _id: oid(0x10f6), offer_id: OFFER_VN }),
  coupon({ _id: oid(0x10f7), offer_id: undefined }),
];

const D1 = oid(0x2001);
const D2 = oid(0x2002);
const D3 = oid(0x2003);

function deal(overrides: Record<string, unknown>) {
  return {
    source: 'involve_campaigns',
    country: 'Thailand',
    active: true,
    campaignName: 'Deal',
    trackingLink: 'https://invol.co/track',
    ...overrides,
  };
}

const dealRows = () => [
  deal({
    _id: D2,
    offerId: OFFER_B,
    campaignName: 'Bravo deal',
    bannerImageUrl: 'http://insecure.example/bravo.jpg',
    dateEnd: null,
  }),
  deal({
    _id: D1,
    offerId: OFFER_A,
    campaignName: 'Alpha 11.11',
    voucherCode: 'INVOLVE-SECRET',
    bannerImageUrl: 'https://cdn.involve.example/alpha.jpg',
    dateEnd: new Date('2026-10-10T00:00:00.000Z'),
  }),
  deal({
    _id: D3,
    offerId: OFFER_C,
    campaignName: 'Charlie deal',
    dateEnd: new Date('2026-10-01T00:00:00.000Z'),
  }),
  deal({ _id: oid(0x20f1), offerId: null }),
  deal({ _id: oid(0x20f2), offerId: OFFER_A, country: 'Vietnam' }),
  deal({ _id: oid(0x20f3), offerId: OFFER_A, campaignName: '   ' }),
  deal({
    _id: oid(0x20f4),
    offerId: OFFER_A,
    dateStart: new Date('2026-10-01T00:00:00.000Z'),
  }),
  deal({
    _id: oid(0x20f5),
    offerId: OFFER_A,
    dateEnd: new Date(NOW.getTime() + 60_000),
  }),
  deal({ _id: oid(0x20f6), offerId: OFFER_A, active: false }),
  deal({ _id: oid(0x20f7), offerId: OFFER_VN }),
];

function setup(
  rows: {
    offers?: unknown[] | (() => Promise<unknown[]>);
    brands?: unknown[];
    coupons?: unknown[];
    deals?: unknown[];
  } = {},
) {
  const offers = chainModel(rows.offers ?? offerRows());
  const brands = chainModel(rows.brands ?? brandRows());
  const coupons = chainModel(rows.coupons ?? couponRows());
  const deals = chainModel(rows.deals ?? dealRows());
  const service = new HomeFeedService(
    new MongoHomeFeedAdapter(
      offers as never,
      MongoBrandReadAdapter.forPublicReads(brands as never),
      coupons as never,
      deals as never,
    ),
  );
  return { service, offers, brands, coupons, deals };
}

function page(
  service: HomeFeedService,
  query: HomeFeedQueryDto = {},
  now: Date = NOW,
): Promise<HomeFeedResponse> {
  return service.getPage(query, now, ON);
}

const ids = (items: HomeFeedItem[]) => items.map((item) => item.id);

let savedMediaOrigin: string | undefined;
beforeEach(() => {
  savedMediaOrigin = process.env.R2_PUBLIC_BASE_URL;
  delete process.env.R2_PUBLIC_BASE_URL;
});
afterEach(() => {
  if (savedMediaOrigin === undefined) delete process.env.R2_PUBLIC_BASE_URL;
  else process.env.R2_PUBLIC_BASE_URL = savedMediaOrigin;
});

describe('isHomeFeedEnabled', () => {
  it('is on only for the exact string "1"', () => {
    expect(isHomeFeedEnabled({ HOME_FEED_ENABLED: '1' })).toBe(true);
    for (const value of [undefined, '', '0', 'true', 'TRUE', ' 1', '1 ']) {
      expect(isHomeFeedEnabled({ HOME_FEED_ENABLED: value })).toBe(false);
    }
  });
});

describe('HomeFeedService flag off', () => {
  it.each([undefined, '0', 'true'])(
    'returns the documented empty shape without touching Mongo (%p)',
    async (value) => {
      const { service, offers, brands, coupons, deals } = setup();
      const response = await service.getPage(
        { country: 'TH', limit: '5' },
        NOW,
        { HOME_FEED_ENABLED: value },
      );
      expect(response).toEqual({
        items: [],
        nextCursor: null,
        snapshotAt: null,
      });
      for (const model of [offers, brands, coupons, deals]) {
        expect(model.find).not.toHaveBeenCalled();
      }
    },
  );

  it('still answers a malformed cursor with a 400', async () => {
    const { service } = setup();
    await expect(
      service.getPage({ cursor: 'bm90LWpzb24' }, NOW, {}),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('HomeFeedService cursor validation', () => {
  it.each([
    ['not JSON', 'bm90LWpzb24'],
    [
      'wrong version',
      Buffer.from('{"v":2,"snap":1,"offset":0}').toString('base64url'),
    ],
    [
      'offset past the bound',
      Buffer.from('{"v":1,"snap":1,"offset":1001}').toString('base64url'),
    ],
    ['padding', 'eyJ2IjoxfQ=='],
    ['over 512 characters', 'a'.repeat(513)],
  ])('rejects a cursor that is %s with a 400', async (_label, cursor) => {
    const { service, offers } = setup();
    const error = await page(service, { cursor }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).getResponse()).toEqual(
      expect.objectContaining({ code: 'HOME_FEED_CURSOR_INVALID' }),
    );
    expect(offers.find).not.toHaveBeenCalled();
  });
});

describe('HomeFeedService offer pool cap', () => {
  it('loads the whole market catalogue (far above 500 offers) and logs if the cap is ever hit', async () => {
    const { service, offers } = setup();
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      await page(service, { country: 'TH' });
      const cap = offers.chain.limit.mock.calls[0][0] as number;
      // A 1000+ brand market must not lose its newer brands' cards, coupons
      // and deals to an `_id`-ordered truncation.
      expect(cap).toBeGreaterThanOrEqual(5000);
      expect(warn).not.toHaveBeenCalled();

      const full = setup({
        offers: Array.from({ length: cap }, (_, i) => ({
          ...offerRows()[0],
          _id: oid(0x500000 + i),
          offer_id: 10_000 + i,
          merchant_id: 10_000 + i,
          brand_id: undefined,
          offer_name_display: `Brand ${i}`,
        })),
      });
      await page(full.service, { country: 'TH' });
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('home_feed_offer_pool_truncated market=TH'),
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe('HomeFeedService market scoping', () => {
  it('scopes every pool to the market and the shop-detail gate', async () => {
    const { service, offers, coupons, deals, brands } = setup();
    await page(service, { country: 'th' });

    const offerFilter = offers.find.mock.calls[0][0];
    expect(offerFilter).toEqual(
      expect.objectContaining({
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
        partner_availability: { $ne: 'unavailable' },
        source: { $ne: 'manual' },
        offer_id: { $type: 'number', $gt: 0 },
        merchant_id: { $type: 'number', $gt: 0 },
        $and: [
          {
            $or: [
              { is_global: true },
              { countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] } },
            ],
          },
        ],
      }),
    );
    // The projection never asks for tracking or competitor data.
    const offerSelect = String(offers.chain.select.mock.calls[0][0]);
    expect(offerSelect).not.toMatch(/tracking|competitor|app_deeplink/);

    const servable = [OFFER_A, OFFER_B, OFFER_C].map(String);
    const couponFilter = coupons.find.mock.calls[0][0];
    expect(couponFilter.archived_at).toEqual({ $exists: false });
    expect(couponFilter.disabled).toEqual({ $ne: true });
    expect(couponFilter.end_date).toEqual({ $gte: '2026-09-27' });
    // `coupons.offer_id` resolves to a Mixed path at runtime, so Mongoose does
    // not cast this filter: it must carry the stored ObjectIds themselves
    // (plus the hex spelling for legacy string rows), or it matches nothing.
    const couponParents = couponFilter.offer_id.$in as unknown[];
    const objectIds = couponParents.filter(
      (value): value is Types.ObjectId => value instanceof Types.ObjectId,
    );
    expect(objectIds.map(String).sort()).toEqual([...servable].sort());
    expect(
      couponParents.filter((value) => typeof value === 'string').sort(),
    ).toEqual([...servable].sort());

    const dealFilter = deals.find.mock.calls[0][0];
    expect(dealFilter).toEqual(
      expect.objectContaining({
        source: 'involve_campaigns',
        country: 'Thailand',
        active: true,
      }),
    );
    expect(dealFilter.offerId.$in.map(String).sort()).toEqual(
      [...servable].sort(),
    );
    expect(String(deals.chain.select.mock.calls[0][0])).not.toMatch(
      /trackingLink/,
    );

    const brandFilter = brands.find.mock.calls[0][0];
    expect(brandFilter.disabled).toEqual({ $ne: true });
    expect(brandFilter._id.$in.map(String)).toEqual([String(BRAND_A)]);
  });

  it('drops rows from other markets, dead offers and orphans even if a query returns them', async () => {
    const { service } = setup();
    const response = await page(service, { country: 'TH', limit: '30' });
    const brandIds = new Set(response.items.map((item) => item.brandId));
    expect([...brandIds].sort()).toEqual(
      [OFFER_A, OFFER_B, OFFER_C].map(String).sort(),
    );
    const served = new Set(ids(response.items));
    for (const dropped of [0x10f6, 0x10f7, 0x20f1, 0x20f2, 0x20f7]) {
      expect(served.has(String(oid(dropped)))).toBe(false);
    }
  });

  it('keeps a programme the partner forbids cashback on out of the feed, even if a query returns it (#2874)', async () => {
    const forbidden = oid(0xd7);
    const allowed = oid(0xd8);
    const { service, offers } = setup({
      offers: [
        ...offerRows(),
        {
          _id: forbidden,
          offer_id: 108,
          merchant_id: 208,
          offer_name: 'Kol Programme',
          countries_iso: ['TH'],
          cashback_allowed: false,
        },
        {
          _id: allowed,
          offer_id: 109,
          merchant_id: 209,
          offer_name: 'Allowed Programme',
          countries_iso: ['TH'],
          cashback_allowed: true,
        },
      ],
    });

    const response = await page(service, { country: 'TH', limit: '30' });

    const brandIds = new Set(response.items.map((item) => item.brandId));
    expect(brandIds.has(String(forbidden))).toBe(false);
    expect(brandIds.has(String(allowed))).toBe(true);
    expect(offers.find.mock.calls[0][0]).toMatchObject({
      cashback_allowed: { $ne: false },
    });
    // The in-memory twin can only judge what the query selected.
    expect(String(offers.chain.select.mock.calls[0][0])).toContain(
      'cashback_allowed',
    );
  });

  it('defaults an absent or blank country to TH', async () => {
    for (const country of [undefined, '   ']) {
      const { service, deals, offers } = setup();
      await page(service, country === undefined ? {} : { country });
      expect(offers.find.mock.calls[0][0].$and[0].$or[1]).toEqual({
        countries_iso: { $in: ['TH', 'INTERNATIONAL', 'GLOBAL'] },
      });
      expect(deals.find.mock.calls[0][0].country).toBe('Thailand');
    }
  });

  it('scopes a Vietnam session to VN offers and Vietnam deals', async () => {
    const { service, offers, deals } = setup({ offers: [], deals: [] });
    await page(service, { country: 'Vietnam' });
    expect(offers.find.mock.calls[0][0].$and[0].$or[1]).toEqual({
      countries_iso: { $in: ['VN', 'INTERNATIONAL', 'GLOBAL'] },
    });
    // No servable parent offers, so no pool query runs.
    expect(deals.find).not.toHaveBeenCalled();
  });

  it('serves no deals in a market Involve Xtra does not cover, and no Thai ones', async () => {
    const vnRows = offerRows().map((row) => ({
      ...row,
      countries_iso: ['SG'],
    }));
    const { service, deals } = setup({ offers: vnRows });
    const response = await page(service, { country: 'SG', limit: '30' });
    expect(deals.find).not.toHaveBeenCalled();
    expect(response.items.some((item) => item.kind === 'deal')).toBe(false);
    expect(response.items.some((item) => item.kind === 'coupon')).toBe(true);
  });

  it('answers an unrecognisable country with an empty page and no query', async () => {
    const { service, offers } = setup();
    const response = await page(service, { country: 'Narnia' });
    expect(response).toEqual({ items: [], nextCursor: null, snapshotAt: null });
    expect(offers.find).not.toHaveBeenCalled();
  });
});

describe('HomeFeedService composition', () => {
  it('interleaves coupon, deal, coupon, deal, brand, brand with stable tiebreaks', async () => {
    const { service } = setup();
    const response = await page(service, { limit: '30' });
    // Brands rank by member rate: Alpha (5%), then Bravo and Charlie, which
    // have none (#3129: Bravo's partner-only 10% is not a member rate).
    expect(ids(response.items)).toEqual(
      [C1, D3, C2, D1, OFFER_A, OFFER_B, C3, D2, OFFER_C].map(String),
    );
    expect(response.items.map((item) => item.kind)).toEqual([
      'coupon',
      'deal',
      'coupon',
      'deal',
      'brand',
      'brand',
      'coupon',
      'deal',
      'brand',
    ]);
    expect(response.nextCursor).toBeNull();
    expect(response.snapshotAt).toBe(NOW.toISOString());
  });

  it('breaks ties on _id whatever order Mongo returns rows in', async () => {
    const reversed = setup({
      coupons: couponRows().reverse(),
      deals: dealRows().reverse(),
      offers: offerRows().reverse(),
    });
    const forward = setup();
    const a = await page(reversed.service, { limit: '30' });
    const b = await page(forward.service, { limit: '30' });
    expect(ids(a.items)).toEqual(ids(b.items));
  });

  it('maps a coupon to real server values only and never sends its code', async () => {
    const { service } = setup();
    const { items } = await page(service, { limit: '30' });
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(String(C1))).toEqual({
      kind: 'coupon',
      id: String(C1),
      brandId: String(OFFER_A),
      brandName: 'Alpha Brand',
      logoUrl: `${MEDIA}/brands/alpha-circle.png`,
      imageUrl: `${MEDIA}/brands/alpha-banner.jpg`,
      title: '฿20 off Alpha',
      value: { type: 'cash', amountMinor: 2000, currency: 'THB' },
      hasCode: true,
      minSpend: { amountMinor: 30000, currency: 'THB' },
      endsAt: '2026-10-01T16:59:59.999Z',
    });
    expect(byId.get(String(C2))).toEqual(
      expect.objectContaining({
        value: { type: 'percent', percent: 10 },
        hasCode: false,
        minSpend: null,
        brandName: 'Bravo',
        // An untrusted partner CDN logo is never served.
        logoUrl: null,
        imageUrl: null,
      }),
    );
    // A 0% coupon carries no value at all rather than "0% off".
    expect(byId.get(String(C3))).toEqual(
      expect.objectContaining({ value: null, brandName: 'Charlie' }),
    );
  });

  it('names cards without partner programme text (#2839)', async () => {
    const offers = offerRows().map((row) =>
      row._id === OFFER_B
        ? { ...row, offer_name: 'Bravo MY - CPS' }
        : row._id === OFFER_C
          ? { ...row, offer_name_display: 'Charlie (Global) - CPS' }
          : row,
    );
    const { service } = setup({ offers });
    const { items } = await page(service, { limit: '30' });
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(String(C2))?.brandName).toBe('Bravo');
    expect(byId.get(String(C3))?.brandName).toBe('Charlie');
    // The linked Brand's name still wins.
    expect(byId.get(String(C1))?.brandName).toBe('Alpha Brand');
  });

  it('drops disabled, expired, unstarted, sold-out and about-to-expire coupons', async () => {
    const { service } = setup();
    const { items } = await page(service, { limit: '30' });
    const couponIds = items
      .filter((item) => item.kind === 'coupon')
      .map((item) => item.id);
    expect(couponIds).toEqual([C1, C2, C3].map(String));
  });

  it.each([
    [{ discount: 120, discount_type: 'percent' }, null],
    [{ discount: 20, discount_type: 'cash' }, null],
    [{ discount: 20, discount_type: 'cash', discount_currency: '฿' }, null],
    [{ discount: -5, discount_type: 'cash', discount_currency: 'THB' }, null],
    [
      { discount: 20.005, discount_type: 'cash', discount_currency: 'THB' },
      null,
    ],
    [{ discount: 20 }, null],
    [
      { discount: 19.9, discount_type: 'cash', discount_currency: 'usd' },
      { type: 'cash', amountMinor: 1990, currency: 'USD' },
    ],
    [
      { discount: '15', discount_type: 'percent' },
      { type: 'percent', percent: 15 },
    ],
  ])('coupon value %p maps to %p', async (fields, expected) => {
    const { service } = setup({
      coupons: [coupon({ _id: C1, offer_id: OFFER_A, ...fields })],
    });
    const { items } = await page(service);
    expect(items[0]).toEqual(expect.objectContaining({ value: expected }));
  });

  it.each([
    [{ discount: 20, discount_type: 'cash', discount_currency: 'thb' }],
    [{ discount: 19.99, discount_type: 'cash', discount_currency: 'THB' }],
    [{ discount: 20.005, discount_type: 'cash', discount_currency: 'THB' }],
    [{ discount: 0.001, discount_type: 'cash', discount_currency: 'THB' }],
    [{ discount: '1,000', discount_type: 'cash', discount_currency: 'USD' }],
    [{ discount: 12.5, discount_type: 'percent' }],
    [{ discount: '15', discount_type: 'percent' }],
    [{ discount: 0, discount_type: 'percent' }],
  ])(
    'sends the same promo value and brand name as the Flash Sale card for %p',
    async (fields) => {
      // One coupon, one parent offer, one linked Brand: both v2 surfaces must
      // print the same tag and the same brand name for it.
      const row = coupon({
        _id: C1,
        name: 'Parity coupon',
        offer_id: OFFER_A,
        ...fields,
      });
      const { service } = setup({ coupons: [row] });
      const { items } = await page(service);
      const feed = items.find((item) => item.kind === 'coupon');
      const flash = toCouponFlashSaleItem(row, offerRows()[0], brandRows()[0]);
      expect(feed).toBeDefined();
      expect(flash).not.toBeNull();
      expect({
        value: feed?.kind === 'coupon' ? feed.value : undefined,
        brandName: feed?.brandName,
      }).toEqual({
        value: flash?.value,
        brandName: flash?.brandName,
      });
    },
  );

  it.each([
    [{ min_spend: '0', min_spend_currency: 'THB' }, null],
    [{ min_spend: '300' }, null],
    [{ min_spend: 'three hundred', min_spend_currency: 'THB' }, null],
    [{ min_spend: '1.234', min_spend_currency: 'THB' }, null],
    [
      { min_spend: '1,299.5', min_spend_currency: 'thb' },
      { amountMinor: 129950, currency: 'THB' },
    ],
  ])('coupon min spend %p maps to %p', async (fields, expected) => {
    const { service } = setup({
      coupons: [coupon({ _id: C1, offer_id: OFFER_A, ...fields })],
    });
    const { items } = await page(service);
    expect(items[0]).toEqual(expect.objectContaining({ minSpend: expected }));
  });

  it('reports hasCode only when a code is enabled and present', async () => {
    const { service } = setup({
      coupons: [
        coupon({
          _id: oid(1),
          offer_id: OFFER_A,
          code: 'X',
          code_enabled: false,
        }),
        coupon({ _id: oid(2), offer_id: OFFER_A, code: 'X' }),
        coupon({
          _id: oid(3),
          offer_id: OFFER_A,
          code: ' ',
          code_enabled: true,
        }),
        coupon({
          _id: oid(4),
          offer_id: OFFER_A,
          code: 'Y',
          code_enabled: 'true',
        }),
      ],
    });
    const { items } = await page(service);
    expect(
      items
        .filter((item) => item.kind === 'coupon')
        .map((item) => (item as { hasCode: boolean }).hasCode),
    ).toEqual([false, true, false, true]);
  });

  it('maps a deal to its parent brand and never sends the voucher code or link', async () => {
    const { service } = setup();
    const { items } = await page(service, { limit: '30' });
    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get(String(D1))).toEqual({
      kind: 'deal',
      id: String(D1),
      brandId: String(OFFER_A),
      brandName: 'Alpha Brand',
      logoUrl: `${MEDIA}/brands/alpha-circle.png`,
      imageUrl: 'https://cdn.involve.example/alpha.jpg',
      title: 'Alpha 11.11',
      hasCode: true,
      endsAt: '2026-10-10T00:00:00.000Z',
    });
    // An http banner is not served; the card falls back to the brand art.
    expect(byId.get(String(D2))).toEqual(
      expect.objectContaining({ imageUrl: null, hasCode: false, endsAt: null }),
    );
    const dealIds = items
      .filter((item) => item.kind === 'deal')
      .map((item) => item.id);
    expect(dealIds).toEqual([D3, D1, D2].map(String));
  });

  it('maps a brand to the customer cashback rate and dedupes brand variants', async () => {
    const twin = {
      ...offerRows()[0],
      _id: oid(0xa2),
      offer_id: 111,
      commission_store: 3,
    };
    const { service } = setup({
      offers: [...offerRows(), twin],
      coupons: [],
      deals: [],
    });
    const { items } = await page(service, { limit: '30' });
    // #3129: Bravo carries only the partner's 10%. It has no member rate, so
    // it shows no figure (never partner x 70% = 7%) and ranks after Alpha.
    expect(items).toEqual([
      {
        kind: 'brand',
        id: String(OFFER_A),
        brandId: String(OFFER_A),
        brandName: 'Alpha Brand',
        logoUrl: `${MEDIA}/brands/alpha-circle.png`,
        imageUrl: `${MEDIA}/brands/alpha-banner.jpg`,
        title: 'Alpha Brand',
        cashbackRate: '5%',
      },
      expect.objectContaining({
        kind: 'brand',
        id: String(OFFER_B),
        brandId: String(OFFER_B),
        title: 'Bravo',
        cashbackRate: null,
      }),
      expect.objectContaining({
        id: String(OFFER_C),
        cashbackRate: null,
        logoUrl: `${MEDIA}/offers/charlie.png`,
      }),
    ]);
  });

  it('#3129 > reads the member-rate fields for the brand rate, never the partner terms', async () => {
    const { service, offers } = setup();
    await page(service, { limit: '30' });
    const fields = String(offers.chain.select.mock.calls[0][0]).split(/\s+/);
    expect(fields).toEqual(
      expect.arrayContaining(['commission_store', 'product_type']),
    );
    expect(fields).not.toContain('commissions');
  });

  it('#3130 > a stored product-type row never puts its partner link on the feed', async () => {
    const { service } = setup({
      offers: [
        {
          ...offerRows()[0],
          product_type: [
            {
              name: 'Plan',
              commission_info: '5',
              deeplink: 'https://invl.us/raw-1',
              tracking_link: 'https://invl.us/raw-1',
              url: 'https://invl.us/raw-1',
              future_internal: 'admin-only',
            },
          ],
        },
      ],
      coupons: [],
      deals: [],
    });
    const json = JSON.stringify(await page(service, { limit: '30' }));

    expect(json).toContain('Alpha Brand');
    for (const secret of ['invl.us', 'deeplink', 'future_internal']) {
      expect(json).not.toContain(secret);
    }
  });

  it('never serialises a forbidden field or a code, tracking or destination value', async () => {
    const { service } = setup();
    const response = await page(service, { limit: '30' });
    const json = JSON.stringify(response);
    expect(findForbiddenEngagementFields(JSON.parse(json))).toEqual([]);
    for (const field of ENGAGEMENT_FORBIDDEN_ITEM_FIELDS) {
      expect(json).not.toContain(`"${field}"`);
    }
    for (const secret of [
      'ALPHA20SECRET',
      'INVOLVE-SECRET',
      'track.example',
      'invol.co',
      'net_rate_percent',
    ]) {
      expect(json).not.toContain(secret);
    }
    const allowed = new Set([
      'kind',
      'id',
      'brandId',
      'brandName',
      'logoUrl',
      'imageUrl',
      'title',
      'value',
      'hasCode',
      'minSpend',
      'endsAt',
      'cashbackRate',
    ]);
    for (const item of response.items) {
      for (const key of Object.keys(item)) expect(allowed).toContain(key);
    }
  });

  it('given Brand and offer media assets as stored > then no storage, owner or token field reaches the feed, and the card media URLs do', async () => {
    // Follow-up to #2842: cards are built field by field, so a stored asset
    // can only ever contribute its URL.
    const circle = `${MEDIA}/brands/alpha-circle.png`;
    const cover = `${MEDIA}/brands/alpha-banner.jpg`;
    const { service } = setup({
      offers: offerRows().map((offer) => ({
        ...offer,
        logo_asset: storedMediaAsset(`${MEDIA}/offers/logo.webp`),
        banner_asset: storedMediaAsset(`${MEDIA}/offers/banner.webp`),
      })),
      brands: [
        {
          ...brandRows()[0],
          logo_circle_asset: storedMediaAsset(circle),
          banner_asset: storedMediaAsset(cover),
        },
      ],
    });

    const response = await page(service, { limit: '30' });

    expect(internalMediaFieldsIn(response)).toEqual([]);
    expect(response.items).toContainEqual(
      expect.objectContaining({
        kind: 'brand',
        brandName: 'Alpha Brand',
        logoUrl: circle,
        imageUrl: cover,
      }),
    );
  });
});

describe('interleaveHomeFeedPools', () => {
  const pools = (c: number, d: number, b: number) => ({
    coupon: Array.from({ length: c }, (_, i) => `c${i}`),
    deal: Array.from({ length: d }, (_, i) => `d${i}`),
    brand: Array.from({ length: b }, (_, i) => `b${i}`),
  });

  it('repeats the contract pattern', () => {
    const out = interleaveHomeFeedPools(pools(4, 4, 4), 12);
    expect(out.map((v) => v[0])).toEqual(
      [...HOME_FEED_INTERLEAVE_PATTERN, ...HOME_FEED_INTERLEAVE_PATTERN].map(
        (kind: HomeFeedItemKind) => kind[0],
      ),
    );
  });

  it('skips an exhausted pool and keeps the others in pattern order', () => {
    expect(interleaveHomeFeedPools(pools(3, 0, 3), 10)).toEqual([
      'c0',
      'c1',
      'b0',
      'b1',
      'c2',
      'b2',
    ]);
  });

  it('stops at the cap and on empty pools', () => {
    expect(interleaveHomeFeedPools(pools(50, 50, 50), 7)).toHaveLength(7);
    expect(interleaveHomeFeedPools(pools(0, 0, 0), 7)).toEqual([]);
  });
});

describe('HomeFeedService paging', () => {
  function manyCoupons(count: number) {
    return Array.from({ length: count }, (_, i) =>
      coupon({ _id: oid(0x5000 + i), offer_id: OFFER_A, name: `C${i}` }),
    );
  }

  it('pages through the snapshot without gaps or repeats', async () => {
    const { service } = setup({ coupons: manyCoupons(25), deals: [] });
    const first = await page(service, { limit: '10' });
    expect(first.items).toHaveLength(10);
    const bucket = homeFeedSnapshotBucket(NOW);
    expect(decodeHomeFeedCursor(first.nextCursor)).toEqual({
      v: 1,
      snap: bucket,
      offset: 10,
    });
    const second = await page(service, {
      limit: '10',
      cursor: first.nextCursor!,
    });
    const third = await page(service, {
      limit: '10',
      cursor: second.nextCursor!,
    });
    expect(third.nextCursor).toBeNull();
    const all = [...first.items, ...second.items, ...third.items];
    // 25 coupons + 3 brands.
    expect(all).toHaveLength(28);
    expect(new Set(ids(all)).size).toBe(28);
  });

  it('clamps the limit into 1..30 and defaults junk to 20', async () => {
    const { service } = setup({ coupons: manyCoupons(40), deals: [] });
    expect((await page(service, { limit: '100' })).items).toHaveLength(30);
    expect((await page(service, { limit: '0' })).items).toHaveLength(1);
    expect((await page(service, { limit: 'abc' })).items).toHaveLength(20);
    expect((await page(service, {})).items).toHaveLength(20);
  });

  it('returns an empty last page for an offset past the snapshot', async () => {
    const { service } = setup();
    const cursor = encodeHomeFeedCursor({
      v: 1,
      snap: homeFeedSnapshotBucket(NOW),
      offset: 900,
    });
    const response = await page(service, { cursor });
    expect(response.items).toEqual([]);
    expect(response.nextCursor).toBeNull();
  });

  it('caps the snapshot at 120 items', async () => {
    const offers = Array.from({ length: 200 }, (_, i) => ({
      _id: oid(0x7000 + i),
      offer_id: 1000 + i,
      merchant_id: 2000 + i,
      offer_name: `Brand ${i}`,
      countries_iso: ['TH'],
    }));
    const { service } = setup({ offers, coupons: [], deals: [] });
    let cursor: string | undefined;
    let total = 0;
    for (let i = 0; i < 10; i += 1) {
      const response = await page(service, { limit: '30', cursor });
      total += response.items.length;
      if (!response.nextCursor) break;
      cursor = response.nextCursor;
    }
    expect(total).toBe(120);
  });
});

describe('HomeFeedService snapshot cache', () => {
  it('builds once per (country, 5-minute bucket)', async () => {
    const { service, offers } = setup();
    await page(service, { country: 'TH' });
    await page(service, { country: 'th', limit: '3' });
    await page(
      service,
      { country: 'Thailand' },
      new Date(NOW.getTime() + 60_000),
    );
    expect(offers.find).toHaveBeenCalledTimes(1);

    await page(service, { country: 'VN' });
    expect(offers.find).toHaveBeenCalledTimes(2);

    await page(
      service,
      { country: 'TH' },
      new Date(NOW.getTime() + HOME_FEED_SNAPSHOT_TTL_MS),
    );
    expect(offers.find).toHaveBeenCalledTimes(3);
  });

  it('shares one build between concurrent requests', async () => {
    const { service, offers } = setup();
    await Promise.all([page(service), page(service), page(service)]);
    expect(offers.find).toHaveBeenCalledTimes(1);
  });

  it('continues an expired snapshot cursor from its offset against a rebuilt snapshot', async () => {
    const { service, offers } = setup();
    const staleCursor = encodeHomeFeedCursor({
      v: 1,
      snap: homeFeedSnapshotBucket(NOW) - 3,
      offset: 2,
    });
    const full = await page(setup().service, { limit: '30' });
    const response = await page(service, { cursor: staleCursor, limit: '3' });
    expect(ids(response.items)).toEqual(ids(full.items.slice(2, 5)));
    expect(decodeHomeFeedCursor(response.nextCursor)).toEqual({
      v: 1,
      snap: homeFeedSnapshotBucket(NOW),
      offset: 5,
    });
    expect(offers.find).toHaveBeenCalledTimes(1);
  });

  it('does not cache a failed build', async () => {
    let calls = 0;
    const { service, offers } = setup({
      offers: () => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error('mongo down'))
          : Promise.resolve(offerRows());
      },
    });
    await expect(page(service)).rejects.toThrow('mongo down');
    const response = await page(service, { limit: '30' });
    expect(response.items.length).toBeGreaterThan(0);
    expect(offers.find).toHaveBeenCalledTimes(2);
  });

  it('keeps a bounded number of market snapshots', async () => {
    const { service, offers } = setup({ offers: [] });
    const codes: string[] = [];
    for (let a = 0; a < 26 && codes.length < 80; a += 1) {
      for (let b = 0; b < 26 && codes.length < 80; b += 1) {
        codes.push(String.fromCharCode(65 + a, 65 + b));
      }
    }
    for (const country of codes) await page(service, { country });
    expect(offers.find).toHaveBeenCalledTimes(80);
    // The oldest market was evicted, so it is rebuilt; the newest is cached.
    await page(service, { country: codes[0] });
    expect(offers.find).toHaveBeenCalledTimes(81);
    await page(service, { country: codes[codes.length - 1] });
    expect(offers.find).toHaveBeenCalledTimes(81);
  });
});
