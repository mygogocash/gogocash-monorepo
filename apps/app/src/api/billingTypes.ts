// Legacy Stripe DTO for GET /customer-billing/subscription. Keep this contract
// independent from GoGoPass so RevenueCat-only fields never become a hidden
// requirement for the existing Stripe billing screen.
export type CustomerSubscriptionStatusResponse = {
  currentPeriodEnd?: string;
  enabled: boolean;
  isActive?: boolean;
  status: string;
};

export type GoGoPassPurchaseBlockedReason =
  | "manual_membership_conflict"
  | "pilot_capacity_reached"
  | "pilot_not_invited"
  | "purchase_not_open"
  | "purchase_reconciliation_pending"
  | "quest_incompatible"
  | "tier_unavailable";

// Backend DTO for GET /customer-billing/gogopass and POST
// /customer-billing/gogopass/sync. RevenueCat owns entitlement truth; this is
// the API's locally verified projection and pre-charge product allowlist.
export type GoGoPassSubscriptionStatusResponse =
  CustomerSubscriptionStatusResponse & {
    allowedProductIds?: string[];
    appUserId?: string;
    benefits?: {
      active?: boolean;
      questBoostPercent: number;
      ratingBoostPercent: number;
      withdrawFeeWaiverCapThb: number;
      withdrawFeeWaiversPerMonth: number;
    };
    entitlementId?: string;
    enrollment?: {
      enrollmentOpen: boolean;
      maxMembers: number;
      reason?: "pilot_capacity_reached";
    };
    isActive?: boolean;
    lastVerifiedAt?: string;
    managementUrl?: string;
    productId?: string;
    purchaseBlockedReason?: GoGoPassPurchaseBlockedReason;
    purchaseOpensAt?: string;
    store?: string;
    willRenew?: boolean;
  };

export type GoGoPassEnrollmentPermitResponse = {
  permit:
    | {
        status: "activated";
      }
    | {
        attemptId: string;
        status: "purchase_started";
      }
    | {
        attemptId: string;
        expiresAt: string;
        status: "reserved";
      };
};

export type GoGoPassEnrollmentPermitReleaseResponse = {
  released: boolean;
};

export type GoGoPassEnrollmentPermitStartResponse = {
  permit: {
    attemptId: string;
    status: "purchase_started";
  };
};

export type GoGoPassEnrollmentPermitRequest = {
  attemptId: string;
};

const GOGOPASS_PURCHASE_BLOCKED_REASONS = new Set<string>([
  "manual_membership_conflict",
  "pilot_capacity_reached",
  "pilot_not_invited",
  "purchase_not_open",
  "purchase_reconciliation_pending",
  "quest_incompatible",
  "tier_unavailable",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isDateString(value: unknown): value is string {
  return isNonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function isGoGoPassProductIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonEmptyString);
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isGoGoPassBenefits(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return (
    (value.active === undefined || typeof value.active === "boolean") &&
    isFiniteNonNegativeNumber(value.questBoostPercent) &&
    isFiniteNonNegativeNumber(value.ratingBoostPercent) &&
    isFiniteNonNegativeNumber(value.withdrawFeeWaiverCapThb) &&
    isFiniteNonNegativeNumber(value.withdrawFeeWaiversPerMonth)
  );
}

function isGoGoPassEnrollment(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return (
    typeof value.enrollmentOpen === "boolean" &&
    Number.isInteger(value.maxMembers) &&
    isFiniteNonNegativeNumber(value.maxMembers) &&
    (value.reason === undefined || value.reason === "pilot_capacity_reached")
  );
}

export function isSafeGoGoPassManagementUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Narrow an unknown backend payload to the subscription status shape. */
export function isCustomerSubscriptionStatus(
  payload: unknown,
): payload is CustomerSubscriptionStatusResponse {
  if (!isRecord(payload)) return false;
  const candidate = payload;
  if (
    typeof candidate.enabled !== "boolean" ||
    !isNonEmptyString(candidate.status) ||
    (candidate.currentPeriodEnd !== undefined &&
      !isDateString(candidate.currentPeriodEnd)) ||
    (candidate.isActive !== undefined &&
      typeof candidate.isActive !== "boolean")
  ) {
    return false;
  }
  return true;
}

/** Narrow an unknown payload to the RevenueCat-backed GoGoPass projection. */
export function isGoGoPassSubscriptionStatus(
  payload: unknown,
): payload is GoGoPassSubscriptionStatusResponse {
  if (!isCustomerSubscriptionStatus(payload)) return false;
  const candidate = payload as GoGoPassSubscriptionStatusResponse;
  if (
    candidate.managementUrl !== undefined &&
    !isSafeGoGoPassManagementUrl(candidate.managementUrl)
  ) {
    return false;
  }
  if (
    !isGoGoPassBenefits(candidate.benefits) ||
    !isGoGoPassEnrollment(candidate.enrollment) ||
    (candidate.purchaseBlockedReason !== undefined &&
      !GOGOPASS_PURCHASE_BLOCKED_REASONS.has(candidate.purchaseBlockedReason))
  ) {
    return false;
  }
  if (
    (candidate.allowedProductIds !== undefined &&
      !isGoGoPassProductIdList(candidate.allowedProductIds)) ||
    (candidate.appUserId !== undefined &&
      !isNonEmptyString(candidate.appUserId)) ||
    (candidate.entitlementId !== undefined &&
      !isNonEmptyString(candidate.entitlementId)) ||
    (candidate.lastVerifiedAt !== undefined &&
      !isDateString(candidate.lastVerifiedAt)) ||
    (candidate.productId !== undefined &&
      !isNonEmptyString(candidate.productId)) ||
    (candidate.purchaseOpensAt !== undefined &&
      !isDateString(candidate.purchaseOpensAt)) ||
    (candidate.store !== undefined && !isNonEmptyString(candidate.store)) ||
    (candidate.willRenew !== undefined &&
      typeof candidate.willRenew !== "boolean")
  ) {
    return false;
  }
  if (!candidate.enabled) return true;
  return (
    isGoGoPassProductIdList(candidate.allowedProductIds) &&
    candidate.allowedProductIds.length > 0 &&
    isNonEmptyString(candidate.appUserId) &&
    isNonEmptyString(candidate.entitlementId) &&
    typeof candidate.isActive === "boolean"
  );
}
