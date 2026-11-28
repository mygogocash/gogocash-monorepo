import { ExploreService } from './explore.service';
import type { InvolveXtraPort } from './involve-xtra.port';
import {
  xtraMemberRate,
  xtraPartnerFractionFloor,
} from './involve-xtra.mappers';

/**
 * Apply a Mongo projection string the way Mongoose does, so a test can prove
 * a raw partner `trackingLink` never reaches a public explore response.
 */
function applyMongoSelect(
  row: Record<string, unknown>,
  projection: string,
): Record<string, unknown> {
  const tokens = projection.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { ...row };
  if (tokens.every((token) => token.startsWith('-'))) {
    const kept = { ...row };
    for (const token of tokens) delete kept[token.slice(1)];
    return kept;
  }
  const kept: Record<string, unknown> = {};
  for (const field of ['_id', ...tokens]) {
    if (row[field] !== undefined) kept[field] = row[field];
  }
  return kept;
}

function chainModel(rows: unknown[], total: number) {
  let projection = '';
  const chain = {
    select: jest.fn((value: unknown) => {
      projection = String(value ?? '');
      return chain;
    }),
    sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () =>
      (rows as Record<string, unknown>[]).map((row) =>
        applyMongoSelect(row, projection),
      ),
    ),
  };
  return {
    find: jest.fn().mockReturnValue(chain),
    countDocuments: jest.fn().mockResolvedValue(total),
    __chain: chain,
  };
}

const NOW = new Date('2026-07-24T00:00:00Z');

function makeExplorePort(
  shopModel: ReturnType<typeof chainModel>,
  campaignModel: ReturnType<typeof chainModel>,
  feeModel?: { findOne: jest.Mock },
): InvolveXtraPort {
  return {
    async readSystemFeePercent() {
      if (!feeModel) return undefined;
      const fee = await feeModel.findOne().select('system').lean().exec();
      return (fee as { system?: unknown } | null)?.system as number | undefined;
    },
    countShops: (filter) => shopModel.countDocuments(filter),
    async findShops(filter, projection, sort, skip, limit) {
      shopModel.find(filter);
      shopModel.__chain.select(projection);
      shopModel.__chain.sort(sort);
      if (skip !== undefined) shopModel.__chain.skip(skip);
      shopModel.__chain.limit(limit);
      return shopModel.__chain.exec();
    },
    async findShopsUnpaged(filter, projection) {
      shopModel.find(filter);
      shopModel.__chain.select(projection);
      return shopModel.__chain.exec();
    },
    countCampaigns: (filter) => campaignModel.countDocuments(filter),
    async findCampaigns(filter, projection, sort, skip, limit) {
      campaignModel.find(filter);
      campaignModel.__chain.select(projection);
      campaignModel.__chain.sort(sort);
      campaignModel.__chain.skip(skip);
      campaignModel.__chain.limit(limit);
      return campaignModel.__chain.exec();
    },
    async upsertShop() {},
    async softDeleteShops() {
      return 0;
    },
    async upsertCampaign() {},
    async softDeleteCampaigns() {
      return 0;
    },
    async resolveOfferObjectId() {
      return null;
    },
  };
}

describe('ExploreService.listShops', () => {
  it('applies the active-window + country + default paging and cashback sort', async () => {
    const shopModel = chainModel([{ shopId: 1 }, { shopId: 2 }], 42);
    const campaignModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, campaignModel),
    );

    const res = await service.listShops({}, NOW);

    const filter = shopModel.find.mock.calls[0][0];
    expect(filter.source).toBe('involve_shopeextra');
    expect(filter.marketplace).toBe('shopee');
    expect(filter.active).toBe(true);
    // Default country Thailand — every known spelling, whole-string anchored
    // (M2: the app sends ISO-2 while Involve rows store full names).
    expect(String(filter.country)).toBe('/^(thailand|th)$/i');
    expect((filter.country as RegExp).test('Thailand')).toBe(true);
    expect((filter.country as RegExp).test('TH')).toBe(true);
    expect((filter.country as RegExp).test('Thailand2')).toBe(false);
    // Active-window $or includes now-cutoff.
    expect(filter.$or).toEqual(
      expect.arrayContaining([{ periodEnd: { $gte: NOW } }]),
    );
    // Default sort = highest cashback; _id breaks ties so page-by-page reads never repeat or skip a shop.
    expect(shopModel.__chain.sort).toHaveBeenCalledWith({
      cashbackRate: -1,
      _id: 1,
    });
    expect(shopModel.__chain.skip).toHaveBeenCalledWith(0);
    expect(shopModel.__chain.limit).toHaveBeenCalledWith(20);
    expect(res).toMatchObject({ page: 1, limit: 20, total: 42, totalPages: 3 });
    expect(res.data).toHaveLength(2);
  });

  it('adds shopType / cashbackMin / search filters and honors sort=latest + paging', async () => {
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    await service.listShops(
      {
        shopType: 'mall',
        cashbackMin: 0.02,
        search: 'alpha',
        sort: 'latest',
        page: 2,
        limit: 10,
      },
      NOW,
    );

    const filter = shopModel.find.mock.calls[0][0];
    expect(filter.shopType).toBe('mall');
    // 0.02 is a member fraction. At the 30% fallback the stored partner
    // fraction has to clear 0.02 / 0.7.
    expect(filter.cashbackRate).toEqual({
      $gte: xtraPartnerFractionFloor(0.02, 30),
    });
    expect(String(filter.shopName)).toContain('alpha');
    expect(shopModel.__chain.sort).toHaveBeenCalledWith({
      syncedAt: -1,
      _id: 1,
    });
    expect(shopModel.__chain.skip).toHaveBeenCalledWith(10); // (page2-1)*limit10
    expect(shopModel.__chain.limit).toHaveBeenCalledWith(10);
  });

  it('escapes regex metacharacters in search', async () => {
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    await service.listShops({ search: 'a.*b' }, NOW);

    const filter = shopModel.find.mock.calls[0][0];
    // The '.*' must be escaped, not treated as a wildcard.
    expect((filter.shopName as RegExp).source).toContain('a\\.\\*b');
  });

  // #503 — scope the rail to a single platform brand's shops.
  it('filters by platformOfferId (offerId) when given', async () => {
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );
    const platformId = '6a49f3e6ce2e0da81d6dc375';

    await service.listShops({ platformOfferId: platformId }, NOW);

    const filter = shopModel.find.mock.calls[0][0];
    expect(String(filter.offerId)).toBe(platformId);
  });

  it('omits the offerId filter when no platformOfferId is given', async () => {
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    await service.listShops({}, NOW);

    expect(shopModel.find.mock.calls[0][0].offerId).toBeUndefined();
  });

  // GoGoLink Option A — exact shopId lookup for Shopee product URLs.
  it('filters by exact numeric shopId when given', async () => {
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    await service.listShops({ shopId: 2422275 }, NOW);

    expect(shopModel.find.mock.calls[0][0].shopId).toBe(2422275);
  });

  it('omits the shopId filter when shopId is absent', async () => {
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    await service.listShops({}, NOW);

    expect(shopModel.find.mock.calls[0][0].shopId).toBeUndefined();
  });
});

describe('ExploreService.listDeals', () => {
  it('filters active campaigns by category with the date window', async () => {
    const campaignModel = chainModel([{ campaignBannerId: 5 }], 1);
    const service = new ExploreService(
      makeExplorePort(chainModel([], 0), campaignModel),
    );

    const res = await service.listDeals({ category: 'fashion' }, NOW);

    const filter = campaignModel.find.mock.calls[0][0];
    expect(filter.source).toBe('involve_campaigns');
    expect(filter.categoryKey).toBe('fashion');
    expect(filter.$or).toEqual(
      expect.arrayContaining([{ dateEnd: { $gte: NOW } }]),
    );
    expect(res).toMatchObject({ page: 1, limit: 20, total: 1, totalPages: 1 });
  });

  // #503 — scope the rail to a single platform brand's deals.
  it('filters by platformOfferId (offerId) when given', async () => {
    const campaignModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(chainModel([], 0), campaignModel),
    );
    const platformId = '6a49f3e6ce2e0da81d6dc375';

    await service.listDeals({ platformOfferId: platformId }, NOW);

    const filter = campaignModel.find.mock.calls[0][0];
    expect(String(filter.offerId)).toBe(platformId);
  });

  it('omits the offerId filter when no platformOfferId is given', async () => {
    const campaignModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(chainModel([], 0), campaignModel),
    );

    await service.listDeals({}, NOW);

    expect(campaignModel.find.mock.calls[0][0].offerId).toBeUndefined();
  });

  // #1912 item 2 — vouchers from every configured market share one collection,
  // so the deal surface MUST scope by market or a VN voucher renders in TH.
  //
  // #1919 review follow-up: the predicate is an EXACT value, not a
  // case-insensitive regex. `involve_campaigns.country` is written only by
  // `mapCampaignRow(row, market)` from the fixed Xtra market table, so the
  // stored set is closed and equality is the correct match — and equality is
  // the only form the `{source:1, country:1, active:1}` index can actually
  // serve (Mongo derives no index bounds from an `/…/i` regex). `listShops`
  // deliberately stays a regex: `involve_shops.country` is copied from the
  // PROVIDER row, so its stored spelling is not ours to canonicalise.
  it('scopes to Thailand by default with an index-usable exact match', async () => {
    const campaignModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(chainModel([], 0), campaignModel),
    );

    await service.listDeals({}, NOW);

    const filter = campaignModel.find.mock.calls[0][0];
    expect(filter.country).toBe('Thailand');
    expect(filter.country).not.toBeInstanceOf(RegExp);
    // The other three index fields stay equality predicates too, so all of
    // `{source, country, active}` can be used as bounds.
    expect(filter.source).toBe('involve_campaigns');
    expect(filter.active).toBe(true);
  });

  it('resolves every spelling of a supported market to its stored label', async () => {
    for (const spelling of ['VN', 'vn', 'Vietnam', 'vietnam', ' VN ']) {
      const campaignModel = chainModel([], 0);
      const service = new ExploreService(
        makeExplorePort(chainModel([], 0), campaignModel),
      );

      await service.listDeals({ country: spelling }, NOW);

      expect(campaignModel.find.mock.calls[0][0].country).toBe('Vietnam');
    }
  });

  // #1919 review follow-up — `/explore/deals` is public and unauthenticated, so
  // the query param is the ONLY market signal. A market Involve Xtra does not
  // serve must degrade to an empty surface; falling back to the default market
  // would leak Thai vouchers into a non-TH session, which is the mirror image
  // of the bug #1912 item 2 set out to fix.
  it('returns an empty envelope for a market Xtra does not serve, never Thai deals', async () => {
    const campaignModel = chainModel([{ campaignBannerId: 5 }], 1);
    const service = new ExploreService(
      makeExplorePort(chainModel([], 0), campaignModel),
    );

    const res = await service.listDeals(
      { country: 'SG', page: 3, limit: 5 },
      NOW,
    );

    // No fallback query at all — not a Thailand-scoped one, not any one.
    expect(campaignModel.find).not.toHaveBeenCalled();
    expect(campaignModel.countDocuments).not.toHaveBeenCalled();
    expect(res).toEqual({
      page: 3,
      limit: 5,
      total: 0,
      totalPages: 0,
      data: [],
    });
  });

  // A supported market that simply has no campaigns yet must look the same to
  // the client: 200 with an empty page, not an error and not another market's
  // rows.
  it('returns an empty envelope for a supported market with no rows yet', async () => {
    const campaignModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(chainModel([], 0), campaignModel),
    );

    const res = await service.listDeals({ country: 'PH' }, NOW);

    expect(campaignModel.find.mock.calls[0][0].country).toBe('Philippines');
    expect(res).toEqual({
      page: 1,
      limit: 20,
      total: 0,
      totalPages: 0,
      data: [],
    });
  });
});

describe('ExploreService.listShops lowest_cashback (design mix shop page)', () => {
  it("honors sort=lowest_cashback (the shop page's lowest-to-highest sort), ties broken by _id", async () => {
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    await service.listShops({ sort: 'lowest_cashback' }, NOW);

    expect(shopModel.__chain.sort).toHaveBeenCalledWith({
      cashbackRate: 1,
      _id: 1,
    });
  });

  it('returns shops ordered by the member rate, highest first, cut and never the raw partner fraction', async () => {
    const shopModel = chainModel(
      [
        { _id: 'low', shopId: 1, shopName: 'Low', cashbackRate: 0.015 },
        { _id: 'high', shopId: 2, shopName: 'High', cashbackRate: 0.042 },
      ],
      2,
    );
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    const res = await service.listShops({ sort: 'highest_cashback' }, NOW);

    expect(res.data.map((row) => row.shopId)).toEqual([2, 1]);
    expect(res.data[0].cashbackRate).toBe(xtraMemberRate(0.042, 30));
    expect(res.data[0].cashbackRate).toBe(0.0294);
    // 1.5% x 0.7 = 1.05, cut, fraction 0.0105. Not the raw 0.015.
    expect(res.data[1].cashbackRate).toBe(0.0105);
    expect(shopModel.__chain.sort).toHaveBeenCalledWith({
      cashbackRate: -1,
      _id: 1,
    });
  });

  it('lowest_cashback orders by the member rate, lowest first', async () => {
    const shopModel = chainModel(
      [
        { _id: 'high', shopId: 2, cashbackRate: 0.042 },
        { _id: 'low', shopId: 1, cashbackRate: 0.015 },
      ],
      2,
    );
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    const res = await service.listShops({ sort: 'lowest_cashback' }, NOW);

    expect(res.data.map((row) => row.shopId)).toEqual([1, 2]);
    expect(res.data[0].cashbackRate).toBe(0.0105);
  });

  it('reads Fee Structure for the min-rate floor (25% fee, members keep 75%)', async () => {
    const exec = jest.fn().mockResolvedValue({ system: 25 });
    const lean = jest.fn().mockReturnValue({ exec });
    const select = jest.fn().mockReturnValue({ lean });
    const feeRateModel = { findOne: jest.fn().mockReturnValue({ select }) };
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0), feeRateModel),
    );

    await service.listShops({ cashbackMin: 0.02 }, NOW);

    expect(shopModel.find.mock.calls[0][0].cashbackRate).toEqual({
      $gte: xtraPartnerFractionFloor(0.02, 25),
    });
  });
});

/**
 * Saved shops — `GET /saved/shops` joins the member's saved Involve shop ids
 * through this read, so a saved row renders exactly like a `/explore/shops`
 * row: the same public projection (never `trackingLink`), the same servable
 * filter, and the member's saved order rather than a cashback sort.
 */
describe('ExploreService.listShopsByIds', () => {
  const LIVE_A = {
    _id: 'row-a',
    shopId: 101,
    shopName: 'Alpha',
    cashbackRate: 0.05,
    offerId: 'offer-1',
    trackingLink: 'https://invol.co/aff_a',
  };
  const LIVE_B = {
    _id: 'row-b',
    shopId: 202,
    shopName: 'Bravo',
    cashbackRate: 0.02,
    offerId: 'offer-1',
    trackingLink: 'https://invol.co/aff_b',
  };

  it('listShopsByIds > given saved ids > then returns the live public rows in the given order', async () => {
    // Mongo returns rows in its own order; the saved order must win.
    const shopModel = chainModel([LIVE_A, LIVE_B], 2);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    const rows = await service.listShopsByIds([202, 999, 101], undefined, NOW);

    expect(rows.map((row) => row.shopId)).toEqual([202, 101]);
    expect(rows[0]).toEqual({
      _id: 'row-b',
      shopId: 202,
      shopName: 'Bravo',
      cashbackRate: xtraMemberRate(0.02, 30),
      offerId: 'offer-1',
    });
    expect(JSON.stringify(rows)).not.toContain('trackingLink');
  });

  it('listShopsByIds > given a country > then applies the same servable filter as listShops, scoped to the ids', async () => {
    const shopModel = chainModel([], 0);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    await service.listShopsByIds([101, 202], 'VN', NOW);

    const filter = shopModel.find.mock.calls[0][0];
    expect(filter.shopId).toEqual({ $in: [101, 202] });
    expect(filter.source).toBe('involve_shopeextra');
    expect(filter.marketplace).toBe('shopee');
    expect(filter.active).toBe(true);
    expect((filter.country as RegExp).test('Vietnam')).toBe(true);
    expect((filter.country as RegExp).test('Thailand')).toBe(false);
    expect(filter.$or).toEqual(
      expect.arrayContaining([{ periodEnd: { $gte: NOW } }]),
    );
    expect(String(shopModel.__chain.select.mock.calls[0][0])).not.toContain(
      'trackingLink',
    );
  });

  it('listShopsByIds > given no ids > then answers empty without a query', async () => {
    const shopModel = chainModel([LIVE_A], 1);
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    await expect(service.listShopsByIds([], undefined, NOW)).resolves.toEqual(
      [],
    );
    expect(shopModel.find).not.toHaveBeenCalled();
  });
});

/**
 * #3130 — `/explore/shops` and `/explore/deals` are unauthenticated. The raw
 * partner `trackingLink` carries no member tag, so a purchase through it
 * credits no member and the link can be passed around outside GoGoCash. Shop
 * Now goes through `POST /involve/xtra-click`, which reads the link from the
 * database itself, so neither public projection needs it.
 */
describe('ExploreService raw partner link (#3130)', () => {
  const RAW_XTRA_LINK = 'https://invol.co/aff_x';

  function projectionOf(model: ReturnType<typeof chainModel>): string[] {
    return String(model.__chain.select.mock.calls[0][0]).split(/\s+/);
  }

  it('listShops > given a stored row with a trackingLink > then the page never carries it', async () => {
    const shopModel = chainModel(
      [
        {
          shopId: 2422275,
          shopName: 'OPA Official',
          cashbackRate: 0.7147,
          trackingLink: RAW_XTRA_LINK,
          offerId: 'offer-shopee',
        },
      ],
      1,
    );
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    const res = await service.listShops({}, NOW);

    expect(res.data).toEqual([
      {
        shopId: 2422275,
        shopName: 'OPA Official',
        cashbackRate: xtraMemberRate(0.7147, 30),
        offerId: 'offer-shopee',
      },
    ]);
    expect(projectionOf(shopModel)).not.toContain('trackingLink');
    expect(JSON.stringify(res)).not.toContain('trackingLink');
    expect(JSON.stringify(res)).not.toContain('invol.co');
  });

  it('listDeals > given a stored campaign with a trackingLink > then the page never carries it', async () => {
    const campaignModel = chainModel(
      [
        {
          campaignName: 'Shopee voucher',
          voucherCode: 'SAVE',
          trackingLink: RAW_XTRA_LINK,
          offerId: 'offer-shopee',
        },
      ],
      1,
    );
    const service = new ExploreService(
      makeExplorePort(chainModel([], 0), campaignModel),
    );

    const res = await service.listDeals({}, NOW);

    expect(res.data).toEqual([
      {
        campaignName: 'Shopee voucher',
        voucherCode: 'SAVE',
        offerId: 'offer-shopee',
      },
    ]);
    expect(projectionOf(campaignModel)).not.toContain('trackingLink');
    expect(JSON.stringify(res)).not.toContain('trackingLink');
    expect(JSON.stringify(res)).not.toContain('invol.co');
  });

  // #2587 — the GoGoLink server resolver's coverage check. Internal only: the
  // resolver reads `trackingLink` for presence and never returns it.
  it('findShopCoverage (internal, GoGoLink) reads trackingLink with the public filter', async () => {
    const shopModel = chainModel(
      [
        {
          shopId: 2422275,
          shopName: 'OPA Official',
          cashbackRate: 0.7147,
          trackingLink: RAW_XTRA_LINK,
          offerId: 'offer-shopee',
        },
      ],
      1,
    );
    const service = new ExploreService(
      makeExplorePort(shopModel, chainModel([], 0)),
    );

    const row = await service.findShopCoverage(2422275, NOW);

    expect(row).toEqual({
      shopId: 2422275,
      shopName: 'OPA Official',
      cashbackRate: 0.7147,
      trackingLink: RAW_XTRA_LINK,
      offerId: 'offer-shopee',
    });
    const filter = shopModel.find.mock.calls[0][0];
    expect(filter.shopId).toBe(2422275);
    expect(filter.source).toBe('involve_shopeextra');
    expect(filter.marketplace).toBe('shopee');
    expect(filter.active).toBe(true);
    expect(String(filter.country)).toBe('/^(thailand|th)$/i');
    expect(filter.$or).toEqual(
      expect.arrayContaining([{ periodEnd: { $gte: NOW } }]),
    );
    expect(projectionOf(shopModel)).toContain('trackingLink');
    expect(shopModel.__chain.skip).not.toHaveBeenCalled();
    expect(shopModel.__chain.limit).toHaveBeenCalledWith(1);
  });

  it('findShopCoverage resolves null when no active row matches', async () => {
    const service = new ExploreService(
      makeExplorePort(chainModel([], 0), chainModel([], 0)),
    );

    await expect(service.findShopCoverage(1, NOW)).resolves.toBeNull();
  });
});
