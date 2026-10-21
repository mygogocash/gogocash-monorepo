import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  MapMerchantsPort,
  buildMappingUpdate,
  deriveCashbackRate,
  isRealBrandObjectId,
  isValidApproveFile,
  parseMapMerchantsArgs,
  runMapMerchants,
} from '../../scripts/map-gototrack-merchants';
import type { MemberCashbackFields } from 'src/offer/member-cashback-rate';

/** The whole offer goes in, partner terms included: the rule ignores them. */
const derive = (offer: object) =>
  deriveCashbackRate(offer as MemberCashbackFields);

type FakeBrand = { _id: string; brand_slug: string };
type FakeOffer = {
  _id: string;
  offer_id: number;
  merchant_id: number;
  brand_id: string;
  source: string;
  commissions?: unknown[];
  commission_store?: number;
};
type FakeMerchant = {
  merchant_id: string;
  brand_slug: string;
  offer_id: number;
  network_merchant_id: number;
  brand_id: string;
  cashback_rate?: string;
  enabled?: boolean;
  supply_status?: 'catalog_offer' | 'partner_required';
  supply_blocker?: string;
};

type FakeState = {
  merchants: FakeMerchant[];
  brands: FakeBrand[];
  offers: FakeOffer[];
  remoteOffers: Map<number, { offer_id: number; merchant_id: number } | null>;
  writes: Array<{ merchant_id: string; patch: Record<string, unknown> }>;
  enables: Array<{ ids: string[] }>;
  /** Set to make the one-shot catalogue warm-up fail, as a provider timeout does. */
  warmError?: Error;
  warmCalls?: number;
};

function silentLogger() {
  return {
    log: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    table: jest.fn(),
  };
}

function state(overrides: Partial<FakeState> = {}): FakeState {
  return {
    merchants: [],
    brands: [],
    offers: [],
    remoteOffers: new Map(),
    writes: [],
    enables: [],
    ...overrides,
  };
}

function port(shared: FakeState): MapMerchantsPort {
  return {
    async *scanMerchants() {
      for (const merchant of shared.merchants) yield merchant;
    },
    async findBrandsBySlug(slug) {
      return shared.brands.filter((brand) => brand.brand_slug === slug);
    },
    async findInvolveOffersByBrand(brandId) {
      return shared.offers.filter(
        (offer) => offer.brand_id === brandId && offer.source === 'involve',
      );
    },
    async findInvolveOfferByOfferId(offerId) {
      // Mirrors the Mongo filter: involve-sourced, not disabled, not awaiting or
      // refused review. The fake keeps the same shape so a row the real port
      // would reject cannot pass here either.
      const row = shared.offers.find(
        (offer) =>
          offer.offer_id === offerId &&
          offer.source === 'involve' &&
          (offer as { disabled?: boolean }).disabled !== true &&
          !['pending_review', 'rejected'].includes(
            (offer as { status?: string }).status ?? '',
          ),
      );
      return row ?? null;
    },
    async warmRemoteOfferIndex() {
      shared.warmCalls = (shared.warmCalls ?? 0) + 1;
      if (shared.warmError) throw shared.warmError;
    },
    async findRemoteInvolveOffer(offerId) {
      return shared.remoteOffers.get(offerId) ?? null;
    },
    async updateMerchant(merchantId, patch) {
      shared.writes.push({ merchant_id: merchantId, patch });
    },
    async enableMerchants(ids) {
      shared.enables.push({ ids });
      return { matchedCount: ids.length, modifiedCount: ids.length };
    },
  };
}

const SHOPEE_BRAND_ID = '507f1f77bcf86cd799439011';

function shopeeState(): FakeState {
  return state({
    merchants: [
      {
        merchant_id: 'merchant-shopee',
        brand_slug: 'shopee',
        offer_id: 0,
        network_merchant_id: 0,
        brand_id: 'brand-shopee',
        cashback_rate: '',
        enabled: false,
      },
    ],
    brands: [{ _id: SHOPEE_BRAND_ID, brand_slug: 'shopee' }],
    offers: [
      {
        _id: 'offer-shopee-th',
        offer_id: 5030,
        merchant_id: 103876,
        brand_id: SHOPEE_BRAND_ID,
        source: 'involve',
        // #3129: the member rate is what the mapped row carries; the
        // partner's 5% beside it is never read.
        commission_store: 3.5,
        commissions: [{ Commission: '5%' }],
      },
    ],
    remoteOffers: new Map([[5030, { offer_id: 5030, merchant_id: 103876 }]]),
  });
}

describe('parseMapMerchantsArgs', () => {
  it('defaults to dry-run when no flags are supplied', () => {
    expect(parseMapMerchantsArgs([])).toMatchObject({
      mode: 'map',
      dryRun: true,
    });
  });

  it('accepts explicit --dry-run', () => {
    expect(parseMapMerchantsArgs(['--dry-run'])).toMatchObject({
      mode: 'map',
      dryRun: true,
    });
  });

  it('rejects --apply without --approve-file so writes cannot slip in unreviewed', () => {
    expect(() => parseMapMerchantsArgs(['--apply'])).toThrow(/--approve-file/);
  });

  it('rejects combining mapping and enable modes so they never overlap', () => {
    expect(() =>
      parseMapMerchantsArgs([
        '--apply',
        '--approve-file',
        'p',
        '--enable',
        'a',
      ]),
    ).toThrow(/cannot combine/);
  });

  it('parses --apply --approve-file into an apply plan', () => {
    expect(
      parseMapMerchantsArgs(['--apply', '--approve-file', '/tmp/plan.json']),
    ).toMatchObject({
      mode: 'map',
      dryRun: false,
      approveFile: '/tmp/plan.json',
    });
  });

  it('parses --enable csv into enable mode', () => {
    expect(
      parseMapMerchantsArgs(['--enable', 'merchant-shopee,merchant-lazada']),
    ).toMatchObject({
      mode: 'enable',
      selectors: ['merchant-shopee', 'merchant-lazada'],
    });
  });
});

describe('isRealBrandObjectId', () => {
  it('accepts a 24-character lowercase hex ObjectId', () => {
    expect(isRealBrandObjectId('507f1f77bcf86cd799439011')).toBe(true);
  });

  it('rejects seed placeholder brand ids like "brand-shopee"', () => {
    expect(isRealBrandObjectId('brand-shopee')).toBe(false);
    expect(isRealBrandObjectId('')).toBe(false);
    expect(isRealBrandObjectId('507f1f77bcf86cd79943901')).toBe(false);
  });
});

describe('deriveCashbackRate', () => {
  // #3129 (founder decision, 2026-10-21): the GoGoTrack rate is the member
  // rate the app shows, never derived from the partner's rate.
  it('#3129 > given only Involve partner commissions > then there is no rate, not partner x 70%', () => {
    expect(derive({ commissions: [{ Commission: '5%' }] })).toBe('');
  });

  it('#3129 > given member product-type rows under a 0 headline > then the highest row is the rate', () => {
    expect(
      derive({
        commission_store: 0,
        commissions: [{ Commission: '13.37%' }],
        product_type: [
          { name: 'Electronics', pay_in: 'cashback', commission_info: '4.44' },
          { name: 'Fashion', pay_in: 'cashback', commission_info: '6.66' },
        ],
      }),
    ).toBe('6.66%');
  });

  it('#3106 > cuts the member rate to 2 decimals, never rounds it up', () => {
    expect(derive({ commission_store: 2.958 })).toBe('2.95%');
  });

  it('never returns "[object Object]" when commissions are Involve-shaped', () => {
    const label = derive({ commissions: [{ Commission: '5%' }] });
    expect(label).not.toContain('[object Object]');
  });

  it('returns empty string when no commissions are present', () => {
    expect(derive({ commissions: [] })).toBe('');
    expect(derive({})).toBe('');
  });

  it('prefers commission_store when present and positive', () => {
    expect(
      derive({
        commission_store: 4,
        commissions: [{ Commission: '5%' }],
      }),
    ).toBe('4%');
  });
});

describe('buildMappingUpdate', () => {
  const resolved = {
    offer_id: 5030,
    network_merchant_id: 103876,
    brand_id: SHOPEE_BRAND_ID,
    cashback_rate: '3.5%',
  };

  it('emits an update containing ids, real brand_id and cashback_rate', () => {
    const update = buildMappingUpdate(resolved);
    expect(update).toMatchObject(resolved);
  });

  it('never includes the enabled field so the map path cannot flip visibility', () => {
    const update = buildMappingUpdate(resolved);
    expect(update).not.toHaveProperty('enabled');
  });
});

describe('runMapMerchants — dry-run defaults', () => {
  it('defaults to dry-run and writes nothing without --apply', async () => {
    const shared = shopeeState();
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(shared.enables).toEqual([]);
    expect(stats.plans).toHaveLength(1);
    expect(stats.plans[0]).toMatchObject({
      merchant_id: 'merchant-shopee',
      brand_id: SHOPEE_BRAND_ID,
      offer_id: 5030,
      network_merchant_id: 103876,
      cashback_rate: '3.5%',
    });
    expect(stats.errors).toEqual([]);
    expect(stats.exitCode).toBe(0);
  });

  it('reports and skips partner-required apps without poisoning the payable mapping plan', async () => {
    const shared = shopeeState();
    shared.merchants.push({
      merchant_id: 'merchant-tiktok-shop',
      brand_slug: 'tiktok-shop',
      offer_id: 0,
      network_merchant_id: 0,
      brand_id: 'brand-tiktok-shop',
      cashback_rate: '',
      enabled: false,
      supply_status: 'partner_required',
      supply_blocker: 'TikTok partner link required',
    });
    const logger = silentLogger();

    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger,
    });

    expect(stats.errors).toEqual([]);
    expect(stats.exitCode).toBe(0);
    expect(stats.merchantsScanned).toBe(2);
    expect(stats.partnerRequired).toBe(1);
    expect(stats.plans).toHaveLength(1);
    expect(stats.plans[0].merchant_id).toBe('merchant-shopee');
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringMatching(/merchant-tiktok-shop.*partner required/i),
    );
  });
});

describe('runMapMerchants — failure modes exit non-zero and write nothing', () => {
  // A provider timeout is not a finding about supply. The audit used to discover
  // the catalogue lazily inside the per-merchant loop, so a timed-out read
  // surfaced once per merchant as `identity unproven: provider returned no row`
  // — 25 of 47 merchants in the 2026-08-31 dry-run, every one of them a false
  // negative that read as "this merchant has no commercial offer". Warm the
  // catalogue once up front and let a failure stop the run wearing its own name.
  it('aborts with the provider error, not per-merchant identity verdicts, when the catalogue read fails', async () => {
    const shared = shopeeState();
    shared.warmError = new Error('OFFER_INDEX_TIMEOUT');
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors).toHaveLength(1);
    expect(stats.errors[0].error).toMatch(/OFFER_INDEX_TIMEOUT/);
    expect(stats.errors[0].error).not.toMatch(/identity unproven/i);
    expect(stats.exitCode).not.toBe(0);
  });

  it('reads the catalogue once for the whole audit, not once per merchant', async () => {
    const shared = shopeeState();
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.warmCalls).toBe(1);
    expect(stats.exitCode).toBe(0);
  });

  it('exits non-zero when brand_slug matches zero brands', async () => {
    const shared = shopeeState();
    shared.brands = [];
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors).toHaveLength(1);
    expect(stats.errors[0].error).toMatch(/brand_slug matched 0 brands/i);
    expect(stats.exitCode).not.toBe(0);
  });

  it('exits non-zero when brand_slug matches more than one brand', async () => {
    const shared = shopeeState();
    shared.brands = [
      ...shared.brands,
      { _id: '507f1f77bcf86cd7994390ff', brand_slug: 'shopee' },
    ];
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(/matched 2 brands/i);
    expect(stats.exitCode).not.toBe(0);
  });

  it('exits non-zero when brand matches zero involve offers', async () => {
    const shared = shopeeState();
    shared.offers = [];
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(/0 involve offers/i);
    expect(stats.exitCode).not.toBe(0);
  });

  it('exits non-zero when brand matches more than one involve offer (ambiguity is reported, never auto-resolved)', async () => {
    const shared = shopeeState();
    shared.offers = [
      ...shared.offers,
      {
        _id: 'offer-shopee-sg',
        offer_id: 5031,
        merchant_id: 103877,
        brand_id: SHOPEE_BRAND_ID,
        source: 'involve',
      },
    ];
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(/2 involve offers/i);
    expect(stats.exitCode).not.toBe(0);
  });

  it('exits non-zero when provider disowns the offer (identity unproven)', async () => {
    const shared = shopeeState();
    shared.remoteOffers = new Map([[5030, null]]);
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(/identity unproven/i);
    expect(stats.exitCode).not.toBe(0);
  });

  it('exits non-zero when local offers.merchant_id disagrees with provider merchant_id', async () => {
    const shared = shopeeState();
    shared.remoteOffers = new Map([
      [5030, { offer_id: 5030, merchant_id: 999999 }],
    ]);
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(
      /merchant_id.*disagrees|disagrees.*provider/i,
    );
    expect(stats.exitCode).not.toBe(0);
  });

  it('refuses a merchant whose non-zero offer_id names no live involve offer', async () => {
    // Was "refuses to re-point when the existing offer_id differs". The safety
    // property is unchanged — nothing is written and the exit is non-zero — but the
    // diagnosis moved and is now more direct. A non-zero offer_id is the offer to
    // resolve, so a bogus 999 is reported as "not a live involve offer" rather than
    // being resolved via the brand hop and then reported as a mismatch.
    const shared = shopeeState();
    shared.merchants[0].offer_id = 999;
    shared.merchants[0].network_merchant_id = 999;
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(/not a live involve offer/i);
    expect(stats.exitCode).not.toBe(0);
  });

  it('refuses to re-point a merchant whose network_merchant_id disagrees with the resolved offer', async () => {
    // This is the re-point guard that still fires on the direct path, and it is
    // the one that matters: offer_id is now taken from the row, so a tampered or
    // stale network_merchant_id is the remaining way a merchant could end up
    // minting against an identity nobody derived.
    const shared = shopeeState();
    shared.merchants[0].network_merchant_id = 999;
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(
      /existing network_merchant_id 999 differs/i,
    );
    expect(stats.exitCode).not.toBe(0);
  });

  it('resolves from a seeded offer_id with no brands row at all', async () => {
    // The production case: brands is empty and no offer carries a brand_id, so the
    // original join could not resolve anything. The row names its offer directly
    // and the script still derives network_merchant_id and cashback_rate itself.
    const shared = shopeeState();
    shared.merchants[0].offer_id = 5030;
    shared.brands = [];
    shared.offers = shared.offers.map((offer) => ({ ...offer, brand_id: '' }));
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(stats.errors).toEqual([]);
    expect(stats.exitCode).toBe(0);
  });

  it.each([
    ['disabled', { disabled: true }],
    ['pending review', { status: 'pending_review' }],
    ['rejected', { status: 'rejected' }],
    ['a manual stub rather than an involve offer', { source: 'manual' }],
  ])('refuses a seeded offer_id whose offer is %s', async (_label, patch) => {
    // A manual stub is the documented Lazada failure: synthetic Date.now() ids
    // clear a non-zero check, render a rate to customers, and fail every
    // click-out. Excluding it here is the point of filtering on source.
    const shared = shopeeState();
    shared.merchants[0].offer_id = 5030;
    shared.brands = [];
    shared.offers = shared.offers.map((offer) => ({ ...offer, ...patch }));
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(/not a live involve offer/i);
    expect(stats.exitCode).not.toBe(0);
  });

  it('refuses to re-point a merchant when the existing real brand_id ObjectId differs from the resolved one', async () => {
    const shared = shopeeState();
    shared.merchants[0].brand_id = '507f1f77bcf86cd79943aaaa';
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(/existing.*brand_id.*differs/i);
    expect(stats.exitCode).not.toBe(0);
  });
});

describe('runMapMerchants — apply path with approve-file', () => {
  it('re-derives live and writes when approve-file matches', async () => {
    const shared = shopeeState();
    const dryStats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });
    const approvedPlan = { generatedAt: 'x', operations: dryStats.plans };

    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: false,
      approvePlan: approvedPlan,
      logger: silentLogger(),
    });

    expect(stats.errors).toEqual([]);
    expect(stats.exitCode).toBe(0);
    expect(shared.writes).toHaveLength(1);
    expect(shared.writes[0].merchant_id).toBe('merchant-shopee');
    expect(shared.writes[0].patch).toMatchObject({
      offer_id: 5030,
      network_merchant_id: 103876,
      brand_id: SHOPEE_BRAND_ID,
      cashback_rate: '3.5%',
    });
  });

  it('refuses to write when the live plan differs from the approve-file', async () => {
    const shared = shopeeState();
    const approvedPlan = {
      generatedAt: 'x',
      operations: [
        {
          merchant_id: 'merchant-shopee',
          brand_slug: 'shopee',
          brand_id: SHOPEE_BRAND_ID,
          offer_id: 5030,
          network_merchant_id: 103876,
          cashback_rate: '3.5%',
        },
      ],
    };
    // Live has moved to a different offer_id since the plan was written.
    shared.offers[0].offer_id = 6666;
    shared.remoteOffers = new Map([
      [6666, { offer_id: 6666, merchant_id: 103876 }],
    ]);

    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: false,
      approvePlan: approvedPlan,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(
      /approve-file.*differs|differs.*approve-file/i,
    );
    expect(stats.exitCode).not.toBe(0);
  });

  it('never writes the enabled field on the mapping path', async () => {
    const shared = shopeeState();
    const dryStats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: false,
      approvePlan: { generatedAt: 'x', operations: dryStats.plans },
      logger: silentLogger(),
    });

    expect(shared.writes).toHaveLength(1);
    expect(shared.writes[0].patch).not.toHaveProperty('enabled');
  });
});

describe('runMapMerchants — enable mode is a separate path', () => {
  /** A row that has already been through the mapping path. */
  function mappedShopeeState() {
    const shared = shopeeState();
    shared.merchants[0].offer_id = 5030;
    shared.merchants[0].network_merchant_id = 103876;
    return shared;
  }

  it('only flips enabled and never writes ids or cashback_rate', async () => {
    // This previously enabled a row whose ids were both 0 — the very thing the
    // guard below now refuses. The fixture is mapped first, which is the real
    // operator sequence: map, then enable.
    const shared = mappedShopeeState();

    const stats = await runMapMerchants(port(shared), {
      mode: 'enable',
      selectors: ['merchant-shopee'],
      logger: silentLogger(),
    });

    expect(stats.errors).toEqual([]);
    expect(stats.exitCode).toBe(0);
    expect(shared.writes).toEqual([]);
    expect(shared.enables).toEqual([{ ids: ['merchant-shopee'] }]);
  });

  it.each([
    ['both ids are placeholders', { offer_id: 0, network_merchant_id: 0 }],
    ['only offer_id is mapped', { offer_id: 5030, network_merchant_id: 0 }],
    [
      'only network_merchant_id is mapped',
      { offer_id: 0, network_merchant_id: 103876 },
    ],
  ])('refuses to enable when %s', async (_label, ids) => {
    // The ordering hazard. An enabled row with a placeholder id is visible in the
    // customer catalogue, matched by detection, downgraded to manual_review so no
    // nudge renders, and then refused by resolveMintIdentity — a brand that looks
    // supported and can never pay.
    const shared = shopeeState();
    Object.assign(shared.merchants[0], ids);

    const stats = await runMapMerchants(port(shared), {
      mode: 'enable',
      selectors: ['merchant-shopee'],
      logger: silentLogger(),
    });

    expect(shared.enables).toEqual([]);
    expect(stats.exitCode).not.toBe(0);
    expect(stats.errors[0].error).toMatch(/refusing to enable unmapped/i);
  });

  it('refuses to enable a partner-required app even if ids were manually populated', async () => {
    const shared = mappedShopeeState();
    shared.merchants[0].supply_status = 'partner_required';

    const stats = await runMapMerchants(port(shared), {
      mode: 'enable',
      selectors: ['merchant-shopee'],
      logger: silentLogger(),
    });

    expect(shared.enables).toEqual([]);
    expect(stats.exitCode).not.toBe(0);
    expect(stats.errors[0].error).toMatch(/partner_required/);
  });

  it('enables nothing at all when only one of several selectors is unmapped', async () => {
    // All-or-nothing. A partial enable would publish some brands and not others
    // with no record of which, and the operator's next move is to re-run it.
    const shared = mappedShopeeState();
    shared.merchants.push({
      merchant_id: 'merchant-lazada',
      brand_slug: 'lazada',
      offer_id: 0,
      network_merchant_id: 0,
      brand_id: 'brand-lazada',
      cashback_rate: '',
      enabled: false,
    });

    const stats = await runMapMerchants(port(shared), {
      mode: 'enable',
      selectors: ['merchant-shopee', 'merchant-lazada'],
      logger: silentLogger(),
    });

    expect(shared.enables).toEqual([]);
    expect(stats.exitCode).not.toBe(0);
    expect(stats.errors[0].error).toMatch(/merchant-lazada/);
  });

  it('refuses a selector that matches no merchant row rather than silently no-oping', async () => {
    // `enableMerchants` is an updateMany, so a typo would report matched=0 and look
    // like a successful run.
    const shared = mappedShopeeState();

    const stats = await runMapMerchants(port(shared), {
      mode: 'enable',
      selectors: ['merchant-shoppee'],
      logger: silentLogger(),
    });

    expect(shared.enables).toEqual([]);
    expect(stats.exitCode).not.toBe(0);
    expect(stats.errors[0].error).toMatch(/no such merchant row/i);
  });
});

describe('isValidApproveFile', () => {
  it('accepts a well-formed operations array', () => {
    expect(
      isValidApproveFile({
        generatedAt: 't',
        operations: [
          {
            merchant_id: 'a',
            brand_slug: 'a',
            brand_id: SHOPEE_BRAND_ID,
            offer_id: 1,
            network_merchant_id: 1,
            cashback_rate: '1%',
          },
        ],
      }),
    ).toBe(true);
  });

  it('rejects payloads that are missing operations', () => {
    expect(isValidApproveFile({ generatedAt: 't' })).toBe(false);
    expect(isValidApproveFile(null)).toBe(false);
    expect(isValidApproveFile({ operations: [{ merchant_id: 'a' }] })).toBe(
      false,
    );
  });
});

describe('script wiring', () => {
  it('writes to gogosense_merchants so live mongo lands in the schema-owned collection', () => {
    const source = readFileSync(
      join(__dirname, '../../scripts/map-gototrack-merchants.ts'),
      'utf8',
    );
    expect(source).toContain("'gogosense_merchants'");
  });

  it('exposes npm scripts that default to dry-run and gate --apply', () => {
    const packageJson = JSON.parse(
      readFileSync(join(__dirname, '../../package.json'), 'utf8'),
    );
    expect(packageJson.scripts['gototrack:map-merchants']).toBeDefined();
    expect(packageJson.scripts['gototrack:map-merchants:dry']).toBeDefined();
    expect(packageJson.scripts['gototrack:map-merchants']).toContain(
      '-r ./scripts/register-swc-runtime.cjs',
    );
    expect(packageJson.scripts['gototrack:map-merchants:dry']).toContain(
      '-r ./scripts/register-swc-runtime.cjs',
    );
    expect(packageJson.scripts['gototrack:map-merchants:dry']).toContain(
      '--dry-run',
    );
    expect(packageJson.scripts['gototrack:map-merchants']).toContain('--apply');
    expect(packageJson.scripts['gototrack:map-merchants']).toContain(
      '--approve-file',
    );
  });
});
