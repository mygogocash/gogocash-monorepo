import {
  normalizeGoGoPassPeriodType,
  type GoGoPassPeriodType,
} from '@gogocash/contracts';

type UnknownRecord = Record<string, unknown>;

export type RevenueCatEntitlementSnapshot =
  | {
      isActive: false;
      status: 'invalid';
    }
  | {
      isActive: false;
      originalAppUserId: string;
      providerObservedAt: Date;
      status: 'none';
    }
  | {
      environment?: 'production' | 'sandbox';
      expiresAt: Date;
      isActive: boolean;
      managementUrl?: string;
      originalAppUserId: string;
      originalPurchaseAt?: Date;
      /**
       * Store period of the entitlement's own subscription (`trial`, `intro`
       * or `normal`; a Play `prepaid` plan is `normal`). Absent when the
       * subscription or a known `period_type` is missing: never guessed.
       */
      periodType?: GoGoPassPeriodType;
      productId: string;
      providerObservedAt: Date;
      purchasedAt?: Date;
      status:
        'active' | 'billing_issue' | 'cancelled' | 'expired' | 'grace_period';
      store?: string;
      willRenew?: boolean;
    };

function record(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function date(value: unknown): Date | undefined {
  const raw = nonEmptyString(value);
  if (!raw) return undefined;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function millisecondDate(value: unknown): Date | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return undefined;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function safeManagementUrl(value: unknown): string | undefined {
  const raw = nonEmptyString(value);
  if (!raw || raw.length > 2048) return undefined;
  try {
    const parsed = new URL(raw);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      !parsed.hostname
    ) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function mapRevenueCatSubscriber(
  payload: unknown,
  entitlementId: string,
  now = new Date(),
): RevenueCatEntitlementSnapshot {
  const root = record(payload);
  const providerObservedAt = millisecondDate(root?.request_date_ms);
  const subscriber = record(root?.subscriber);
  const originalAppUserId = nonEmptyString(subscriber?.original_app_user_id);
  if (!subscriber || !originalAppUserId || !providerObservedAt) {
    return { isActive: false, status: 'invalid' };
  }
  const entitlements = record(subscriber?.entitlements);
  const entitlement = record(entitlements?.[entitlementId]);
  if (!entitlement) {
    return {
      isActive: false,
      originalAppUserId,
      providerObservedAt,
      status: 'none',
    };
  }

  const productId = nonEmptyString(entitlement.product_identifier);
  const rawExpiry = nonEmptyString(entitlement.expires_date);
  const expiresAt = date(rawExpiry);
  if (!productId || !rawExpiry || !expiresAt) {
    return { isActive: false, status: 'invalid' };
  }

  const graceExpiresAt = date(entitlement.grace_period_expires_date);
  const standardActive = expiresAt.getTime() > now.getTime();
  const graceActive = Boolean(
    graceExpiresAt && graceExpiresAt.getTime() > now.getTime(),
  );
  const effectiveExpiry =
    !standardActive && graceActive && graceExpiresAt
      ? graceExpiresAt
      : expiresAt;

  const subscriptions = record(subscriber?.subscriptions);
  const subscription = record(subscriptions?.[productId]);
  const unsubscribeDetectedAt = date(subscription?.unsubscribe_detected_at);
  const billingIssueDetectedAt = date(subscription?.billing_issues_detected_at);
  const isActive = standardActive || graceActive;
  const status = !isActive
    ? ('expired' as const)
    : !standardActive && graceActive
      ? ('grace_period' as const)
      : unsubscribeDetectedAt
        ? ('cancelled' as const)
        : billingIssueDetectedAt
          ? ('billing_issue' as const)
          : ('active' as const);

  const sandbox = subscription?.is_sandbox;
  const managementUrl = safeManagementUrl(subscriber.management_url);
  // Read from the subscription that backs the entitlement's current product,
  // so after a plan switch (monthly to annual, legacy to v2) the replaced
  // subscription's trial or cancellation state never leaks onto the new one.
  const periodType = normalizeGoGoPassPeriodType(subscription?.period_type);
  return {
    ...(sandbox === true
      ? { environment: 'sandbox' as const }
      : sandbox === false
        ? { environment: 'production' as const }
        : {}),
    expiresAt: effectiveExpiry,
    isActive,
    ...(managementUrl ? { managementUrl } : {}),
    originalAppUserId,
    ...(date(subscription?.original_purchase_date) ||
    date(entitlement.original_purchase_date)
      ? {
          originalPurchaseAt:
            date(subscription?.original_purchase_date) ??
            date(entitlement.original_purchase_date),
        }
      : {}),
    ...(periodType ? { periodType } : {}),
    productId,
    providerObservedAt,
    ...(date(subscription?.purchase_date) || date(entitlement.purchase_date)
      ? {
          purchasedAt:
            date(subscription?.purchase_date) ??
            date(entitlement.purchase_date),
        }
      : {}),
    status,
    ...(nonEmptyString(subscription?.store)
      ? { store: nonEmptyString(subscription?.store) }
      : {}),
    ...(subscription
      ? { willRenew: !unsubscribeDetectedAt && !billingIssueDetectedAt }
      : {}),
  };
}
