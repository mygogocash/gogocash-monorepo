import { BadRequestException } from '@nestjs/common';

import { MongoCompareAdapter } from './compare.mongo.adapter';
import { CompareService } from './compare.service';

function compareWith(offerModel: unknown, feeModel: unknown): CompareService {
  return new CompareService(
    new MongoCompareAdapter(offerModel as never, feeModel as never),
  );
}

function offerDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => 'offer-mongo-1' },
    offer_id: 11,
    merchant_id: 22,
    source: 'involve',
    offer_name: 'Shopee',
    offer_name_display: 'Shopee',
    lookup_value: 'shopee',
    commission_store: 7,
    commissions: [],
    max_cap: 200,
    countries_iso: ['TH'],
    competitor_rates: [
      {
        platform: 'shopback',
        net_rate_percent: 10,
        as_of: '2026-08-31',
        caveat: 'in_app_only',
      },
    ],
    ...overrides,
  };
}

describe('CompareService.rank', () => {
  const offerFind = jest.fn();
  const feeFindOne = jest.fn();

  const service = compareWith(
    {
      find: (...args: unknown[]) => {
        offerFind(...args);
        return {
          select: () => ({
            limit: () => ({
              lean: async () => [offerDoc()],
            }),
          }),
        };
      },
    } as never,
    { findOne: () => ({ lean: feeFindOne }) } as never,
  );

  beforeEach(() => {
    offerFind.mockClear();
    feeFindOne.mockReset();
    feeFindOne.mockResolvedValue({ system: 30, max_cap: 500 });
  });

  it('computes baht estimates for guests when FeeRate.system exists', async () => {
    const result = await service.rank({
      authenticated: false,
      items: [
        {
          url: 'https://shopee.co.th/product/1',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(result.estimates_visible).toBe(true);
    expect(result.items[0]).toMatchObject({
      status: 'matched',
      brand_token: 'shopee',
      mintable: true,
      expected_cb_minor: 7_000,
      net_pay_minor: 93_000,
      max_cap_minor: 20_000,
      is_winner: true,
    });
    expect(result.items[0].competitor_estimates).toEqual([
      {
        platform: 'shopback',
        rate_percent: 10,
        expected_cb_minor: 10_000,
        net_pay_minor: 90_000,
        as_of: '2026-08-31',
        caveat: 'in_app_only',
      },
    ]);
  });

  it('shows the Max cap cut to whole satang, never rounded up (#3106)', async () => {
    const capped = compareWith(
      {
        find: () => ({
          select: () => ({
            limit: () => ({
              lean: async () => [offerDoc({ max_cap: 200.559 })],
            }),
          }),
        }),
      } as never,
      { findOne: () => ({ lean: feeFindOne }) } as never,
    );
    const result = await capped.rank({
      authenticated: false,
      items: [
        { url: 'https://shopee.co.th/product/1', sticker_minor: 100_000 },
      ],
    });
    expect(result.items[0].max_cap_minor).toBe(20_055);
  });

  it('hides baht estimates when FeeRate.system is missing, including for guests', async () => {
    feeFindOne.mockResolvedValue(null);
    const result = await service.rank({
      authenticated: false,
      items: [
        {
          url: 'https://shopee.co.th/product/1',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(result.estimates_visible).toBe(false);
    expect(result.items[0]).toMatchObject({
      status: 'matched',
      expected_cb_minor: null,
      net_pay_minor: null,
      competitor_estimates: [],
    });
  });

  it('never matches a programme the partner forbids cashback on (#2874), and keeps the rest of the rule', async () => {
    await service.rank({
      authenticated: false,
      items: [
        {
          url: 'https://shopee.co.th/product/1',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(offerFind.mock.calls[0][0]).toMatchObject({
      disabled: { $ne: true },
      status: { $nin: ['pending_review', 'rejected'] },
      partner_availability: { $ne: 'unavailable' },
      cashback_allowed: { $ne: false },
    });
  });

  it('computes จ่ายสุทธิ with conversion-net for a signed-in member', async () => {
    const result = await service.rank({
      authenticated: true,
      items: [
        {
          url: 'https://shopee.co.th/product/1',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(result.estimates_visible).toBe(true);
    expect(result.items[0].expected_cb_minor).toBe(7_000);
    expect(result.items[0].net_pay_minor).toBe(93_000);
    expect(result.items[0].max_cap_minor).toBe(20_000);
    expect(result.items[0].is_winner).toBe(true);
  });

  it('scopes catalog match to the member market so TH URLs cannot mint VN rows', async () => {
    const th = offerDoc({
      offer_id: 11,
      merchant_id: 22,
      offer_name: 'Lazada',
      offer_name_display: 'Lazada',
      lookup_value: 'lazada',
      countries_iso: ['TH'],
    });
    const vn = offerDoc({
      _id: { toString: () => 'offer-mongo-vn' },
      offer_id: 99,
      merchant_id: 88,
      offer_name: 'Lazada',
      offer_name_display: 'Lazada',
      lookup_value: 'lazada',
      countries_iso: ['VN'],
    });
    const serviceWithBoth = compareWith(
      {
        find: (filter: { $and?: { $or?: Record<string, any>[] }[] }) => {
          offerFind(filter);
          // #2186 — eligibility is an `$or` of the `is_global` flag and the
          // token `$in`, and it shares the filter with the brand-token `$or`
          // under `$and`. Both are `$or`s, which is exactly why they cannot be
          // spread as sibling keys.
          const allowed =
            (filter.$and ?? [])
              .flatMap((clause) => clause.$or ?? [])
              .find((arm) => arm.countries_iso)?.countries_iso.$in ?? [];
          const rows = [th, vn].filter((row) =>
            row.countries_iso.some((iso) => allowed.includes(iso)),
          );
          return {
            select: () => ({
              limit: () => ({
                lean: async () => rows,
              }),
            }),
          };
        },
      } as never,
      { findOne: () => ({ lean: feeFindOne }) } as never,
    );

    const result = await serviceWithBoth.rank({
      authenticated: true,
      country: 'TH',
      items: [
        {
          url: 'https://www.lazada.co.th/products/1',
          sticker_minor: 100_000,
        },
      ],
    });

    expect(offerFind).toHaveBeenCalledWith(
      expect.objectContaining({
        $and: expect.arrayContaining([
          {
            $or: [
              { is_global: true },
              {
                countries_iso: { $in: expect.arrayContaining(['TH']) },
              },
            ],
          },
        ]),
      }),
    );
    expect(result.items[0]).toMatchObject({
      catalog_offer_id: 11,
      merchant_id: 22,
    });
    expect(result.items[0].catalog_offer_id).not.toBe(99);
  });

  it('rejects duplicate client slots so two rows cannot share a winner mint URL', async () => {
    await expect(
      service.rank({
        authenticated: true,
        items: [
          { slot: 0, url: 'https://shopee.co.th/a', sticker_minor: 100_000 },
          { slot: 0, url: 'https://lazada.co.th/b', sticker_minor: 90_000 },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not mark a row mintable when the offer source is unknown', async () => {
    const unknownSource = compareWith(
      {
        find: () => ({
          select: () => ({
            limit: () => ({
              lean: async () => [offerDoc({ source: 'mystery-network' })],
            }),
          }),
        }),
      } as never,
      { findOne: () => ({ lean: feeFindOne }) } as never,
    );
    const result = await unknownSource.rank({
      authenticated: true,
      items: [
        { url: 'https://shopee.co.th/product/1', sticker_minor: 100_000 },
      ],
    });
    expect(result.items[0].mintable).toBe(false);
    expect(result.items[0].source).toBeNull();
    expect(result.items[0].is_winner).toBe(false);
  });

  it('rejects hosts that would require a scrape or SSRF fetch', async () => {
    const result = await service.rank({
      authenticated: true,
      items: [{ url: 'https://evil.example/item', sticker_minor: 100_000 }],
    });
    expect(result.items[0].status).toBe('invalid_url');
    expect(offerFind).not.toHaveBeenCalled();
  });

  it('adds Shopback competitor estimates on a GoGoCash slot without changing จ่ายสุทธิ', async () => {
    const result = await service.rank({
      authenticated: true,
      items: [
        {
          url: 'https://shopee.co.th/product/1',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(result.items[0]).toMatchObject({
      rate_source: 'gogocash',
      mintable: true,
      expected_cb_minor: 7_000,
      net_pay_minor: 93_000,
      is_winner: true,
    });
    expect(result.items[0].competitor_estimates).toEqual([
      {
        platform: 'shopback',
        rate_percent: 10,
        expected_cb_minor: 10_000,
        net_pay_minor: 90_000,
        as_of: '2026-08-31',
        caveat: 'in_app_only',
      },
    ]);
  });

  it('ranks a Shopback paste as non-mintable even when Shopback net is cheaper', async () => {
    const result = await service.rank({
      authenticated: true,
      items: [
        {
          url: 'https://shopback.co.th/shopee',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(result.items[0]).toMatchObject({
      status: 'matched',
      rate_source: 'shopback',
      brand_token: 'shopee',
      mintable: false,
      is_winner: false,
      expected_cb_minor: 7_000,
      net_pay_minor: 93_000,
      canonical_merchant_url: 'https://shopee.co.th',
    });
    expect(result.items[0].competitor_estimates).toEqual([
      {
        platform: 'shopback',
        rate_percent: 10,
        expected_cb_minor: 10_000,
        net_pay_minor: 90_000,
        as_of: '2026-08-31',
        caveat: 'in_app_only',
      },
    ]);
  });

  it('keeps the GoGoCash winner when a Shopback paste looks cheaper', async () => {
    const result = await service.rank({
      authenticated: true,
      items: [
        {
          slot: 0,
          url: 'https://shopee.co.th/product/1',
          sticker_minor: 100_000,
        },
        {
          slot: 1,
          url: 'https://shopback.co.th/shopee',
          sticker_minor: 100_000,
        },
      ],
    });
    expect(result.items.map((row) => row.is_winner)).toEqual([true, false]);
    expect(result.items[0].rate_source).toBe('gogocash');
    expect(result.items[1].rate_source).toBe('shopback');
    expect(result.items[1].mintable).toBe(false);
  });

  it('rejects an unknown Shopback path without querying the catalog', async () => {
    const result = await service.rank({
      authenticated: true,
      items: [
        { url: 'https://shopback.co.th/unknown', sticker_minor: 100_000 },
      ],
    });
    expect(result.items[0].status).toBe('invalid_url');
    expect(offerFind).not.toHaveBeenCalled();
  });

  it('omits competitor_estimates when the offer has no Shopback rate', async () => {
    const bare = compareWith(
      {
        find: () => ({
          select: () => ({
            limit: () => ({
              lean: async () => [offerDoc({ competitor_rates: [] })],
            }),
          }),
        }),
      } as never,
      { findOne: () => ({ lean: feeFindOne }) } as never,
    );
    const result = await bare.rank({
      authenticated: true,
      items: [
        { url: 'https://shopee.co.th/product/1', sticker_minor: 100_000 },
      ],
    });
    expect(result.items[0].competitor_estimates).toEqual([]);
  });

  it('matches a catalog shop_id even when the pasted URL is not a merchant origin', async () => {
    const shopId = '6a49f3e6ce2e0da81d6dc375';
    const byId = compareWith(
      {
        find: (...args: unknown[]) => {
          offerFind(...args);
          return {
            select: () => ({
              limit: () => ({
                lean: async () => [],
              }),
            }),
          };
        },
        findOne: (filter: { _id?: string }) => ({
          select: () => ({
            lean: async () =>
              filter._id === shopId
                ? offerDoc({
                    _id: { toString: () => shopId },
                    lookup_value: 'shopee',
                  })
                : null,
          }),
        }),
      } as never,
      { findOne: () => ({ lean: feeFindOne }) } as never,
    );
    const result = await byId.rank({
      authenticated: false,
      items: [
        {
          shop_id: shopId,
          url: 'https://preview.gogocash.co/shop/' + shopId,
          sticker_minor: 100_000,
        },
      ],
    });
    expect(offerFind).not.toHaveBeenCalled();
    expect(result.items[0]).toMatchObject({
      status: 'matched',
      shop_id: shopId,
      brand_token: 'shopee',
      mintable: true,
      expected_cb_minor: 7_000,
      canonical_merchant_url: 'https://shopee.co.th',
    });
  });

  // #3129 (founder decision, 2026-10-21): an offer with no member rate is
  // never ranked by the partner's rate. It is excluded from the rate ranking
  // (`zero_commission`, no estimate, never the winner), however high the
  // partner's own rate is.
  it('#3129 > given an offer with only a partner rate > then it is never ranked by it and never the winner', async () => {
    const memberShopId = '6a49f3e6ce2e0da81d6dc301';
    const partnerOnlyShopId = '6a49f3e6ce2e0da81d6dc302';
    const selects: string[] = [];
    const byId = compareWith(
      {
        find: () => ({
          select: () => ({ limit: () => ({ lean: async () => [] }) }),
        }),
        findOne: (filter: { _id?: string }) => ({
          select: (fields: string) => {
            selects.push(fields);
            return {
              lean: async () =>
                filter._id === memberShopId
                  ? offerDoc({
                      _id: { toString: () => memberShopId },
                      commission_store: 5,
                    })
                  : filter._id === partnerOnlyShopId
                    ? offerDoc({
                        _id: { toString: () => partnerOnlyShopId },
                        offer_id: 12,
                        commission_store: 0,
                        // 40% x 70% = 28% would beat the member's 5% by far.
                        commissions: [{ Commission: '40%' }],
                      })
                    : null,
            };
          },
        }),
      } as never,
      { findOne: () => ({ lean: feeFindOne }) } as never,
    );

    const result = await byId.rank({
      authenticated: true,
      items: [
        { slot: 0, shop_id: partnerOnlyShopId, sticker_minor: 100_000 },
        { slot: 1, shop_id: memberShopId, sticker_minor: 100_000 },
      ],
    });

    expect(result.items[0]).toMatchObject({
      slot: 0,
      status: 'zero_commission',
      expected_cb_minor: null,
      net_pay_minor: null,
      is_winner: false,
    });
    expect(result.items[1]).toMatchObject({
      slot: 1,
      status: 'matched',
      expected_cb_minor: 5_000,
      net_pay_minor: 95_000,
      is_winner: true,
    });
    // The rate is read from the member fields only.
    for (const fields of selects) {
      expect(fields.split(/\s+/)).toContain('product_type');
      expect(fields.split(/\s+/)).not.toContain('commissions');
    }
  });
});
