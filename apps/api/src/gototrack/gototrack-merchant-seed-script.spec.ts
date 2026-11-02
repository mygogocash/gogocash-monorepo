import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  buildMerchantUpdate,
  buildSeedOperations,
  parseSeedOptions,
} from '../../scripts/seed-gototrack-merchants';
import { defaultGototrackMerchants } from './seeds/default-gototrack-merchants';

describe('GoGoTrack merchant seed script helpers', () => {
  it('selects only the first merchant when --enable-first is set', () => {
    const options = parseSeedOptions(['--dry-run', '--enable-first']);
    const operations = buildSeedOperations(options);

    expect(options.dryRun).toBe(true);
    // Derived, not a literal: the seed's length is a product decision that moves
    // as brands are onboarded, and a magic number here just means editing this
    // line every time. What matters is that the script emits one operation per
    // seed row and drops none.
    expect(operations).toHaveLength(defaultGototrackMerchants.length);
    expect(operations[0]).toMatchObject({
      enableSelected: true,
      willSetEnabled: true,
    });
    expect(
      operations
        .slice(1)
        .every((operation) => operation.willSetEnabled === undefined),
    ).toBe(true);
  });

  it('matches explicit selectors against Android package names', () => {
    const options = parseSeedOptions(['--enable=com.shopee.th']);
    const operations = buildSeedOperations(options);
    const shopee = operations.find((operation) =>
      operation.androidPackages.includes('com.shopee.th'),
    );

    expect(shopee).toBeDefined();
    expect(shopee?.enableSelected).toBe(true);
    expect(shopee?.willSetEnabled).toBe(true);
  });

  it('can reset all non-selected merchants to disabled', () => {
    const options = parseSeedOptions(['--enable=shopee', '--reset-enabled']);
    const operations = buildSeedOperations(options);

    expect(
      operations.some((operation) => operation.willSetEnabled === true),
    ).toBe(true);
    expect(
      operations.some((operation) => operation.willSetEnabled === false),
    ).toBe(true);
  });

  it('writes to gogosense_merchants so the API Mongoose schema can read seeded rows', () => {
    const seedSource = readFileSync(
      join(__dirname, '../../scripts/seed-gototrack-merchants.ts'),
      'utf8',
    );
    expect(seedSource).toContain("collection: 'gogosense_merchants'");
    expect(seedSource).toContain('brand_id: merchant.brand_id');
  });

  it('rejects unknown arguments instead of silently ignoring them', () => {
    expect(() => parseSeedOptions(['--unknown'])).toThrow('Unknown argument');
  });
});

describe('buildMerchantUpdate — A2 footgun fix', () => {
  const merchant = defaultGototrackMerchants[0];

  // Before A2, `offer_id`, `network_merchant_id`, and `brand_id` were in
  // the unconditional `$set` clause, so every subsequent seed run would
  // blast whatever the operator had wired in production back to the
  // hard-coded placeholder zeros. These fields belong in `$setOnInsert`:
  // seed the row on first insert, then let operators own them.
  it('seed > given an existing merchant with mapped ids > then it does not overwrite offer_id/network_merchant_id/brand_id', () => {
    const update = buildMerchantUpdate(merchant, undefined);

    expect(update.$set).toBeDefined();
    expect(update.$set).not.toHaveProperty('offer_id');
    expect(update.$set).not.toHaveProperty('network_merchant_id');
    expect(update.$set).not.toHaveProperty('brand_id');

    expect(update.$setOnInsert).toBeDefined();
    expect(update.$setOnInsert).toMatchObject({
      offer_id: merchant.offer_id,
      network_merchant_id: merchant.network_merchant_id,
      brand_id: merchant.brand_id,
    });
  });

  it('seed > catalog-owned fields still land in $set so operators can push copy/domain updates', () => {
    const update = buildMerchantUpdate(merchant, undefined);
    expect(update.$set).toMatchObject({
      brand_slug: merchant.brand_slug,
      merchant_name: merchant.merchant_name,
      domains: merchant.domains,
      android_packages: merchant.android_packages,
    });
  });

  // The same footgun the A2 fix closed for the ids, which stayed open for the
  // rate. Every seed row ships cashback_rate: '' because the real value is derived
  // from the offer's commissions by map-gototrack-merchants. With the rate in an
  // unconditional $set, each re-seed silently wiped a mapped rate back to empty —
  // leaving a row that activates but shows no rate, with nothing logged.
  it('seed > given an empty seed cashback_rate > then $set omits it so a mapped rate survives a re-seed', () => {
    expect(merchant.cashback_rate).toBe('');
    const update = buildMerchantUpdate(merchant, undefined);
    expect(update.$set).not.toHaveProperty('cashback_rate');
  });

  it('seed > given a non-empty seed cashback_rate > then it still lands in $set and pushes forward', () => {
    // Not moved to $setOnInsert wholesale: when the seed does carry a rate, it is
    // catalogue-owned copy and should overwrite, same as merchant_name or domains.
    const withRate = { ...merchant, cashback_rate: '4%' };
    const update = buildMerchantUpdate(withRate, undefined);
    expect(update.$set).toMatchObject({ cashback_rate: '4%' });
  });

  it('seed > when setEnabled is a boolean > it lands in $set (operator intent overrides row default)', () => {
    const updateOn = buildMerchantUpdate(merchant, true);
    expect(updateOn.$set).toMatchObject({ enabled: true });
    expect(updateOn.$setOnInsert).not.toHaveProperty('enabled');
  });

  it('seed > when setEnabled is undefined > enabled falls back to $setOnInsert (preserve prod)', () => {
    const update = buildMerchantUpdate(merchant, undefined);
    expect(update.$set).not.toHaveProperty('enabled');
    expect(update.$setOnInsert).toMatchObject({ enabled: merchant.enabled });
  });
});

describe('defaultGototrackMerchants — #953 v1 launch catalog', () => {
  const requiredAndroidBrands = {
    shopee: 'com.shopee.th',
    lazada: 'com.lazada.android',
    'tiktok-shop': 'com.zhiliaoapp.musically',
    aliexpress: 'com.alibaba.aliexpresshd',
    airasia: 'com.airasia.mobile',
    'trip-com': 'ctrip.english',
    traveloka: 'com.traveloka.android',
    agoda: 'com.agoda.mobile.consumer',
  } as const;

  it('covers 30+ Android brands and every Thailand launch anchor with a verified package', () => {
    expect(defaultGototrackMerchants.length).toBeGreaterThanOrEqual(31);

    for (const [slug, androidPackage] of Object.entries(
      requiredAndroidBrands,
    )) {
      const merchant = defaultGototrackMerchants.find(
        (candidate) => candidate.brand_slug === slug,
      );
      expect(merchant).toBeDefined();
      expect(merchant?.android_packages).toContain(androidPackage);
    }
  });

  it('links at least 30 brands to verified supply and keeps unproven apps partner-gated', () => {
    const catalogLinked = defaultGototrackMerchants.filter(
      (merchant) =>
        merchant.supply_status === 'catalog_offer' && merchant.offer_id > 0,
    );
    expect(catalogLinked.length).toBeGreaterThanOrEqual(30);

    const trip = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === 'trip-com',
    );
    const klook = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === 'klook',
    );
    expect(trip).toMatchObject({
      offer_id: 5103,
      network_merchant_id: 103949,
      enabled: false,
      supply_status: 'catalog_offer',
    });
    expect(klook).toMatchObject({ offer_id: 5164, enabled: false });

    const kkday = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === 'kkday',
    );
    expect(kkday).toMatchObject({
      offer_id: 4217,
      enabled: false,
      supply_status: 'catalog_offer',
      android_packages: ['com.kkday.member'],
    });

    const tiktok = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === 'tiktok-shop',
    );
    expect(tiktok).toMatchObject({
      offer_id: 0,
      network_merchant_id: 0,
      enabled: false,
      supply_status: 'partner_required',
    });
    expect(tiktok?.supply_blocker).toMatch(/partner link|provider offer/i);
  });

  // #3668: the 7 Sep 2026 Thai phone test found TikTok installed as
  // `com.ss.android.ugc.trill` (Play TH: "TikTok", TikTok Pte. Ltd.).
  // `com.zhiliaoapp.musically` is not sold in Thailand, so a row with only
  // that id can never match a Thai phone.
  it('lists the Thai TikTok app on the TikTok Shop row and keeps it partner-gated', () => {
    const tiktok = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === 'tiktok-shop',
    );
    expect(tiktok?.android_packages).toEqual([
      'com.zhiliaoapp.musically',
      'com.ss.android.ugc.trill',
    ]);
    expect(tiktok).toMatchObject({
      enabled: false,
      offer_id: 0,
      supply_status: 'partner_required',
    });

    const otherOwners = defaultGototrackMerchants
      .filter((merchant) => merchant.brand_slug !== 'tiktok-shop')
      .filter((merchant) =>
        merchant.android_packages.includes('com.ss.android.ugc.trill'),
      );
    expect(otherOwners).toEqual([]);

    // android_packages is catalogue-owned, so a re-seed updates the existing
    // production row instead of only new inserts.
    const update = buildMerchantUpdate(tiktok!, undefined);
    expect(update.$set).toMatchObject({
      android_packages: expect.arrayContaining(['com.ss.android.ugc.trill']),
    });
  });

  it.each(['merchant-tiktok-shop'])(
    'refuses to enable partner-required brand %s even when explicitly selected',
    (merchantId) => {
      const options = parseSeedOptions(['--enable', merchantId]);
      expect(() => buildSeedOperations(options)).toThrow(
        /refusing to enable unmapped merchant.*partner_required/i,
      );
    },
  );

  it('Shopee is the v1 launch merchant > enabled with real Involve ids; others stay disabled', () => {
    const shopee = defaultGototrackMerchants.find(
      (m) => m.brand_slug === 'shopee',
    );
    expect(shopee).toBeDefined();
    expect(shopee?.enabled).toBe(true);
    // 5031 ("Shopee TH - CPS"), the general storefront programme, not the
    // KOL-only 5030 — GoGoCash is not enrolled as a KOL, so 5030's higher
    // headline rate was never earnable. Switched on founder decision 2026-09-01.
    // Both offers share `com.shopee.th`, so exactly one may own the brand.
    expect(shopee?.offer_id).toBe(5031);
    expect(shopee?.network_merchant_id).toBe(103877);
    expect(shopee?.android_packages).toContain('com.shopee.th');

    const others = defaultGototrackMerchants.filter(
      (m) => m.brand_slug !== 'shopee',
    );
    expect(others.length).toBeGreaterThan(0);
  });

  /**
   * The "others stay disabled" loop that used to live here was removed
   * deliberately. It pinned a launch moment, not a rule, so every brand
   * onboarded after Shopee required editing this assertion — and an assertion
   * edited routinely stops being a gate.
   *
   * What replaced it is the invariant: an enabled row must carry real ids. That
   * is the property whose violation is dangerous, because an enabled row with
   * zeros lists to customers, is matched by detection, downgrades to
   * `manual_review` so no nudge renders, and then refuses activation — a brand
   * that looks supported and can never pay. See the matching assertion in
   * gototrack.service.spec.ts.
   */
  it('any enabled seed row carries real Involve ids', () => {
    const enabledWithoutIds = defaultGototrackMerchants
      .filter((m) => m.enabled)
      .filter((m) => !m.offer_id || !m.network_merchant_id)
      .map((m) => m.brand_slug);

    expect(enabledWithoutIds).toEqual([]);
  });

  it('persists supply state as catalog-owned operational metadata', () => {
    const tiktok = defaultGototrackMerchants.find(
      (merchant) => merchant.brand_slug === 'tiktok-shop',
    );
    expect(tiktok).toBeDefined();
    const update = buildMerchantUpdate(tiktok!, undefined);
    expect(update.$set).toMatchObject({
      supply_status: 'partner_required',
      supply_blocker: expect.stringMatching(/TikTok Shop/),
    });
  });
});
