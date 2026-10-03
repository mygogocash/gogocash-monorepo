import type { GoLinkOpenGraphPreview } from './golink-preview.util';
import { GolinkResolveService } from './golink-resolve.service';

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
  const offerModel = {
    find: (filter: Row) => {
      filters.push(filter);
      const isDomain = 'merchant_domains' in filter;
      return {
        select: () => ({
          limit: () => ({
            lean: async () => {
              if (options.catalogError) throw options.catalogError;
              return isDomain
                ? (options.domainRows ?? [])
                : (options.tokenRows ?? []);
            },
          }),
        }),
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
    offerModel as never,
    { findShopCoverage } as never,
  );
  return { service, filters, findShopCoverage };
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
      destination_url: 'https://shopee.co.th/',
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
        destination_url: 'https://shopee.co.th/opaanlp',
      });
      expect(findShopCoverage).not.toHaveBeenCalled();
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
        destination_url: PRODUCT,
        offer: {
          _id: 'offer-shopee',
          offer_id: 5031,
          merchant_id: 103877,
          offer_name: 'Shopee',
          offer_name_display: 'OPA Official',
          commission_store: 71.47,
          isXtra: true,
          xtraShopId: 12700335,
        },
      });
      // #3130 — POST /golink/preview is public. The member-tagged link is
      // built by POST /involve/xtra-click from the database row instead.
      expect(decision?.offer).not.toHaveProperty('tracking_link');
      expect(JSON.stringify(decision)).not.toContain('invol.co');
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
