import { Logger } from '@nestjs/common';

import { RAW_PARTNER_LINK_FIELDS } from 'src/offer/public-offer-fields';

import {
  fetchGoLinkPreview,
  type GoLinkPreviewNetworkResponse,
} from './golink-preview.service';
import type { GoLinkOpenGraphPreview } from './golink-preview.util';
import { GolinkResolveService } from './golink-resolve.service';
import { MongoGolinkAdapter } from './golink.mongo.adapter';

/*
 * #2587 slice 1 — one resolver, server-side. These pin the decision the
 * customer app used to make on its own (golinkResolve.ts +
 * useGoLinkResolution.ts), status by status, plus the merchant_domains
 * identity the client never had.
 */

type Row = Record<string, unknown>;

const SHOPEE = {
  _id: { toString: () => 'offer-shopee' },
  offer_id: 5031,
  merchant_id: 103877,
  source: 'involve',
  offer_name: 'Shopee',
  offer_name_display: 'Shopee',
  lookup_value: 'shopee',
  commission_store: 0.29,
  logo: 'shopee.png',
};
const SHOPEE_KOL = {
  ...SHOPEE,
  _id: { toString: () => 'offer-shopee-kol' },
  offer_id: 5030,
  offer_name_display: 'Shopee TH (KOL) - CPS',
};
const OPPO = {
  _id: { toString: () => 'offer-oppo' },
  offer_id: 7001,
  merchant_id: 8001,
  source: 'accesstrade',
  offer_name: 'OPPO TH – CPS',
  offer_name_display: 'OPPO TH – CPS',
  commission_store: '4.2',
};
const JD_CENTRAL = {
  _id: { toString: () => 'offer-jd-central' },
  offer_id: 7100,
  merchant_id: 8100,
  source: 'involve',
  offer_name: 'JD Central',
  offer_name_display: 'JD Central',
  commission_store: 3,
};

const PREVIEW: GoLinkOpenGraphPreview = {
  title: null,
  imageUrl: null,
  description: null,
  price: null,
  resolvedUrl: null,
};

function build(
  options: {
    tokenRows?: Row[];
    domainRows?: Row[];
    catalogError?: Error;
    xtraRows?: Row[];
    xtraError?: Error;
  } = {},
) {
  const filters: Row[] = [];
  const projections: string[] = [];
  const offerModel = {
    find: (filter: Row) => {
      filters.push(filter);
      const isDomain = 'merchant_domains' in filter;
      return {
        select: (projection: string) => {
          projections.push(projection);
          return {
            limit: () => ({
              lean: async () => {
                if (options.catalogError) throw options.catalogError;
                return isDomain
                  ? (options.domainRows ?? [])
                  : (options.tokenRows ?? []);
              },
            }),
          };
        },
      };
    },
  };
  // #3130 — the internal coverage read, not the public `listShops` (whose
  // projection no longer carries `trackingLink`).
  const findShopCoverage = jest.fn(async (_shopId: number) => {
    if (options.xtraError) throw options.xtraError;
    return options.xtraRows?.[0] ?? null;
  });
  const service = new GolinkResolveService(
    new MongoGolinkAdapter(offerModel as never),
    {
      findShopCoverage,
      memberRateFeePercent: async () => 30,
    } as never,
  );
  return { service, filters, projections, findShopCoverage };
}

function preview(resolvedUrl: string | null) {
  return Promise.resolve({ ...PREVIEW, resolvedUrl });
}

describe('GolinkResolveService.resolve', () => {
  it('matches the shortest catalog name for a marketplace host', async () => {
    const { service, filters } = build({ tokenRows: [SHOPEE_KOL, SHOPEE] });
    const decision = await service.resolve('https://shopee.co.th/', {
      country: 'TH',
      preview: preview(null),
    });
    expect(decision).toMatchObject({
      status: 'matched',
      reason: 'catalog_match',
      brand_token: 'shopee',
      was_short_link: false,
      offer: {
        _id: 'offer-shopee',
        offer_id: 5031,
        merchant_id: 103877,
        source: 'involve',
        commission_store: 0.29,
        isXtra: false,
      },
    });
    // The token query is scoped to the member's catalog market.
    const tokenFilter = filters.find((f) => !('merchant_domains' in f));
    expect(JSON.stringify(tokenFilter)).toContain('TH');
    // Main's shared liveness rule, the #2874 cashback guard included.
    expect(tokenFilter).toMatchObject({
      disabled: { $ne: true },
      cashback_allowed: { $ne: false },
    });
  });

  it('matches a brand site the preview allowlist does not know', async () => {
    const { service } = build({ tokenRows: [OPPO] });
    const decision = await service.resolve('https://www.oppo.com/th/', {
      country: 'TH',
      preview: preview(null),
    });
    expect(decision).toMatchObject({
      status: 'matched',
      reason: 'catalog_match',
      brand_token: 'oppo',
      offer: {
        _id: 'offer-oppo',
        source: 'accesstrade',
        commission_store: '4.2',
      },
    });
  });

  it('prefers reviewed merchant_domains identity over a name guess', async () => {
    const { service, filters } = build({
      domainRows: [JD_CENTRAL],
      tokenRows: [],
    });
    // `jd` is too short to be a brand token: without merchant_domains this
    // paste would match nothing (or worse, JD Sports by name).
    const decision = await service.resolve('https://www.jd.co.th/item/1', {
      country: 'TH',
      preview: preview(null),
    });
    expect(decision).toMatchObject({
      status: 'matched',
      reason: 'merchant_domain_match',
      brand_token: null,
      offer: { _id: 'offer-jd-central' },
    });
    const domainFilter = filters.find((f) => 'merchant_domains' in f);
    expect(domainFilter?.merchant_domains).toEqual({
      $in: ['jd.co.th', 'www.jd.co.th'],
    });
  });

  it('refuses an ambiguous merchant_domains claim', async () => {
    const { service } = build({
      domainRows: [SHOPEE, SHOPEE_KOL],
      tokenRows: [],
    });
    const decision = await service.resolve('https://konvy.com/', {
      preview: preview(null),
    });
    expect(decision).toMatchObject({
      status: 'unmatched',
      reason: 'no_catalog_match',
      brand_token: 'konvy',
    });
  });

  it('settles unmatched with the reason when nothing matches', async () => {
    const { service } = build();
    await expect(
      service.resolve('https://www.watsons.co.th/', { preview: preview(null) }),
    ).resolves.toMatchObject({
      status: 'unmatched',
      reason: 'no_catalog_match',
      brand_token: 'watsons',
      offer: null,
    });
    await expect(
      service.resolve('https://jd.co.th/', { preview: preview(null) }),
    ).resolves.toMatchObject({
      status: 'unmatched',
      reason: 'no_brand_token',
      brand_token: null,
    });
  });

  it('rejects an unjudgeable URL as invalid_url', async () => {
    const { service, filters } = build();
    await expect(
      service.resolve('https://127.0.0.1/', { preview: preview(null) }),
    ).resolves.toMatchObject({ status: 'invalid_url', reason: 'invalid_url' });
    expect(filters).toHaveLength(0);
  });

  it('never waits on the walk for an ordinary paste', async () => {
    const { service } = build({ tokenRows: [SHOPEE] });
    const never = new Promise<GoLinkOpenGraphPreview>(() => undefined);
    await expect(
      service.resolve('https://shopee.co.th/', { preview: never }),
    ).resolves.toMatchObject({ status: 'matched' });
  });

  describe('redirect-only short links (#1410)', () => {
    it('fails closed when the walk did not resolve', async () => {
      const { service } = build({ tokenRows: [SHOPEE] });
      await expect(
        service.resolve('https://s.shopee.co.th/8KpFUUfV1s', {
          preview: preview(null),
        }),
      ).resolves.toMatchObject({
        status: 'link_unresolved',
        reason: 'short_link_unresolved',
        brand_token: 'shopee',
        was_short_link: true,
        offer: null,
      });
    });

    it('fails closed when the walk echoed another short link', async () => {
      const { service } = build({ tokenRows: [SHOPEE] });
      await expect(
        service.resolve('https://s.shopee.co.th/8KpFUUfV1s', {
          preview: preview('https://s.shopee.co.th/8KpFUUfV1s'),
        }),
      ).resolves.toMatchObject({ status: 'link_unresolved' });
    });

    it('judges the expanded shop link and matches the parent', async () => {
      const { service, findShopCoverage } = build({ tokenRows: [SHOPEE] });
      await expect(
        service.resolve('https://s.shopee.co.th/abc', {
          country: 'TH',
          preview: preview('https://shopee.co.th/opaanlp'),
        }),
      ).resolves.toMatchObject({
        status: 'matched',
        reason: 'catalog_match',
        was_short_link: true,
      });
      expect(findShopCoverage).not.toHaveBeenCalled();
    });
  });

  describe('ShopeeFood links (#4951)', () => {
    // ShopeeFood is a separate programme from the Shopee marketplace: a Shopee
    // marketplace link cannot track a food order, so these are refused before
    // any catalog read and nothing is minted (#2615 step 2).
    // The hop #2615 recorded after spf.shopee.co.th/2gB3DolGuT.
    const MMP_FOOD =
      'https://mmp.shopee.co.th/mmp/v1/uls_click?brandId=0&merchantId=12590197' +
      '&storeId=10333767&mmp_pid=an_15310100007&shareChannel=copy_link' +
      '&restaurantId=null&utm_medium=affiliate_food&utm_source=an_15310100007' +
      '&utm_campaign=food_abc123';
    const MMP_MARKETPLACE =
      'https://mmp.shopee.co.th/mmp/v1/uls_click?mmp_pid=an_15310100007' +
      '&utm_medium=affiliates&utm_source=an_15310100007';

    it.each([
      'https://spf.shopee.co.th/2gB3DolGuT',
      'https://shopee.co.th/now-food/shop/1234567',
      'https://www.shopee.co.th/now-food',
      MMP_FOOD,
    ])('refuses %s as not supported, before any catalog read', async (url) => {
      const { service, filters, findShopCoverage } = build({
        tokenRows: [SHOPEE],
        domainRows: [SHOPEE],
      });
      await expect(
        service.resolve(url, { country: 'TH', preview: preview(null) }),
      ).resolves.toEqual({
        status: 'unmatched',
        reason: 'shopee_food_not_supported',
        brand_token: 'shopee',
        was_short_link: false,
        offer: null,
      });
      expect(filters).toHaveLength(0);
      expect(findShopCoverage).not.toHaveBeenCalled();
    });

    it.each([
      'https://shopee.co.th/now-food/shop/1234567',
      'https://spf.shopee.co.th/2gB3DolGuT',
      MMP_FOOD,
    ])(
      'refuses a Shopee short link whose destination is %s',
      async (destination) => {
        const { service, filters, findShopCoverage } = build({
          tokenRows: [SHOPEE],
          domainRows: [SHOPEE],
        });
        await expect(
          service.resolve('https://s.shopee.co.th/8KpFUUfV1s', {
            country: 'TH',
            preview: preview(destination),
          }),
        ).resolves.toEqual({
          status: 'unmatched',
          reason: 'shopee_food_not_supported',
          brand_token: 'shopee',
          was_short_link: true,
          offer: null,
        });
        // Only the token lookup that starts before the walk; no merchant
        // domain read and no Xtra read for the destination.
        expect(filters.some((f) => 'merchant_domains' in f)).toBe(false);
        expect(findShopCoverage).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['https://shopee.co.th/', null, 'matched', 'catalog_match', false],
      [
        'https://shopee.co.th/search?keyword=now-food',
        null,
        'matched',
        'catalog_match',
        false,
      ],
      [
        'https://shopee.co.th/now-foodie-shop',
        null,
        'matched',
        'catalog_match',
        false,
      ],
      [
        'https://shopee.co.th/product/123/456',
        null,
        'product_not_covered',
        'no_xtra_coverage',
        false,
      ],
      [
        'https://s.shopee.co.th/abc',
        'https://shopee.co.th/opaanlp',
        'matched',
        'catalog_match',
        true,
      ],
      [
        'https://shp.ee/abc',
        'https://shopee.co.th/opaanlp',
        'matched',
        'catalog_match',
        true,
      ],
      [MMP_MARKETPLACE, null, 'matched', 'catalog_match', false],
      [
        'https://s.shopee.co.th/abc',
        MMP_MARKETPLACE,
        'matched',
        'catalog_match',
        true,
      ],
    ])(
      'still judges the Shopee marketplace link %s as before',
      async (url, resolvedUrl, status, reason, wasShortLink) => {
        const { service } = build({ tokenRows: [SHOPEE] });
        await expect(
          service.resolve(url, {
            country: 'TH',
            preview: preview(resolvedUrl),
          }),
        ).resolves.toMatchObject({
          status,
          reason,
          brand_token: 'shopee',
          was_short_link: wasShortLink,
        });
      },
    );
  });

  describe('ShopeeFood through the real redirect walk (#4951)', () => {
    // The preview walk itself (`fetchGoLinkPreview`) over a fake network, so
    // the resolver judges what the walk really hands back. #2615: the real
    // spf link redirects on to an allow-listed mmp.shopee.co.th hop, and the
    // walk follows up to five redirects.
    const SHORT = 'https://s.shopee.co.th/8KpFUUfV1s';
    const SPF = 'https://spf.shopee.co.th/2gB3DolGuT';
    const MMP_FOOD =
      'https://mmp.shopee.co.th/mmp/v1/uls_click?storeId=10333767' +
      '&utm_medium=affiliate_food&utm_source=an_15310100007&utm_campaign=food_abc123';
    const MMP_MARKETPLACE =
      'https://mmp.shopee.co.th/mmp/v1/uls_click?utm_medium=affiliates' +
      '&utm_source=an_15310100007';
    const SHOP_PAGE = 'https://shopee.co.th/opaanlp';

    function hop(location?: string): GoLinkPreviewNetworkResponse {
      return {
        statusCode: location ? 302 : 200,
        headers: { location },
        body: (async function* () {
          yield Buffer.from('<meta property="og:title" content="Page" />');
        })(),
        dispose: () => undefined,
      };
    }

    /** A walk from `url` over these answers, in order. */
    function walk(url: string, answers: GoLinkPreviewNetworkResponse[]) {
      const queue = [...answers];
      const requested: string[] = [];
      const promise = fetchGoLinkPreview(url, {
        resolve: async () => [{ address: '93.184.216.34', family: 4 }],
        request: async (target) => {
          requested.push(target.toString());
          const next = queue.shift();
          if (!next) throw new Error('Unexpected preview request');
          return next;
        },
      });
      return { promise, requested };
    }

    it.each([
      [
        'spf, then the food mmp hop, then a shop page',
        [hop(SPF), hop(MMP_FOOD), hop(SHOP_PAGE), hop()],
      ],
      [
        'spf, then the food mmp hop, which serves a page',
        [hop(SPF), hop(MMP_FOOD), hop()],
      ],
      [
        'the food mmp hop, then a shop page',
        [hop(MMP_FOOD), hop(SHOP_PAGE), hop()],
      ],
    ])(
      'refuses a short link that walks through %s, and fetches no food hop',
      async (_label, answers) => {
        const { service, findShopCoverage } = build({
          tokenRows: [SHOPEE],
          domainRows: [SHOPEE],
        });
        const { promise, requested } = walk(SHORT, answers);
        await expect(
          service.resolve(SHORT, { country: 'TH', preview: promise }),
        ).resolves.toEqual({
          status: 'unmatched',
          reason: 'shopee_food_not_supported',
          brand_token: 'shopee',
          was_short_link: true,
          offer: null,
        });
        // The walk stops at the first ShopeeFood hop without requesting it.
        expect(requested).toEqual([SHORT]);
        expect(findShopCoverage).not.toHaveBeenCalled();
      },
    );

    it('still matches a short link that walks through an ordinary Shopee mmp hop', async () => {
      const { service } = build({ tokenRows: [SHOPEE] });
      const { promise, requested } = walk(SHORT, [
        hop(MMP_MARKETPLACE),
        hop(SHOP_PAGE),
        hop(),
      ]);
      await expect(
        service.resolve(SHORT, { country: 'TH', preview: promise }),
      ).resolves.toMatchObject({
        status: 'matched',
        reason: 'catalog_match',
        was_short_link: true,
      });
      expect(requested).toEqual([SHORT, MMP_MARKETPLACE, SHOP_PAGE]);
    });
  });

  describe('Shopee TH product coverage', () => {
    const PRODUCT = 'https://shopee.co.th/opaanlp/12700335/43081183143';

    it('matches an Xtra shop row with its boosted rate', async () => {
      const { service, findShopCoverage } = build({
        tokenRows: [SHOPEE],
        xtraRows: [
          {
            shopId: 12700335,
            shopName: 'OPA Official',
            cashbackRate: 0.7147,
            trackingLink: 'https://invol.co/aff_x',
            offerId: 'offer-shopee',
          },
        ],
      });
      const decision = await service.resolve('https://s.shopee.co.th/abc', {
        country: 'TH',
        preview: preview(PRODUCT),
      });
      expect(findShopCoverage).toHaveBeenCalledWith(12700335);
      expect(decision).toMatchObject({
        status: 'matched',
        reason: 'xtra_shop_match',
        offer: {
          _id: 'offer-shopee',
          offer_id: 5031,
          merchant_id: 103877,
          offer_name: 'Shopee',
          offer_name_display: 'OPA Official',
          commission_store: 50.02,
          isXtra: true,
          xtraShopId: 12700335,
        },
      });
      // #3130 — POST /golink/preview is public. The member-tagged link is
      // built by POST /involve/xtra-click from the database row instead.
      expect(decision?.offer).not.toHaveProperty('tracking_link');
      expect(JSON.stringify(decision)).not.toContain('invol.co');
    });

    it('shows the boosted rate cut to 2 decimals, never rounded (#3106)', async () => {
      const { service } = build({
        tokenRows: [SHOPEE],
        xtraRows: [
          {
            shopId: 12700335,
            shopName: 'OPA Official',
            cashbackRate: 0.012489,
            trackingLink: 'https://invol.co/aff_x',
            offerId: 'offer-shopee',
          },
        ],
      });
      const decision = await service.resolve('https://s.shopee.co.th/abc', {
        country: 'TH',
        preview: preview(PRODUCT),
      });
      // 0.012489 is 1.2489%. Times 0.7 is 0.87423, cut to 0.87.
      expect(decision?.offer).toMatchObject({ commission_store: 0.87 });
    });

    it('does not call a shop row without a tracking link coverage', async () => {
      const { service } = build({
        tokenRows: [SHOPEE],
        xtraRows: [
          {
            shopId: 12700335,
            shopName: 'OPA Official',
            cashbackRate: 0.7147,
            offerId: 'offer-shopee',
          },
        ],
      });
      await expect(
        service.resolve(PRODUCT, { country: 'TH', preview: preview(null) }),
      ).resolves.toMatchObject({
        status: 'product_not_covered',
        reason: 'no_xtra_coverage',
        offer: null,
      });
    });

    it('never falls back to the parent campaign for an uncovered product', async () => {
      const { service } = build({ tokenRows: [SHOPEE], xtraRows: [] });
      await expect(
        service.resolve(PRODUCT, { country: 'TH', preview: preview(null) }),
      ).resolves.toMatchObject({
        status: 'product_not_covered',
        reason: 'no_xtra_coverage',
        offer: null,
      });
    });

    it('keeps a failed Xtra lookup apart from "no coverage"', async () => {
      const { service } = build({
        tokenRows: [SHOPEE],
        xtraError: new Error('mongo blip'),
      });
      await expect(
        service.resolve(PRODUCT, { country: 'TH', preview: preview(null) }),
      ).resolves.toMatchObject({
        status: 'coverage_check_failed',
        reason: 'xtra_lookup_failed',
        offer: null,
      });
    });

    it('does not gate a Shopee product outside Thailand', async () => {
      const { service, findShopCoverage } = build({ tokenRows: [SHOPEE] });
      await expect(
        service.resolve('https://shopee.vn/product/1/2', {
          country: 'VN',
          preview: preview(null),
        }),
      ).resolves.toMatchObject({ status: 'matched', reason: 'catalog_match' });
      expect(findShopCoverage).not.toHaveBeenCalled();
    });
  });

  it('returns null when the catalog itself fails, so the app falls back', async () => {
    const { service } = build({ catalogError: new Error('mongo down') });
    await expect(
      service.resolve('https://shopee.co.th/', { preview: preview(null) }),
    ).resolves.toBeNull();
  });

  it('survives a catalog failure during a slow short-link walk', async () => {
    const { service } = build({ catalogError: new Error('mongo down') });
    let release!: (value: GoLinkOpenGraphPreview) => void;
    const slow = new Promise<GoLinkOpenGraphPreview>((resolve) => {
      release = resolve;
    });
    const pending = service.resolve('https://s.shopee.co.th/abc', {
      preview: slow,
    });
    // Let the catalog rejection land before the walk settles.
    await new Promise((resolve) => setImmediate(resolve));
    release({ ...PREVIEW, resolvedUrl: 'https://shopee.co.th/opaanlp' });
    await expect(pending).resolves.toBeNull();
  });
});

/*
 * #2587 port — security properties of the decision. POST /golink/preview takes
 * member-pasted input and may be public, so the decision must carry no link,
 * refuse malformed or credentialed URLs before any catalog read, and log the
 * host only.
 */
describe('GolinkResolveService.resolve — what it returns and logs', () => {
  const RAW_LINK = 'https://invol.co/aff_m?offer_id=5031&aff_sub=publisher';
  // A catalog row as a careless projection could return it: every stored raw
  // partner link field filled in (#3130).
  const SHOPEE_WITH_RAW_LINKS = {
    ...SHOPEE,
    ...Object.fromEntries(
      RAW_PARTNER_LINK_FIELDS.map((field) => [field, RAW_LINK]),
    ),
  };

  it('never carries a raw partner link, even when the row holds one', async () => {
    const { service } = build({ tokenRows: [SHOPEE_WITH_RAW_LINKS] });
    const decision = await service.resolve('https://shopee.co.th/', {
      country: 'TH',
      preview: preview(null),
    });

    expect(decision?.status).toBe('matched');
    for (const field of RAW_PARTNER_LINK_FIELDS) {
      expect(decision?.offer).not.toHaveProperty(field);
    }
    expect(JSON.stringify(decision)).not.toContain('invol.co');
  });

  // #3129 — the app picks the member rate with the shop page's rule, which
  // reads product-type rows (percent rows and fixed amounts) as well as
  // commission_store. The rows carry only the fields that rule reads.
  it('carries the product-type rate fields the shop page reads, and nothing else', async () => {
    const { service, projections } = build({
      tokenRows: [
        {
          ...SHOPEE,
          commission_store: 0,
          product_type: [
            { name: 'Team plans', commission_info: '14.7', is_tagline: false },
            {
              name: '12-month plan',
              pay_in: 'cash',
              amount: 17.64,
              currency: 'USD',
              tracking_link: RAW_LINK,
              partner_terms: { rate: 25.2 },
            },
            'not a row',
            { tracking_link: RAW_LINK },
          ],
        },
      ],
    });
    const decision = await service.resolve('https://shopee.co.th/', {
      country: 'TH',
      preview: preview(null),
    });

    expect(
      projections.every((p) => p.split(' ').includes('product_type')),
    ).toBe(true);
    expect(decision?.offer?.product_type).toEqual([
      { name: 'Team plans', commission_info: '14.7', is_tagline: false },
      { name: '12-month plan', pay_in: 'cash', amount: 17.64, currency: 'USD' },
    ]);
    expect(JSON.stringify(decision)).not.toContain('invol.co');
    expect(JSON.stringify(decision)).not.toContain('25.2');
  });

  // #3130 slice A: a row's own partner link never reaches the decision, even
  // beside the rate fields the app reads.
  it("never carries a product-type row's own partner link", async () => {
    const { service } = build({
      tokenRows: [
        {
          ...SHOPEE,
          product_type: [
            {
              name: 'Team plans',
              commission_info: '14.7',
              deeplink: 'https://invl.us/raw-1',
              tracking_link: 'https://invl.us/raw-1',
              url: 'https://invl.us/raw-1',
              future_internal: 'admin-only',
            },
          ],
        },
      ],
    });
    const decision = await service.resolve('https://shopee.co.th/', {
      country: 'TH',
      preview: preview(null),
    });

    expect(decision?.status).toBe('matched');
    expect(decision?.offer?.product_type).toEqual([
      { name: 'Team plans', commission_info: '14.7' },
    ]);
    const json = JSON.stringify(decision);
    expect(json).not.toContain('invl.us');
    expect(json).not.toContain('future_internal');
  });

  // The decision has always dropped a null rate field, where the public rows
  // keep a cash row's blank amount. The shared reducer keeps that split.
  it('drops a null rate field from the decision row', async () => {
    const { service } = build({
      tokenRows: [
        {
          ...SHOPEE,
          product_type: [
            {
              name: 'Cash plan',
              pay_in: 'cash',
              amount: null,
              currency: 'THB',
            },
          ],
        },
      ],
    });
    const decision = await service.resolve('https://shopee.co.th/', {
      country: 'TH',
      preview: preview(null),
    });

    expect(decision?.offer?.product_type).toEqual([
      { name: 'Cash plan', pay_in: 'cash', currency: 'THB' },
    ]);
  });

  it('leaves product_type out when the offer has no usable rows', async () => {
    for (const product_type of [undefined, [], [{ tracking_link: RAW_LINK }]]) {
      const { service } = build({ tokenRows: [{ ...SHOPEE, product_type }] });
      const decision = await service.resolve('https://shopee.co.th/', {
        country: 'TH',
        preview: preview(null),
      });
      expect(decision?.offer).not.toHaveProperty('product_type');
    }
  });

  it("never gives an Xtra shop its parent's product-type rows", async () => {
    const { service } = build({
      tokenRows: [
        {
          ...SHOPEE,
          product_type: [{ name: 'Fashion', commission_info: '9' }],
        },
      ],
      xtraRows: [
        {
          shopId: 12700335,
          shopName: 'OPA Official',
          cashbackRate: 0.7147,
          trackingLink: RAW_LINK,
          offerId: 'offer-shopee',
        },
      ],
    });
    const decision = await service.resolve(
      'https://shopee.co.th/opaanlp/12700335/43081183143',
      { country: 'TH', preview: preview(null) },
    );

    expect(decision?.offer).toMatchObject({
      isXtra: true,
      commission_store: 50.02,
    });
    expect(decision?.offer).not.toHaveProperty('product_type');
  });

  it('returns only the status, reason, brand token, short-link flag and offer', async () => {
    const { service } = build({ tokenRows: [SHOPEE] });
    const decision = await service.resolve(
      'https://shopee.co.th/opaanlp?token=secret-session',
      { country: 'TH', preview: preview(null) },
    );

    expect(Object.keys(decision ?? {}).sort()).toEqual([
      'brand_token',
      'offer',
      'reason',
      'status',
      'was_short_link',
    ]);
    // The pasted URL, query string included, is not echoed back.
    expect(JSON.stringify(decision)).not.toContain('secret-session');
  });

  it.each([
    ['credentials', 'https://user:pass@shopee.co.th/product/1/2'],
    ['an explicit port', 'https://shopee.co.th:8443/product/1/2'],
    ['a non-http scheme', 'ftp://shopee.co.th/product/1/2'],
    ['a private IP host', 'https://10.0.0.1/product/1/2'],
    ['a metadata IP host', 'http://169.254.169.254/latest/meta-data'],
    ['an undotted host', 'https://intranet/product'],
    ['an oversized value', `https://shopee.co.th/${'a'.repeat(2048)}`],
  ])(
    'settles %s as invalid_url without reading the catalog',
    async (_label, url) => {
      const { service, filters, findShopCoverage } = build({
        tokenRows: [SHOPEE],
      });

      await expect(
        service.resolve(url, { country: 'TH', preview: preview(null) }),
      ).resolves.toMatchObject({ status: 'invalid_url', offer: null });
      expect(filters).toHaveLength(0);
      expect(findShopCoverage).not.toHaveBeenCalled();
    },
  );

  it('logs only the host when the decision fails, never the path or query', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    try {
      const { service } = build({ catalogError: new Error('mongo down') });

      await service.resolve(
        'https://shopee.co.th/opaanlp/1/2?af_token=secret-session',
        { preview: preview(null) },
      );

      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain('shopee.co.th');
      expect(message).not.toContain('opaanlp');
      expect(message).not.toContain('secret-session');
    } finally {
      warn.mockRestore();
    }
  });
});
