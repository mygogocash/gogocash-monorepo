import type {
  RevenueCatEnvironment,
  RevenueCatOptions,
} from './revenuecat.types';
import { isProductionDeployment } from './revenuecat-deployment-environment';
import { isEnabledFlag } from './gogopass-quest-compatibility';

const DEFAULT_API_BASE_URL = 'https://api.revenuecat.com/v1';

/**
 * Launch allowlist for THB 49/490 + P3M trial (Web Billing v2) plus legacy
 * ฿39/฿390 SKUs kept until no active memberships remain. Enabling
 * REVENUECAT_ENTITLEMENTS_ENABLED without both v2 ids fails closed.
 */
export const GOGOPASS_LAUNCH_PRODUCT_IDS = [
  'gogopass_annual_thb_v2',
  'gogopass_monthly_thb_v2',
  'gogopass_annual_thb',
  'gogopass_monthly_thb',
] as const;

export const GOGOPASS_REQUIRED_V2_PRODUCT_IDS = [
  'gogopass_annual_thb_v2',
  'gogopass_monthly_thb_v2',
] as const;

/**
 * Documented post–quest public purchase open (Asia/Bangkok midnight after the
 * August window ends 2026-08-31 23:59). Set on Railway as
 * REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT — not a silent code default when unset.
 */
export const GOGOPASS_SCHEDULED_PURCHASE_OPENS_AT = '2026-09-01T00:00:00+07:00';

function value(env: Record<string, string | undefined>, name: string): string {
  const result = env[name]?.trim();
  return result && result !== 'undefined' && result !== 'null' ? result : '';
}

function required(
  env: Record<string, string | undefined>,
  name: string,
): string {
  const result = value(env, name);
  if (!result) {
    throw new Error(
      `${name} is required when REVENUECAT_ENTITLEMENTS_ENABLED is true.`,
    );
  }
  return result;
}

function parsePilotUserIds(
  env: Record<string, string | undefined>,
  requiredForEnrollment: boolean,
): string[] {
  const raw = requiredForEnrollment
    ? required(env, 'REVENUECAT_GOGOPASS_PILOT_USER_IDS')
    : value(env, 'REVENUECAT_GOGOPASS_PILOT_USER_IDS');
  const userIds = [
    ...new Set(
      raw
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  ].sort();
  if (userIds.length > 100) {
    throw new Error(
      'REVENUECAT_GOGOPASS_PILOT_USER_IDS must contain at most 100 users.',
    );
  }
  if (userIds.some((userId) => !/^[a-f0-9]{24}$/.test(userId))) {
    throw new Error(
      'REVENUECAT_GOGOPASS_PILOT_USER_IDS must contain only Mongo ObjectIds.',
    );
  }
  return userIds;
}

/**
 * App Review sandbox (owner decision 8): the few review accounts whose
 * sandbox purchases a production API may record. Store review needs one
 * account per store, so the list stays tiny.
 */
export const GOGOPASS_REVIEW_SANDBOX_MAX_ACCOUNTS = 5;

function parseReviewSandboxUserIds(
  env: Record<string, string | undefined>,
): string[] {
  const userIds = [
    ...new Set(
      value(env, 'REVENUECAT_REVIEW_SANDBOX_USER_IDS')
        .split(',')
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  ].sort();
  if (userIds.length > GOGOPASS_REVIEW_SANDBOX_MAX_ACCOUNTS) {
    throw new Error(
      `REVENUECAT_REVIEW_SANDBOX_USER_IDS must contain at most ${GOGOPASS_REVIEW_SANDBOX_MAX_ACCOUNTS} accounts.`,
    );
  }
  if (userIds.some((userId) => !/^[a-f0-9]{24}$/.test(userId))) {
    throw new Error(
      'REVENUECAT_REVIEW_SANDBOX_USER_IDS must contain only Mongo ObjectIds.',
    );
  }
  return userIds;
}

function parseGoGoPassPurchaseOpensAt(
  env: Record<string, string | undefined>,
): Date | null {
  const raw = value(env, 'REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT');
  if (!raw) return null;
  const opensAt = new Date(raw);
  if (!Number.isFinite(opensAt.getTime())) {
    throw new Error(
      'REVENUECAT_GOGOPASS_PURCHASE_OPENS_AT must be a valid ISO-8601 instant.',
    );
  }
  return opensAt;
}

/** Inclusive: purchases open at and after the configured instant. */
export function isGoGoPassPurchaseScheduleOpen(
  purchaseOpensAt: Date | null,
  now: Date,
): boolean {
  if (!purchaseOpensAt) return true;
  return now.getTime() >= purchaseOpensAt.getTime();
}

export function createRevenueCatOptions(
  env: Record<string, string | undefined> = process.env,
): RevenueCatOptions {
  const integrationEnabled = isEnabledFlag(
    value(env, 'REVENUECAT_ENTITLEMENTS_ENABLED'),
  );
  const entitlementId = value(env, 'REVENUECAT_ENTITLEMENT_ID') || 'gogopass';
  const purchaseOpensAt = parseGoGoPassPurchaseOpensAt(env);
  // Parsed in both modes so a bad value fails at boot, before launch. It
  // never changes `acceptedEnvironment`: a production API still refuses
  // sandbox as its entitlement truth.
  const reviewSandboxUserIds = parseReviewSandboxUserIds(env);
  if (!integrationEnabled) {
    const pilotUserIds = parsePilotUserIds(env, false);
    const tierId = value(env, 'REVENUECAT_GOGOPASS_TIER_ID');
    if (tierId && !/^[a-f0-9]{24}$/i.test(tierId)) {
      throw new Error('REVENUECAT_GOGOPASS_TIER_ID must be a Mongo ObjectId.');
    }
    const productIds = [
      ...new Set(
        value(env, 'REVENUECAT_GOGOPASS_PRODUCT_IDS')
          .split(',')
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
    ].sort();
    const environment =
      value(env, 'REVENUECAT_ACCEPTED_ENVIRONMENT') || 'production';
    if (environment !== 'production' && environment !== 'sandbox') {
      throw new Error(
        'REVENUECAT_ACCEPTED_ENVIRONMENT must be production or sandbox.',
      );
    }
    if (isProductionDeployment(env) && environment === 'sandbox') {
      throw new Error(
        'REVENUECAT_ACCEPTED_ENVIRONMENT cannot be sandbox in a production deployment.',
      );
    }
    return {
      acceptedEnvironment: environment as RevenueCatEnvironment,
      apiBaseUrl: DEFAULT_API_BASE_URL,
      apiKey: '',
      enabled: false,
      entitlementId,
      pilotUserIds,
      productIds,
      purchaseOpensAt,
      restoreBehavior: 'keep_original',
      reviewSandboxUserIds,
      tierId: tierId.toLowerCase(),
      webhookAuthorization: '',
      webhookHmacSecret: '',
    };
  }

  const apiKey = required(env, 'REVENUECAT_SECRET_API_KEY');
  const pilotUserIds = parsePilotUserIds(env, true);
  const tierId = required(env, 'REVENUECAT_GOGOPASS_TIER_ID');
  if (!/^[a-f0-9]{24}$/i.test(tierId)) {
    throw new Error('REVENUECAT_GOGOPASS_TIER_ID must be a Mongo ObjectId.');
  }
  const productIds = [
    ...new Set(
      required(env, 'REVENUECAT_GOGOPASS_PRODUCT_IDS')
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean),
    ),
  ].sort();
  if (productIds.length === 0) {
    throw new Error(
      'REVENUECAT_GOGOPASS_PRODUCT_IDS must contain at least one product.',
    );
  }
  const missingLaunchSkus = GOGOPASS_REQUIRED_V2_PRODUCT_IDS.filter(
    (productId) => !productIds.includes(productId),
  );
  if (missingLaunchSkus.length > 0) {
    throw new Error(
      `REVENUECAT_GOGOPASS_PRODUCT_IDS must include launch v2 products (${missingLaunchSkus.join(', ')}).`,
    );
  }
  const environment = required(env, 'REVENUECAT_ACCEPTED_ENVIRONMENT');
  if (environment !== 'production' && environment !== 'sandbox') {
    throw new Error(
      'REVENUECAT_ACCEPTED_ENVIRONMENT must be production or sandbox.',
    );
  }
  if (isProductionDeployment(env) && environment === 'sandbox') {
    throw new Error(
      'REVENUECAT_ACCEPTED_ENVIRONMENT cannot be sandbox in a production deployment.',
    );
  }
  const restoreBehavior = required(env, 'REVENUECAT_RESTORE_BEHAVIOR');
  if (restoreBehavior !== 'keep_original') {
    throw new Error(
      'REVENUECAT_RESTORE_BEHAVIOR must be keep_original and must attest the matching RevenueCat dashboard setting.',
    );
  }

  const webhookAuthorization = required(
    env,
    'REVENUECAT_WEBHOOK_AUTHORIZATION',
  );
  if (Buffer.byteLength(webhookAuthorization, 'utf8') < 32) {
    throw new Error(
      'REVENUECAT_WEBHOOK_AUTHORIZATION must contain at least 32 bytes of entropy.',
    );
  }
  const webhookHmacSecret = required(env, 'REVENUECAT_WEBHOOK_HMAC_SECRET');
  if (!/^[a-f0-9]{64}$/i.test(webhookHmacSecret)) {
    throw new Error(
      'REVENUECAT_WEBHOOK_HMAC_SECRET must be the 64-hex signing secret issued by RevenueCat.',
    );
  }
  if (webhookAuthorization === webhookHmacSecret) {
    throw new Error(
      'REVENUECAT_WEBHOOK_AUTHORIZATION and REVENUECAT_WEBHOOK_HMAC_SECRET must differ.',
    );
  }

  const apiBaseUrl =
    value(env, 'REVENUECAT_API_BASE_URL') || DEFAULT_API_BASE_URL;
  let parsedBaseUrl: URL;
  try {
    parsedBaseUrl = new URL(apiBaseUrl);
  } catch {
    throw new Error('REVENUECAT_API_BASE_URL must be a valid HTTPS URL.');
  }
  if (parsedBaseUrl.protocol !== 'https:') {
    throw new Error('REVENUECAT_API_BASE_URL must be a valid HTTPS URL.');
  }

  return {
    acceptedEnvironment: environment as RevenueCatEnvironment,
    apiBaseUrl: apiBaseUrl.replace(/\/+$/, ''),
    apiKey,
    enabled: true,
    entitlementId,
    pilotUserIds,
    productIds,
    purchaseOpensAt,
    restoreBehavior: 'keep_original',
    reviewSandboxUserIds,
    tierId: tierId.toLowerCase(),
    webhookAuthorization,
    webhookHmacSecret,
  };
}
