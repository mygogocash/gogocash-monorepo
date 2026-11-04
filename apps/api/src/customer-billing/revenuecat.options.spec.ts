import {
  areRevenueCatEntitlementsEnabled,
  createRevenueCatOptions,
  GOGOPASS_LAUNCH_PRODUCT_IDS,
  GOGOPASS_REQUIRED_V2_PRODUCT_IDS,
  GOGOPASS_SCHEDULED_PURCHASE_OPENS_AT,
} from './revenuecat.options';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('createRevenueCatOptions', () => {
  const launchProductIds = GOGOPASS_LAUNCH_PRODUCT_IDS.join(',');
  const complete = {
    REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
    REVENUECAT_SECRET_API_KEY: 'rc-secret-test-only',
    REVENUECAT_WEBHOOK_AUTHORIZATION: `Bearer ${'a'.repeat(64)}`,
    REVENUECAT_WEBHOOK_HMAC_SECRET: 'b'.repeat(64),
    REVENUECAT_GOGOPASS_TIER_ID: '65f0c0ffee1234567890abcd',
    REVENUECAT_GOGOPASS_PILOT_USER_IDS:
      '65f0c0ffee1234567890abce,65f0c0ffee1234567890abcf',
    REVENUECAT_GOGOPASS_PRODUCT_IDS: launchProductIds,
    REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
    REVENUECAT_RESTORE_BEHAVIOR: 'keep_original',
  };

  it('stays fail-closed without requiring secrets when the integration is disabled', () => {
    expect(createRevenueCatOptions({})).toMatchObject({
      enabled: false,
      entitlementId: 'gogopass',
      pilotUserIds: [],
    });
  });

  it('preserves configured benefit identity pins when reconciliation is disabled', () => {
    expect(
      createRevenueCatOptions({
        REVENUECAT_ENTITLEMENTS_ENABLED: 'false',
        REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
        REVENUECAT_GOGOPASS_PRODUCT_IDS:
          'gogopass_monthly_thb,gogopass_annual_thb',
        REVENUECAT_GOGOPASS_TIER_ID: '65F0C0FFEE1234567890ABCD',
      }),
    ).toMatchObject({
      acceptedEnvironment: 'production',
      apiKey: '',
      enabled: false,
      productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
      purchaseOpensAt: null,
      tierId: '65f0c0ffee1234567890abcd',
      webhookAuthorization: '',
      webhookHmacSecret: '',
    });
  });

  it('rejects an enabled integration with incomplete server configuration', () => {
    expect(() =>
      createRevenueCatOptions({ REVENUECAT_ENTITLEMENTS_ENABLED: 'true' }),
    ).toThrow('REVENUECAT_SECRET_API_KEY');
  });

  it.each(['1', ' TRUE ', 'YeS'])(
    'uses the canonical enabled parser for %p',
    (flag) => {
      expect(
        createRevenueCatOptions({
          ...complete,
          REVENUECAT_ENTITLEMENTS_ENABLED: flag,
        }).enabled,
      ).toBe(true);
    },
  );

  it('normalizes a complete production configuration and launch product allowlist', () => {
    expect(
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_GOGOPASS_PRODUCT_IDS: ` ${launchProductIds}, gogopass_monthly_thb_v2 `,
      }),
    ).toEqual({
      acceptedEnvironment: 'production',
      apiBaseUrl: 'https://api.revenuecat.com/v1',
      apiKey: 'rc-secret-test-only',
      enabled: true,
      entitlementId: 'gogopass',
      pilotUserIds: ['65f0c0ffee1234567890abce', '65f0c0ffee1234567890abcf'],
      productIds: [...GOGOPASS_LAUNCH_PRODUCT_IDS].sort(),
      purchaseOpensAt: null,
      restoreBehavior: 'keep_original',
      tierId: '65f0c0ffee1234567890abcd',
      webhookAuthorization: `Bearer ${'a'.repeat(64)}`,
      webhookHmacSecret: 'b'.repeat(64),
    });
  });

  it('parses REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT and rejects malformed instants', () => {
    expect(
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT:
          GOGOPASS_SCHEDULED_PURCHASE_OPENS_AT,
      }).purchaseOpensAt?.toISOString(),
    ).toBe('2026-08-31T17:00:00.000Z');
    expect(() =>
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT: 'not-a-date',
      }),
    ).toThrow('REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT');
  });

  it('documents the scheduled Bangkok purchase open instant', () => {
    expect(GOGOPASS_SCHEDULED_PURCHASE_OPENS_AT).toBe(
      '2026-09-01T00:00:00+07:00',
    );
    expect(new Date(GOGOPASS_SCHEDULED_PURCHASE_OPENS_AT).toISOString()).toBe(
      '2026-08-31T17:00:00.000Z',
    );
  });

  it('rejects an enabled allowlist that omits launch v2 products', () => {
    expect(() =>
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_GOGOPASS_PRODUCT_IDS:
          'gogopass_monthly_thb,gogopass_annual_thb',
      }),
    ).toThrow('gogopass_monthly_thb_v2');
  });

  it('rejects sandbox entitlement truth in a production API', () => {
    expect(() =>
      createRevenueCatOptions({
        ...complete,
        NODE_ENV: 'production',
        REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
      }),
    ).toThrow('sandbox');
  });

  it('requires a bounded exact pilot cohort before enabling enrollment', () => {
    const { REVENUECAT_GOGOPASS_PILOT_USER_IDS: _omitted, ...withoutCohort } =
      complete;
    expect(() => createRevenueCatOptions(withoutCohort)).toThrow(
      'REVENUECAT_GOGOPASS_PILOT_USER_IDS',
    );
    expect(() =>
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_GOGOPASS_PILOT_USER_IDS: Array.from(
          { length: 101 },
          (_, index) => index.toString(16).padStart(24, '0'),
        ).join(','),
      }),
    ).toThrow('at most 100');
  });

  it('treats the Railway production environment as production even when NODE_ENV is absent', () => {
    expect(() =>
      createRevenueCatOptions({
        ...complete,
        RAILWAY_ENVIRONMENT_NAME: 'production',
        REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
      }),
    ).toThrow('sandbox');
  });

  it('lets an explicit Railway staging identity use sandbox truth with a production-mode Node runtime', () => {
    expect(
      createRevenueCatOptions({
        ...complete,
        NODE_ENV: 'production',
        RAILWAY_ENVIRONMENT_NAME: 'staging',
        REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
      }),
    ).toMatchObject({
      acceptedEnvironment: 'sandbox',
      enabled: true,
    });
  });

  it('pins the shipped API runtime image to NODE_ENV=production', () => {
    const dockerfile = readFileSync(
      resolve(__dirname, '../../Dockerfile'),
      'utf8',
    );

    expect(dockerfile).toMatch(/^ENV NODE_ENV=production$/m);
  });

  it('requires keep-original restore ownership and independent high-entropy webhook credentials', () => {
    expect(() =>
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_RESTORE_BEHAVIOR: 'transfer',
      }),
    ).toThrow('REVENUECAT_RESTORE_BEHAVIOR');
    expect(() =>
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_WEBHOOK_HMAC_SECRET: 'short',
      }),
    ).toThrow('REVENUECAT_WEBHOOK_HMAC_SECRET');
    expect(() =>
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_WEBHOOK_AUTHORIZATION: 'b'.repeat(64),
      }),
    ).toThrow('must differ');
  });

  it('documents launch v2 SKUs in .env.example and the Railway env matrix', () => {
    const envExample = readFileSync(
      resolve(__dirname, '../../.env.example'),
      'utf8',
    );
    const railwayMatrix = readFileSync(
      resolve(__dirname, '../../../../docs/railway-env-matrix.md'),
      'utf8',
    );

    for (const productId of GOGOPASS_REQUIRED_V2_PRODUCT_IDS) {
      expect(envExample).toContain(productId);
      expect(railwayMatrix).toContain(productId);
    }
    expect(envExample).toContain('REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT');
    expect(railwayMatrix).toContain('REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT');
    expect(railwayMatrix).toContain('REVENUECAT_ENTITLEMENTS_ENABLED=false');
    expect(railwayMatrix).toContain('EXPO_PUBLIC_ENABLE_GOGOPASS=0');
  });
});

describe('areRevenueCatEntitlementsEnabled', () => {
  const complete = {
    REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
    REVENUECAT_SECRET_API_KEY: 'rc-secret-test-only',
    REVENUECAT_WEBHOOK_AUTHORIZATION: `Bearer ${'a'.repeat(64)}`,
    REVENUECAT_WEBHOOK_HMAC_SECRET: 'b'.repeat(64),
    REVENUECAT_GOGOPASS_TIER_ID: '65f0c0ffee1234567890abcd',
    REVENUECAT_GOGOPASS_PILOT_USER_IDS: '65f0c0ffee1234567890abce',
    REVENUECAT_GOGOPASS_PRODUCT_IDS: GOGOPASS_REQUIRED_V2_PRODUCT_IDS.join(','),
    REVENUECAT_ACCEPTED_ENVIRONMENT: 'production',
    REVENUECAT_RESTORE_BEHAVIOR: 'keep_original',
  };

  it.each(['true', '1', ' YeS '])(
    'is on when the flag reads %p and both v2 products are configured',
    (flag) => {
      expect(
        areRevenueCatEntitlementsEnabled({
          ...complete,
          REVENUECAT_ENTITLEMENTS_ENABLED: flag,
        }),
      ).toBe(true);
    },
  );

  it('is off without throwing when the flag is on but a v2 product is not listed', () => {
    expect(
      areRevenueCatEntitlementsEnabled({
        ...complete,
        REVENUECAT_GOGOPASS_PRODUCT_IDS:
          'gogopass_annual_thb,gogopass_monthly_thb',
      }),
    ).toBe(false);
  });

  it('is off without throwing when the flag is on but the server secrets are missing', () => {
    expect(
      areRevenueCatEntitlementsEnabled({
        REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
      }),
    ).toBe(false);
  });

  it('is off when the flag is off, even with a complete configuration', () => {
    expect(
      areRevenueCatEntitlementsEnabled({
        ...complete,
        REVENUECAT_ENTITLEMENTS_ENABLED: 'false',
      }),
    ).toBe(false);
  });

  it('reads process.env when no env is passed', () => {
    const previous = process.env;
    try {
      process.env = { ...complete };
      expect(areRevenueCatEntitlementsEnabled()).toBe(true);
      process.env = { ...complete, REVENUECAT_ENTITLEMENTS_ENABLED: 'false' };
      expect(areRevenueCatEntitlementsEnabled()).toBe(false);
    } finally {
      process.env = previous;
    }
  });
});
