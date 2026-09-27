export type GoGoPassBillingPeriod = "annual" | "monthly";

export type RevenueCatClientConfiguration = {
  apiKey: string;
  appUserId: string;
};

export type RevenueCatClientErrorCode =
  | "configuration_changed"
  | "not_configured"
  | "operation_in_progress"
  | "package_mismatch"
  | "package_unavailable"
  | "plan_change_unsupported"
  | "plan_unchanged";

export class RevenueCatClientError extends Error {
  constructor(
    public readonly code: RevenueCatClientErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "RevenueCatClientError";
  }
}

export class RevenueCatPurchaseCancelledError extends Error {
  constructor() {
    super("RevenueCat purchase was cancelled by the customer.");
    this.name = "RevenueCatPurchaseCancelledError";
  }
}

/**
 * A Google Play purchase that is waiting on a slow payment method (cash,
 * bank transfer). The store has not charged yet; the entitlement arrives
 * through the webhook when the payment clears.
 */
export class RevenueCatPaymentPendingError extends Error {
  constructor() {
    super("RevenueCat purchase is waiting for the payment to clear.");
    this.name = "RevenueCatPaymentPendingError";
  }
}

/**
 * Google Play replacement modes a GoGoPass plan change uses (owner decision 6:
 * annual ranks above monthly, so an upgrade is immediate with the unused time
 * credited and a downgrade waits for the renewal).
 */
export type RevenueCatReplacementMode = "DEFERRED" | "WITH_TIME_PRORATION";

/**
 * Switches an active GoGoPass subscription to the other period inside the
 * same store subscription (one Apple group, one Play subscription). Only a
 * plan change carries it; a first purchase never does, so it can never turn
 * into a parallel second subscription.
 */
export type RevenueCatProductChange = {
  /** The member's current allowlisted product, from the server status. */
  readonly fromProductId: string;
  /** Google Play only. The App Store applies the group ranking itself. */
  readonly replacementMode: RevenueCatReplacementMode;
};

export type RevenueCatPlatformClient = {
  configure(configuration: RevenueCatClientConfiguration): Promise<void>;
  purchase(
    period: GoGoPassBillingPeriod,
    guard: RevenueCatPurchaseGuard,
    beginPurchase: () => Promise<void>,
    productChange?: RevenueCatProductChange,
  ): Promise<void>;
  restore?: () => Promise<void>;
  /** Whether this platform can switch periods in its own store sheet. */
  supportsPlanChange: boolean;
  supportsRestore: boolean;
};

/**
 * The one currency GoGoPass is sold in (owner decision 5: Thailand storefront
 * only; every benefit is THB). The price itself is never a client literal:
 * the paywall shows, and the store sheet charges, the store's own price for
 * the same allowlisted package (owner decision 1 is set up in the stores).
 */
export const GOGOPASS_PURCHASE_CURRENCY = "THB";

export type RevenueCatPurchaseGuard = {
  allowedProductIds: readonly string[];
  expectedAppUserId: string;
  expectedCurrencyCode: string;
};

export function assertRevenueCatIdentityMatches(
  configuredAppUserId: string | null,
  expectedAppUserId: string,
): void {
  if (
    !configuredAppUserId ||
    !expectedAppUserId.trim() ||
    configuredAppUserId !== expectedAppUserId
  ) {
    throw new RevenueCatClientError(
      "configuration_changed",
      "RevenueCat customer identity changed before the GoGoPass purchase started.",
    );
  }
}

/**
 * Whether the store's own billing period for a product (ISO 8601: "P1M",
 * "P1Y", "P12M") definitely contradicts the offering slot it sits in. A
 * RevenueCat package type is set by hand in the dashboard, so the yearly
 * product can land in the monthly slot; the paywall would then say
 * "฿490/month, renews every month" and the sheet would sell a year. An
 * unreported or unreadable period is not a contradiction: the slot is then
 * the only signal there is.
 */
export function isGoGoPassPeriodMismatch(
  slot: GoGoPassBillingPeriod,
  storePeriod: unknown,
): boolean {
  if (typeof storePeriod !== "string") return false;
  const match = /^P(\d{1,3})([DWMY])$/.exec(storePeriod.trim().toUpperCase());
  if (!match) return false;
  const count = Number(match[1]);
  const unit = match[2];
  const months = unit === "M" ? count : unit === "Y" ? count * 12 : null;
  return months !== (slot === "monthly" ? 1 : 12);
}

export function assertRevenueCatProductMatches(
  product: {
    currencyCode: unknown;
    identifier: unknown;
    price: unknown;
    /** The store's ISO 8601 billing period, when the SDK reports one. */
    subscriptionPeriod?: unknown;
  },
  guard: RevenueCatPurchaseGuard,
  /** The offering slot the package came from. */
  slot?: GoGoPassBillingPeriod,
): void {
  const currencyCode =
    typeof product.currencyCode === "string"
      ? product.currencyCode.trim().toUpperCase()
      : "";
  const expectedCurrencyCode = guard.expectedCurrencyCode.trim().toUpperCase();
  const productAllowed =
    typeof product.identifier === "string" &&
    guard.allowedProductIds.includes(product.identifier);
  // A real, positive store price. Which price is the store's call, not a
  // literal here: the paywall showed this same package's own price string.
  const pricePositive =
    typeof product.price === "number" &&
    Number.isFinite(product.price) &&
    product.price > 0;

  if (
    !productAllowed ||
    currencyCode !== expectedCurrencyCode ||
    !pricePositive ||
    (slot !== undefined &&
      isGoGoPassPeriodMismatch(slot, product.subscriptionPeriod))
  ) {
    throw new RevenueCatClientError(
      "package_mismatch",
      "RevenueCat product metadata did not match the server-approved GoGoPass terms.",
    );
  }
}

/**
 * Whether two RevenueCat product ids name the same store product. Google Play
 * subscriptions can be reported as `subscriptionId:basePlanId` on one side and
 * as the bare subscription id on the other. Two different base plans of one
 * subscription are different products (the monthly and the yearly plan).
 */
export function isSameGoGoPassProduct(left: unknown, right: unknown): boolean {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = left.trim();
  const b = right.trim();
  if (!a || !b) return false;
  if (a === b) return true;
  const aHasBasePlan = a.includes(":");
  const bHasBasePlan = b.includes(":");
  if (aHasBasePlan === bHasBasePlan) return false;
  return a.split(":")[0] === b.split(":")[0];
}

/**
 * Plan-change fence, checked against the live store offering before the store
 * sheet opens: the member's current product must be the OTHER period's
 * package in this same offering. That keeps a switch inside one Apple group or
 * one Play subscription, and refuses a product the offering does not carry (a
 * legacy SKU, another group) rather than risk a second, parallel subscription.
 */
export function assertRevenueCatPlanChangeMatches({
  change,
  currentPackageProductId,
  targetProductId,
}: {
  change: RevenueCatProductChange;
  currentPackageProductId: unknown;
  targetProductId: unknown;
}): void {
  if (isSameGoGoPassProduct(targetProductId, change.fromProductId)) {
    throw new RevenueCatClientError(
      "plan_unchanged",
      "The GoGoPass subscription is already on the selected plan.",
    );
  }
  if (!isSameGoGoPassProduct(currentPackageProductId, change.fromProductId)) {
    throw new RevenueCatClientError(
      "package_mismatch",
      "The current GoGoPass product is not part of this store offering.",
    );
  }
}

/** RevenueCat's PAYMENT_PENDING_ERROR ("20"). */
export function isRevenueCatPaymentPending(error: unknown): boolean {
  if (error instanceof RevenueCatPaymentPendingError) return true;
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; errorCode?: unknown };
  return (
    candidate.code === "20" ||
    candidate.errorCode === 20 ||
    candidate.errorCode === "20"
  );
}

export function isRevenueCatCancellation(error: unknown): boolean {
  if (error instanceof RevenueCatPurchaseCancelledError) return true;
  if (!error || typeof error !== "object") return false;
  const candidate = error as {
    code?: unknown;
    errorCode?: unknown;
    userCancelled?: unknown;
  };
  return (
    candidate.userCancelled === true ||
    candidate.code === "1" ||
    candidate.errorCode === 1 ||
    candidate.errorCode === "1"
  );
}
