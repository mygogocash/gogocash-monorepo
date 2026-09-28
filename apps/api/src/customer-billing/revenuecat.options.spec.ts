import {
  createRevenueCatOptions,
  GOGOPASS_LAUNCH_PRODUCT_IDS,
  GOGOPASS_REVIEW_SANDBOX_MAX_ACCOUNTS,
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
      reviewSandboxUserIds: [],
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

  describe('App Review sandbox allowlist (REVENUECAT_REVIEW_SANDBOX_USER_IDS)', () => {
    const reviewer = '65f0c0ffee1234567890abd0';

    it('defaults to no review accounts in both integration modes', () => {
      expect(createRevenueCatOptions({}).reviewSandboxUserIds).toEqual([]);
      expect(createRevenueCatOptions(complete).reviewSandboxUserIds).toEqual(
        [],
      );
    });

    it('normalizes the allowlist and keeps production entitlement truth in a production deployment', () => {
      expect(
        createRevenueCatOptions({
          ...complete,
          NODE_ENV: 'production',
          REVENUECAT_REVIEW_SANDBOX_USER_IDS: ` ${reviewer.toUpperCase()}, 65f0c0ffee1234567890abcf ,${reviewer}, `,
        }),
      ).toMatchObject({
        acceptedEnvironment: 'production',
        reviewSandboxUserIds: ['65f0c0ffee1234567890abcf', reviewer],
      });
    });

    it('parses the allowlist while the integration is disabled so a bad value fails before launch', () => {
      expect(
        createRevenueCatOptions({
          REVENUECAT_REVIEW_SANDBOX_USER_IDS: reviewer,
        }).reviewSandboxUserIds,
      ).toEqual([reviewer]);
      expect(() =>
        createRevenueCatOptions({
          REVENUECAT_REVIEW_SANDBOX_USER_IDS: 'reviewer@example.com',
        }),
      ).toThrow('REVENUECAT_REVIEW_SANDBOX_USER_IDS');
    });

    it('accepts only Mongo ObjectIds', () => {
      expect(() =>
        createRevenueCatOptions({
          ...complete,
          REVENUECAT_REVIEW_SANDBOX_USER_IDS: `${reviewer},11111111-2222-4333-8444-555555555555`,
        }),
      ).toThrow(
        'REVENUECAT_REVIEW_SANDBOX_USER_IDS must contain only Mongo ObjectIds.',
      );
    });

    it(`is bounded to ${GOGOPASS_REVIEW_SANDBOX_MAX_ACCOUNTS} review accounts`, () => {
      expect(GOGOPASS_REVIEW_SANDBOX_MAX_ACCOUNTS).toBe(5);
      expect(() =>
        createRevenueCatOptions({
          ...complete,
          REVENUECAT_REVIEW_SANDBOX_USER_IDS: Array.from(
            { length: GOGOPASS_REVIEW_SANDBOX_MAX_ACCOUNTS + 1 },
            (_, index) => (index + 1).toString(16).padStart(24, '0'),
          ).join(','),
        }),
      ).toThrow('at most 5');
    });

    it('never turns sandbox into the accepted environment of a production API', () => {
      expect(() =>
        createRevenueCatOptions({
          ...complete,
          NODE_ENV: 'production',
          REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
          REVENUECAT_REVIEW_SANDBOX_USER_IDS: reviewer,
        }),
      ).toThrow('sandbox');
    });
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
    expect(envExample).toMatch(/^REVENUECAT_REVIEW_SANDBOX_USER_IDS=$/m);
    expect(railwayMatrix).toContain('REVENUECAT_REVIEW_SANDBOX_USER_IDS');
    expect(railwayMatrix).toContain('REVENUECAT_ENTITLEMENTS_ENABLED=false');
    expect(railwayMatrix).toContain('EXPO_PUBLIC_ENABLE_GOGOPASS=0');
  });
});
