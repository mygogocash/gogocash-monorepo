/**
 * Customer billing wire contract: the legacy Stripe subscription status and the
 * RevenueCat-backed GoGoPass status (`GET /customer-billing/gogopass`,
 * `POST /customer-billing/gogopass/sync`) plus the pilot enrollment permit.
 *
 * The API annotates its projection with these types and the customer app
 * validates responses with these guards, so a field one side emits and the
 * other rejects is a compile or test failure instead of a runtime "invalid
 * status" on a member's phone.
 *
 * COMPATIBILITY RULE. Binaries already in the field carry a strict copy of
 * the guard below. They reject the WHOLE payload when `purchaseBlockedReason`
 * or `enrollment.reason` holds a value outside what they shipped with, and
 * the account-deletion flow and the Me card then fall back to "could not
 * verify". Those two fields are therefore frozen. New vocabulary goes in the
 * new optional fields (`admissionReason`, `periodType`, `billingIssue`,
 * `planChange`, `trialFeeWaiverAllowance`), which older guards ignore.
 */

// ---------------------------------------------------------------------------
// Legacy Stripe status
// ---------------------------------------------------------------------------

/**
 * Legacy Stripe DTO for `GET /customer-billing/subscription`. Kept independent
 * from GoGoPass so RevenueCat-only fields never become a hidden requirement for
 * the existing Stripe billing screen.
 */
export type CustomerSubscriptionStatusResponse = {
  currentPeriodEnd?: string;
  enabled: boolean;
  isActive?: boolean;
  status: string;
};

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

/**
 * FROZEN. The only `purchaseBlockedReason` values shipped binaries accept.
 * Never add to this list; add to {@link GOGOPASS_ADMISSION_REASONS} and map
 * the new code in {@link toLegacyGoGoPassPurchaseBlockedReason}.
 */
export const GOGOPASS_PURCHASE_BLOCKED_REASONS = [
  "manual_membership_conflict",
  "pilot_capacity_reached",
  "pilot_not_invited",
  "purchase_not_open",
  "purchase_reconciliation_pending",
  "quest_incompatible",
  "tier_unavailable",
] as const;

export type GoGoPassPurchaseBlockedReason =
  (typeof GOGOPASS_PURCHASE_BLOCKED_REASONS)[number];

/**
 * Why this account cannot start a GoGoPass purchase right now. Absent means
 * admitted. This is the field new clients read; `purchaseBlockedReason` and
 * `enrollment.reason` are its legacy projections for older binaries.
 *
 * - Pilot mode: the seven legacy codes, unchanged in meaning.
 * - Public admission (brief section 6): `not_in_region`, `terms_required`,
 *   `already_active_other_store`, `sales_closed`.
 * - `unavailable`: generic closed state. It is also what
 *   {@link parseGoGoPassSubscriptionStatus} substitutes for a code this binary
 *   does not know, so an unknown future code fails closed instead of either
 *   opening checkout or rejecting the whole status.
 */
export const GOGOPASS_ADMISSION_REASONS = [
  ...GOGOPASS_PURCHASE_BLOCKED_REASONS,
  "already_active_other_store",
  "not_in_region",
  "sales_closed",
  "terms_required",
  "unavailable",
] as const;

export type GoGoPassAdmissionReason =
  (typeof GOGOPASS_ADMISSION_REASONS)[number];

/**
 * The provider's period for the current entitlement: `trial` is the free
 * month, `intro` a discounted introductory price, `normal` a full-price paid
 * period. Emitted only while the membership is active.
 */
export const GOGOPASS_PERIOD_TYPES = ["trial", "intro", "normal"] as const;

export type GoGoPassPeriodType = (typeof GOGOPASS_PERIOD_TYPES)[number];

/**
 * Who manages the subscription, classified from RevenueCat's raw `store` id.
 * The wire `store` field stays the raw id (older binaries accept any string);
 * clients classify it with {@link normalizeGoGoPassStore}.
 */
export const GOGOPASS_STORES = [
  "app_store",
  "play_store",
  "web",
  "promotional",
  "other",
] as const;

export type GoGoPassStore = (typeof GOGOPASS_STORES)[number];

/**
 * Where a plan change for this subscription happens, relative to the calling
 * client: in this app's store sheet, in the other platform's store, or on the
 * RevenueCat Web Billing manage page.
 */
export const GOGOPASS_PLAN_CHANGE_SCOPES = [
  "this_store",
  "other_store",
  "web",
] as const;

export type GoGoPassPlanChangeScope =
  (typeof GOGOPASS_PLAN_CHANGE_SCOPES)[number];

export type GoGoPassClientPlatform = "ios" | "android" | "web";

// ---------------------------------------------------------------------------
// DTOs
// ---------------------------------------------------------------------------

export type GoGoPassBenefitsSummary = {
  active?: boolean;
  questBoostPercent: number;
  ratingBoostPercent: number;
  withdrawFeeWaiverCapThb: number;
  withdrawFeeWaiversPerMonth: number;
};

export type GoGoPassEnrollmentSummary = {
  enrollmentOpen: boolean;
  maxMembers: number;
  /**
   * @deprecated FROZEN legacy field; read `admissionReason`. Present only
   * when pilot capacity really is the blocker.
   */
  reason?: "pilot_capacity_reached";
};

export type GoGoPassPlanChange = {
  /**
   * Server view: the active subscription may change period now (it is not in
   * a billing issue, its store supports self-serve changes and no change is
   * already pending). Whether the calling client can do it in-app is
   * {@link resolveGoGoPassPlanChangeScope}.
   */
  allowed: boolean;
  /** ISO instant a store-deferred change (a downgrade) takes effect. */
  effectiveAt?: string;
  /** Allowlisted product the subscription switches to at `effectiveAt`. */
  pendingProductId?: string;
};

/**
 * Backend DTO for `GET /customer-billing/gogopass` and
 * `POST /customer-billing/gogopass/sync`. RevenueCat owns entitlement truth;
 * this is the API's locally verified projection and pre-charge product
 * allowlist. Prices are never part of it: they come from the store offering.
 */
export type GoGoPassSubscriptionStatusResponse =
  CustomerSubscriptionStatusResponse & {
    /** Why a purchase cannot start now; absent means admitted. */
    admissionReason?: GoGoPassAdmissionReason;
    allowedProductIds?: string[];
    appUserId?: string;
    benefits?: GoGoPassBenefitsSummary;
    /**
     * True while the membership is active but the store reports a failed
     * renewal (billing issue or grace period): "fix payment in {store}".
     * Emitted whenever a RevenueCat membership exists.
     */
    billingIssue?: boolean;
    entitlementId?: string;
    enrollment?: GoGoPassEnrollmentSummary;
    isActive?: boolean;
    lastVerifiedAt?: string;
    managementUrl?: string;
    /** Current provider period; emitted only while active. */
    periodType?: GoGoPassPeriodType;
    /** Emitted only while active. */
    planChange?: GoGoPassPlanChange;
    productId?: string;
    /**
     * @deprecated FROZEN legacy projection of `admissionReason` for shipped
     * binaries; read `admissionReason`.
     */
    purchaseBlockedReason?: GoGoPassPurchaseBlockedReason;
    purchaseOpensAt?: string;
    /** Raw RevenueCat store id; classify with {@link normalizeGoGoPassStore}. */
    store?: string;
    /**
     * Withdrawal-fee waivers the server's trial-benefit policy still grants
     * this member during the free trial: 1 until the trial waiver is used
     * under the default `limited` policy, then 0; 0 when the member or the
     * trial benefits are barred (refund-abuse flag, App Review sandbox,
     * missing prerequisites). Sent only while `periodType` is `trial`;
     * absent otherwise. It is the server's decision, so clients never derive
     * trial copy from `benefits.withdrawFeeWaiversPerMonth`.
     */
    trialFeeWaiverAllowance?: number;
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

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

const LEGACY_PURCHASE_BLOCKED_REASON: Record<
  GoGoPassAdmissionReason,
  GoGoPassPurchaseBlockedReason
> = {
  manual_membership_conflict: "manual_membership_conflict",
  pilot_capacity_reached: "pilot_capacity_reached",
  pilot_not_invited: "pilot_not_invited",
  purchase_not_open: "purchase_not_open",
  purchase_reconciliation_pending: "purchase_reconciliation_pending",
  quest_incompatible: "quest_incompatible",
  tier_unavailable: "tier_unavailable",
  // Shipped binaries render every legacy code except capacity, pending and
  // not-open as their generic "unavailable" state. `tier_unavailable` lands
  // there without claiming the pilot is full or showing a launch date.
  already_active_other_store: "tier_unavailable",
  not_in_region: "tier_unavailable",
  sales_closed: "tier_unavailable",
  terms_required: "tier_unavailable",
  unavailable: "tier_unavailable",
};

/**
 * The `purchaseBlockedReason` a shipped binary can understand for an
 * admission reason. Exhaustive by type: a new admission reason without a
 * mapping does not compile.
 */
export function toLegacyGoGoPassPurchaseBlockedReason(
  reason: GoGoPassAdmissionReason,
): GoGoPassPurchaseBlockedReason {
  return LEGACY_PURCHASE_BLOCKED_REASON[reason];
}

function normalizedToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const token = value.trim().toLowerCase();
  return token ? token : undefined;
}

/**
 * Classify RevenueCat's raw `store` id. `rc_billing` (RevenueCat Web Billing)
 * and `stripe` are both managed on the web; `mac_app_store` shares Apple
 * subscriptions. Unknown non-empty ids are `other`; blank is `undefined`.
 */
export function normalizeGoGoPassStore(
  value: unknown,
): GoGoPassStore | undefined {
  const token = normalizedToken(value);
  if (!token) return undefined;
  if (token === "app_store" || token === "mac_app_store") return "app_store";
  if (token === "play_store") return "play_store";
  if (token === "rc_billing" || token === "stripe") return "web";
  if (token === "promotional") return "promotional";
  return "other";
}

/**
 * Map RevenueCat's `period_type` onto the contract. `prepaid` (a Play prepaid
 * plan) is a paid period, so it is `normal`. Anything else is `undefined`: an
 * unknown period is never guessed to be a trial or a paid month.
 */
export function normalizeGoGoPassPeriodType(
  value: unknown,
): GoGoPassPeriodType | undefined {
  const token = normalizedToken(value);
  if (token === "prepaid") return "normal";
  return isGoGoPassPeriodType(token) ? token : undefined;
}

/**
 * Where the calling client sends a member who wants to change period. `null`
 * means there is no self-serve path (promotional, unknown store, or no store).
 */
export function resolveGoGoPassPlanChangeScope(
  store: string | undefined,
  platform: GoGoPassClientPlatform,
): GoGoPassPlanChangeScope | null {
  const kind = normalizeGoGoPassStore(store);
  if (kind === "web") return "web";
  if (kind === "app_store") {
    return platform === "ios" ? "this_store" : "other_store";
  }
  if (kind === "play_store") {
    return platform === "android" ? "this_store" : "other_store";
  }
  return null;
}

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isDateString(value: unknown): value is string {
  return isNonEmptyString(value) && Number.isFinite(Date.parse(value));
}

function isOneOf<T extends string>(
  values: readonly T[],
  value: unknown,
): value is T {
  return (
    typeof value === "string" && (values as readonly string[]).includes(value)
  );
}

function isGoGoPassPeriodType(value: unknown): value is GoGoPassPeriodType {
  return isOneOf(GOGOPASS_PERIOD_TYPES, value);
}

function isGoGoPassProductIdList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonEmptyString);
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

function isTrialFeeWaiverAllowance(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isGoGoPassBenefits(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  return (
    isOptionalBoolean(value.active) &&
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

function isGoGoPassPlanChange(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value) || typeof value.allowed !== "boolean") return false;
  const hasPending = value.pendingProductId !== undefined;
  const hasEffectiveAt = value.effectiveAt !== undefined;
  return (
    hasPending === hasEffectiveAt &&
    (!hasPending || isNonEmptyString(value.pendingProductId)) &&
    (!hasEffectiveAt || isDateString(value.effectiveAt))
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
  return (
    typeof payload.enabled === "boolean" &&
    isNonEmptyString(payload.status) &&
    (payload.currentPeriodEnd === undefined ||
      isDateString(payload.currentPeriodEnd)) &&
    isOptionalBoolean(payload.isActive)
  );
}

/**
 * Strictly narrow an unknown payload to the RevenueCat-backed GoGoPass
 * projection. Every present field must be well formed. Prefer
 * {@link parseGoGoPassSubscriptionStatus} when reading a live response: it
 * tolerates vocabulary a newer server adds.
 */
export function isGoGoPassSubscriptionStatus(
  payload: unknown,
): payload is GoGoPassSubscriptionStatusResponse {
  if (!isCustomerSubscriptionStatus(payload)) return false;
  const candidate = payload as Record<string, unknown>;
  if (
    candidate.managementUrl !== undefined &&
    !isSafeGoGoPassManagementUrl(candidate.managementUrl)
  ) {
    return false;
  }
  if (
    !isGoGoPassBenefits(candidate.benefits) ||
    !isGoGoPassEnrollment(candidate.enrollment) ||
    !isGoGoPassPlanChange(candidate.planChange) ||
    (candidate.purchaseBlockedReason !== undefined &&
      !isOneOf(
        GOGOPASS_PURCHASE_BLOCKED_REASONS,
        candidate.purchaseBlockedReason,
      )) ||
    (candidate.admissionReason !== undefined &&
      !isOneOf(GOGOPASS_ADMISSION_REASONS, candidate.admissionReason)) ||
    (candidate.periodType !== undefined &&
      !isGoGoPassPeriodType(candidate.periodType))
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
    !isOptionalBoolean(candidate.willRenew) ||
    !isOptionalBoolean(candidate.billingIssue) ||
    (candidate.trialFeeWaiverAllowance !== undefined &&
      !isTrialFeeWaiverAllowance(candidate.trialFeeWaiverAllowance))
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

/**
 * Forward-compatible reader for a live status response. Returns a validated
 * shallow copy, or `null`.
 *
 * Identity, product allowlist, management URL, dates, booleans and the frozen
 * legacy fields stay strict. Only the vocabularies a newer server may grow
 * are tolerated: an unknown `admissionReason` becomes `unavailable` (fails
 * closed), an unknown `periodType` is dropped (never guessed), a malformed
 * `planChange` is dropped (no in-app change is offered), and a
 * `trialFeeWaiverAllowance` that is not a whole non-negative number, or that
 * arrives outside a trial, is dropped (no trial waiver is promised).
 */
export function parseGoGoPassSubscriptionStatus(
  payload: unknown,
): GoGoPassSubscriptionStatusResponse | null {
  if (!isRecord(payload)) return null;
  const candidate: Record<string, unknown> = { ...payload };
  if (
    candidate.admissionReason !== undefined &&
    !isOneOf(GOGOPASS_ADMISSION_REASONS, candidate.admissionReason)
  ) {
    candidate.admissionReason = "unavailable";
  }
  if (
    candidate.periodType !== undefined &&
    !isGoGoPassPeriodType(candidate.periodType)
  ) {
    delete candidate.periodType;
  }
  if (!isGoGoPassPlanChange(candidate.planChange)) {
    delete candidate.planChange;
  }
  if (
    candidate.trialFeeWaiverAllowance !== undefined &&
    (candidate.periodType !== "trial" ||
      !isTrialFeeWaiverAllowance(candidate.trialFeeWaiverAllowance))
  ) {
    delete candidate.trialFeeWaiverAllowance;
  }
  return isGoGoPassSubscriptionStatus(candidate) ? candidate : null;
}
