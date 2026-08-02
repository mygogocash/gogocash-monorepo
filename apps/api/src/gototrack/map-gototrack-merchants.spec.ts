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
};

type FakeState = {
  merchants: FakeMerchant[];
  brands: FakeBrand[];
  offers: FakeOffer[];
  remoteOffers: Map<number, { offer_id: number; merchant_id: number } | null>;
  writes: Array<{ merchant_id: string; patch: Record<string, unknown> }>;
  enables: Array<{ ids: string[] }>;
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
  it('reads Commission percent from Involve-shaped commission objects and applies the platform fee', () => {
    expect(deriveCashbackRate({ commissions: [{ Commission: '5%' }] })).toBe(
      '3.5%',
    );
  });

  it('never returns "[object Object]" when commissions are Involve-shaped', () => {
    const label = deriveCashbackRate({ commissions: [{ Commission: '5%' }] });
    expect(label).not.toContain('[object Object]');
  });

  it('returns empty string when no commissions are present', () => {
    expect(deriveCashbackRate({ commissions: [] })).toBe('');
    expect(deriveCashbackRate({})).toBe('');
  });

  it('prefers commission_store when present and positive', () => {
    expect(
      deriveCashbackRate({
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
});

describe('runMapMerchants — failure modes exit non-zero and write nothing', () => {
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

  it('refuses to re-point a merchant when the existing non-zero offer_id differs from the resolved one', async () => {
    const shared = shopeeState();
    shared.merchants[0].offer_id = 999;
    shared.merchants[0].network_merchant_id = 999;
    const stats = await runMapMerchants(port(shared), {
      mode: 'map',
      dryRun: true,
      logger: silentLogger(),
    });

    expect(shared.writes).toEqual([]);
    expect(stats.errors[0].error).toMatch(/existing.*differs/i);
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
  it('only flips enabled and never writes ids or cashback_rate', async () => {
    const shared = shopeeState();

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
    expect(packageJson.scripts['gototrack:map-merchants:dry']).toContain(
      '--dry-run',
    );
    expect(packageJson.scripts['gototrack:map-merchants']).toContain('--apply');
    expect(packageJson.scripts['gototrack:map-merchants']).toContain(
      '--approve-file',
    );
  });
});
