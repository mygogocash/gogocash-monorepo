import { createRevenueCatOptions } from './revenuecat.options';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('createRevenueCatOptions', () => {
  const complete = {
    REVENUECAT_ENTITLEMENTS_ENABLED: 'true',
    REVENUECAT_SECRET_API_KEY: 'rc-secret-test-only',
    REVENUECAT_WEBHOOK_AUTHORIZATION: `Bearer ${'a'.repeat(64)}`,
    REVENUECAT_WEBHOOK_HMAC_SECRET: 'b'.repeat(64),
    REVENUECAT_GOGOPASS_TIER_ID: '65f0c0ffee1234567890abcd',
    REVENUECAT_GOGOPASS_PILOT_USER_IDS:
      '65f0c0ffee1234567890abce,65f0c0ffee1234567890abcf',
    REVENUECAT_GOGOPASS_PRODUCT_IDS: 'gogopass_monthly_thb,gogopass_annual_thb',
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

  it('normalizes a complete production configuration and product allowlist', () => {
    expect(
      createRevenueCatOptions({
        ...complete,
        REVENUECAT_GOGOPASS_PRODUCT_IDS:
          ' gogopass_monthly_thb, gogopass_annual_thb, gogopass_monthly_thb ',
      }),
    ).toEqual({
      acceptedEnvironment: 'production',
      apiBaseUrl: 'https://api.revenuecat.com/v1',
      apiKey: 'rc-secret-test-only',
      enabled: true,
      entitlementId: 'gogopass',
      pilotUserIds: ['65f0c0ffee1234567890abce', '65f0c0ffee1234567890abcf'],
      productIds: ['gogopass_annual_thb', 'gogopass_monthly_thb'],
      restoreBehavior: 'keep_original',
      tierId: '65f0c0ffee1234567890abcd',
      webhookAuthorization: `Bearer ${'a'.repeat(64)}`,
      webhookHmacSecret: 'b'.repeat(64),
    });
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
});
