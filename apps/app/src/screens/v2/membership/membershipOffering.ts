import {
  GOGOPASS_PURCHASE_CURRENCY,
  isGoGoPassPeriodMismatch,
  type GoGoPassBillingPeriod,
} from "@mobile/billing/revenuecatClient.types";

/*
 * Store-sourced GoGoPass plan data for the v2 paywall (brief section 3).
 *
 * Every price, currency and free trial the paywall shows comes from the store
 * offering the RevenueCat SDK returns for THIS member: StoreKit on iOS, Play
 * Billing on Android, RevenueCat Web Billing on web. Nothing here is a literal,
 * so a price change in App Store Connect, the Play Console or RevenueCat
 * reaches the screen without a release, and the paywall can never quote a
 * price the store sheet then contradicts.
 *
 * Money is carried as integer micro-units next to the store's own formatted
 * string. Comparisons and the "save vs 12 monthly payments" figure are integer
 * arithmetic; the formatted string is rendered verbatim.
 */

export type MembershipPeriodUnit = "D" | "W" | "M" | "Y";

export type MembershipIsoPeriod = {
  /** Normalised ISO 8601 duration, e.g. "P1M". */
  readonly iso: string;
  readonly unit: MembershipPeriodUnit;
  readonly value: number;
};

export type MembershipTrialOffer = {
  /** Length of the free phase, from the store. */
  readonly period: MembershipIsoPeriod;
};

export type MembershipStorePlan = {
  readonly period: GoGoPassBillingPeriod;
  readonly productId: string;
  /** The store's localized price string (symbol and all). Rendered verbatim. */
  readonly priceString: string;
  /** The same price as integer micro-units (1 THB = 1,000,000). */
  readonly priceMicros: number;
  /** ISO 4217, upper case. */
  readonly currencyCode: string;
  /**
   * Present only when the store says this member can start a free trial on
   * this product. Absent means "show the regular price", which is also the
   * safe answer whenever eligibility is unknown.
   */
  readonly trial: MembershipTrialOffer | null;
};

export type MembershipStoreOffering = {
  readonly annual: MembershipStorePlan | null;
  readonly monthly: MembershipStorePlan | null;
};

export type MembershipOfferingErrorCode = "not_configured" | "unavailable";

export class MembershipOfferingError extends Error {
  constructor(
    public readonly code: MembershipOfferingErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "MembershipOfferingError";
  }
}

/** Parse a store ISO 8601 duration ("P1M", "P7D", "P1Y"). Anything else is null. */
export function parseMembershipIsoPeriod(
  value: unknown,
): MembershipIsoPeriod | null {
  if (typeof value !== "string") return null;
  const match = /^P(\d{1,3})([DWMY])$/.exec(value.trim().toUpperCase());
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isSafeInteger(count) || count <= 0) return null;
  const unit = match[2] as MembershipPeriodUnit;
  return { iso: `P${count}${unit}`, unit, value: count };
}

/**
 * Native SDKs report the price as a JS number (49, 490, 49.99). Converting to
 * integer micro-units once, here, keeps every later comparison integer-only.
 */
export function toMembershipPriceMicros(price: unknown): number | null {
  if (typeof price !== "number" || !Number.isFinite(price) || price < 0) {
    return null;
  }
  const micros = Math.round(price * 1_000_000);
  return Number.isSafeInteger(micros) ? micros : null;
}

function cleanString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

/**
 * The same terms the purchase guard applies before a store sheet opens
 * (`assertRevenueCatProductMatches`): a product the server allowlisted, sold
 * in the GoGoPass currency, at a positive store price, for the period its
 * offering slot names. A product the purchase would refuse is never priced
 * here, so a CTA can never promise a sale the guard then blocks. Which price
 * is always the store's own.
 */
function isPurchasableTerms(
  period: GoGoPassBillingPeriod,
  productId: string,
  currencyCode: string,
  priceMicros: number,
  storePeriod: unknown,
  allowedProductIds: readonly string[],
): boolean {
  return (
    allowedProductIds.includes(productId) &&
    currencyCode === GOGOPASS_PURCHASE_CURRENCY &&
    priceMicros > 0 &&
    !isGoGoPassPeriodMismatch(period, storePeriod)
  );
}

function basePlan(
  period: GoGoPassBillingPeriod,
  fields: {
    currencyCode: unknown;
    identifier: unknown;
    priceMicros: number | null;
    priceString: unknown;
    /** The store's ISO 8601 billing period, when reported. */
    storePeriod: unknown;
  },
  allowedProductIds: readonly string[],
): Omit<MembershipStorePlan, "trial"> | null {
  const productId = cleanString(fields.identifier);
  const priceString = cleanString(fields.priceString);
  const currencyCode = cleanString(fields.currencyCode)?.toUpperCase() ?? null;
  if (
    !productId ||
    !priceString ||
    !currencyCode ||
    fields.priceMicros === null ||
    !isPurchasableTerms(
      period,
      productId,
      currencyCode,
      fields.priceMicros,
      fields.storePeriod,
      allowedProductIds,
    )
  ) {
    return null;
  }
  return {
    currencyCode,
    period,
    priceMicros: fields.priceMicros,
    priceString,
    productId,
  };
}

/** The slice of a react-native-purchases package the paywall reads. */
export type NativeOfferingPackage = {
  readonly product: {
    readonly currencyCode: string;
    /** Google Play only: the option `purchasePackage` buys by default. */
    readonly defaultOption?: {
      readonly freePhase?: {
        readonly billingPeriod?: { readonly iso8601?: string } | null;
      } | null;
    } | null;
    readonly identifier: string;
    /** App Store only: a free trial is an introductory price of 0. */
    readonly introPrice?: {
      readonly period: string;
      readonly price: number;
    } | null;
    readonly price: number;
    readonly priceString: string;
    /** ISO 8601 billing period ("P1M", "P1Y"); null where the store omits it. */
    readonly subscriptionPeriod?: string | null;
  };
};

export function mapNativeStorePlan(
  rcPackage: NativeOfferingPackage | null | undefined,
  period: GoGoPassBillingPeriod,
  options: {
    readonly allowedProductIds: readonly string[];
    /** From `checkTrialOrIntroductoryPriceEligibility`; ignored on Android. */
    readonly iosIntroEligible: boolean;
    readonly platform: "android" | "ios";
  },
): MembershipStorePlan | null {
  const product = rcPackage?.product;
  if (!product) return null;
  const base = basePlan(
    period,
    {
      currencyCode: product.currencyCode,
      identifier: product.identifier,
      priceMicros: toMembershipPriceMicros(product.price),
      priceString: product.priceString,
      storePeriod: product.subscriptionPeriod,
    },
    options.allowedProductIds,
  );
  if (!base) return null;

  // Android: Play Billing only returns the offers this account is eligible
  // for, and `purchasePackage` buys `defaultOption`, so its free phase is
  // exactly the trial the member will get. iOS: the introductory offer is
  // shown only when StoreKit eligibility says ELIGIBLE; unknown means no.
  const trialIso =
    options.platform === "android"
      ? product.defaultOption?.freePhase?.billingPeriod?.iso8601
      : options.iosIntroEligible &&
          product.introPrice &&
          toMembershipPriceMicros(product.introPrice.price) === 0
        ? product.introPrice.period
        : null;
  const trialPeriod = parseMembershipIsoPeriod(trialIso);
  return { ...base, trial: trialPeriod ? { period: trialPeriod } : null };
}

/** The slice of a @revenuecat/purchases-js package the paywall reads. */
export type WebOfferingPackage = {
  readonly webBillingProduct: {
    readonly currentPrice: {
      readonly amountMicros: number;
      readonly currency: string;
      readonly formattedPrice: string;
    };
    /**
     * Web Billing products are fetched per subscriber, and a trial phase is
     * only returned while this customer can still take it.
     */
    readonly freeTrialPhase?: { readonly periodDuration: string | null } | null;
    readonly identifier: string;
    /** ISO 8601 billing period ("P1M", "P1Y"); null for non-subscriptions. */
    readonly normalPeriodDuration?: string | null;
  };
};

export function mapWebStorePlan(
  rcPackage: WebOfferingPackage | null | undefined,
  period: GoGoPassBillingPeriod,
  allowedProductIds: readonly string[],
): MembershipStorePlan | null {
  const product = rcPackage?.webBillingProduct;
  if (!product) return null;
  const micros = product.currentPrice?.amountMicros;
  const base = basePlan(
    period,
    {
      currencyCode: product.currentPrice?.currency,
      identifier: product.identifier,
      priceMicros:
        typeof micros === "number" && Number.isSafeInteger(micros) && micros >= 0
          ? micros
          : null,
      priceString: product.currentPrice?.formattedPrice,
      storePeriod: product.normalPeriodDuration,
    },
    allowedProductIds,
  );
  if (!base) return null;
  const trialPeriod = parseMembershipIsoPeriod(
    product.freeTrialPhase?.periodDuration,
  );
  return { ...base, trial: trialPeriod ? { period: trialPeriod } : null };
}
