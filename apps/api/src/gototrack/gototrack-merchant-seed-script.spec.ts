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
    expect(operations).toHaveLength(30);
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
  it('Shopee is the v1 launch merchant > enabled with real Involve ids; others stay disabled', () => {
    const shopee = defaultGototrackMerchants.find(
      (m) => m.brand_slug === 'shopee',
    );
    expect(shopee).toBeDefined();
    expect(shopee?.enabled).toBe(true);
    expect(shopee?.offer_id).toBe(5030);
    expect(shopee?.network_merchant_id).toBe(103876);
    expect(shopee?.android_packages).toContain('com.shopee.th');

    const others = defaultGototrackMerchants.filter(
      (m) => m.brand_slug !== 'shopee',
    );
    expect(others.length).toBeGreaterThan(0);
    for (const merchant of others) {
      expect(merchant.enabled).toBe(false);
    }
  });
});
