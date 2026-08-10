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
  | "package_unavailable";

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

export type RevenueCatPlatformClient = {
  configure(configuration: RevenueCatClientConfiguration): Promise<void>;
  purchase(
    period: GoGoPassBillingPeriod,
    guard: RevenueCatPurchaseGuard,
    beginPurchase: () => Promise<void>,
  ): Promise<void>;
  restore?: () => Promise<void>;
  supportsRestore: boolean;
};

export type RevenueCatPurchaseGuard = {
  allowedProductIds: readonly string[];
  expectedAppUserId: string;
  expectedCurrencyCode: string;
  expectedPrice: number;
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

export function assertRevenueCatProductMatches(
  product: {
    currencyCode: unknown;
    identifier: unknown;
    price: unknown;
  },
  guard: RevenueCatPurchaseGuard,
): void {
  const currencyCode =
    typeof product.currencyCode === "string"
      ? product.currencyCode.trim().toUpperCase()
      : "";
  const expectedCurrencyCode = guard.expectedCurrencyCode.trim().toUpperCase();
  const productAllowed =
    typeof product.identifier === "string" &&
    guard.allowedProductIds.includes(product.identifier);
  const priceMatches =
    typeof product.price === "number" &&
    Number.isFinite(product.price) &&
    product.price === guard.expectedPrice;

  if (
    !productAllowed ||
    currencyCode !== expectedCurrencyCode ||
    !priceMatches
  ) {
    throw new RevenueCatClientError(
      "package_mismatch",
      "RevenueCat product metadata did not match the server-approved GoGoPass terms.",
    );
  }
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
