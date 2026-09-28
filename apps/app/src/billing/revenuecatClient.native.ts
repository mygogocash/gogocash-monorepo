import { Platform } from "react-native";

import { isSupportedLocale } from "@mobile/i18n/locales";
import { readStoredLocaleSync } from "@mobile/i18n/localeStorage";

import {
  assertRevenueCatIdentityMatches,
  assertRevenueCatPlanChangeMatches,
  assertRevenueCatProductMatches,
  isRevenueCatCancellation,
  isRevenueCatPaymentPending,
  RevenueCatClientError,
  RevenueCatPaymentPendingError,
  RevenueCatPurchaseCancelledError,
  type GoGoPassBillingPeriod,
  type RevenueCatPlatformClient,
  type RevenueCatReplacementMode,
} from "./revenuecatClient.types";

type NativePackage = {
  identifier: string;
  product: {
    currencyCode: string;
    identifier: string;
    price: number;
    priceString: string;
    /** ISO 8601 billing period ("P1M", "P1Y"); null where the store omits it. */
    subscriptionPeriod?: string | null;
  };
};
type NativePurchasesSdk = {
  configure(configuration: {
    apiKey: string;
    appUserID: string;
    /**
     * Documented SDK option; maps to the native `preferredLocale` argument.
     * Configure-time only — the SDK's runtime-configuration surface covers
     * login/logout, subscriber attributes and logging, with no locale setter.
     */
    preferredUILocaleOverride?: string;
  }): void;
  getOfferings(): Promise<{
    current: {
      annual?: NativePackage | null;
      monthly?: NativePackage | null;
    } | null;
  }>;
  logIn(appUserId: string): Promise<unknown>;
  /**
   * The third argument is the SDK's `StoreProductChangeInfo` (Android only);
   * the second is the deprecated `UpgradeInfo`, always null here.
   */
  purchasePackage(
    rcPackage: NativePackage,
    upgradeInfo?: null,
    productChangeInfo?: {
      oldProductIdentifier: string;
      replacementMode: RevenueCatReplacementMode;
    },
  ): Promise<unknown>;
  restorePurchases(): Promise<unknown>;
};

export type LoadNativeRevenueCatSdk = () => Promise<NativePurchasesSdk>;

async function loadNativeRevenueCatSdk(): Promise<NativePurchasesSdk> {
  const module = await import("react-native-purchases");
  return module.default;
}

/**
 * The in-app language choice, for RevenueCat-managed surfaces (#1867).
 *
 * Branded checkout is first-party, but the SDK still owns store sheets and
 * Customer Center. Those surfaces follow the DEVICE locale and ignore our
 * language picker unless we pass `preferredUILocaleOverride` at configure time.
 *
 * Read synchronously and React-free on purpose: this client is not a component
 * and cannot call `useLocale()`. Returning null means "no in-app preference",
 * in which case the override is omitted entirely and the device locale keeps
 * deciding — which is the correct default, not a failure.
 */
export type ResolvePreferredUILocale = () => string | null;

function readAppLocale(): string | null {
  const stored = readStoredLocaleSync();
  return stored && isSupportedLocale(stored) ? stored : null;
}

/**
 * Google Play keys a subscription purchase by its subscription id; RevenueCat
 * may report the product as `subscriptionId:basePlanId`. The product-change
 * info names the purchase being replaced, so it carries the subscription id.
 */
function playSubscriptionId(productId: string): string {
  return productId.trim().split(":")[0] ?? productId.trim();
}

export function createRevenueCatPlatformClient(
  loadSdk: LoadNativeRevenueCatSdk = loadNativeRevenueCatSdk,
  resolvePreferredUILocale: ResolvePreferredUILocale = readAppLocale,
  platformOS: string = Platform.OS,
): RevenueCatPlatformClient {
  const isAndroid = platformOS === "android";
  let sdk: NativePurchasesSdk | null = null;
  let apiKey: string | null = null;
  let appUserId: string | null = null;
  let configurationQueue = Promise.resolve();
  let pendingConfigurations = 0;
  let operation: Promise<void> | null = null;

  const requireConfiguredSdk = (): NativePurchasesSdk => {
    if (!sdk || !appUserId) {
      throw new RevenueCatClientError(
        "not_configured",
        "RevenueCat must be configured before starting a purchase.",
      );
    }
    return sdk;
  };

  const configureInternal: RevenueCatPlatformClient["configure"] = async (
    configuration,
  ) => {
    if (operation) {
      throw new RevenueCatClientError(
        "operation_in_progress",
        "RevenueCat cannot change configuration during a purchase operation.",
      );
    }
    if (!sdk) {
      const loadedSdk = await loadSdk();
      // Resolved here rather than at the four call sites in
      // revenuecatPurchase.ts: a fifth caller added later would otherwise
      // silently drop the paywall back to the device locale with no test
      // failing. `preferredUILocaleOverride` is configure-time only, so this is
      // the single moment it can be set at all.
      let preferredUILocale: string | null = null;
      try {
        preferredUILocale = resolvePreferredUILocale();
      } catch {
        // A locale lookup must never be able to block a purchase.
      }
      loadedSdk.configure({
        apiKey: configuration.apiKey,
        appUserID: configuration.appUserId,
        ...(preferredUILocale
          ? { preferredUILocaleOverride: preferredUILocale }
          : {}),
      });
      sdk = loadedSdk;
      apiKey = configuration.apiKey;
      appUserId = configuration.appUserId;
      return;
    }
    if (apiKey !== configuration.apiKey) {
      throw new RevenueCatClientError(
        "configuration_changed",
        "RevenueCat API key cannot change after SDK configuration.",
      );
    }
    if (appUserId !== configuration.appUserId) {
      await sdk.logIn(configuration.appUserId);
      appUserId = configuration.appUserId;
    }
  };

  const runOperation = (work: () => Promise<void>): Promise<void> => {
    if (operation || pendingConfigurations > 0) {
      return Promise.reject(
        new RevenueCatClientError(
          "operation_in_progress",
          "Another RevenueCat purchase operation is already in progress.",
        ),
      );
    }
    const pending = work().finally(() => {
      if (operation === pending) operation = null;
    });
    operation = pending;
    return pending;
  };

  return {
    configure(configuration) {
      if (operation) {
        return Promise.reject(
          new RevenueCatClientError(
            "operation_in_progress",
            "RevenueCat cannot change configuration during a purchase operation.",
          ),
        );
      }
      pendingConfigurations += 1;
      const configured = configurationQueue.then(() =>
        configureInternal(configuration),
      );
      const settled = configured.finally(() => {
        pendingConfigurations -= 1;
      });
      configurationQueue = settled.then(
        () => undefined,
        () => undefined,
      );
      return settled;
    },

    purchase(
      period: GoGoPassBillingPeriod,
      guard,
      beginPurchase,
      productChange,
    ) {
      return runOperation(async () => {
        const configuredSdk = requireConfiguredSdk();
        assertRevenueCatIdentityMatches(appUserId, guard.expectedAppUserId);
        const offerings = await configuredSdk.getOfferings();
        const rcPackage = offerings.current?.[period] ?? null;
        if (!rcPackage) {
          throw new RevenueCatClientError(
            "package_unavailable",
            `RevenueCat ${period} package is unavailable.`,
          );
        }
        assertRevenueCatProductMatches(rcPackage.product, guard, period);
        if (productChange) {
          const otherPeriod = period === "annual" ? "monthly" : "annual";
          assertRevenueCatPlanChangeMatches({
            change: productChange,
            currentPackageProductId:
              offerings.current?.[otherPeriod]?.product.identifier,
            targetProductId: rcPackage.product.identifier,
          });
        }
        await beginPurchase();
        try {
          if (productChange && isAndroid) {
            // Without this Play would sell a second, parallel subscription.
            await configuredSdk.purchasePackage(rcPackage, null, {
              oldProductIdentifier: playSubscriptionId(
                productChange.fromProductId,
              ),
              replacementMode: productChange.replacementMode,
            });
          } else {
            // A first purchase, or an App Store switch: StoreKit moves the
            // member within the subscription group by its ranking (annual
            // above monthly: upgrade now, downgrade at renewal).
            await configuredSdk.purchasePackage(rcPackage);
          }
        } catch (error) {
          if (isRevenueCatCancellation(error)) {
            throw new RevenueCatPurchaseCancelledError();
          }
          if (isRevenueCatPaymentPending(error)) {
            throw new RevenueCatPaymentPendingError();
          }
          throw error;
        }
      });
    },

    restore() {
      return runOperation(async () => {
        await requireConfiguredSdk().restorePurchases();
      });
    },

    supportsPlanChange: true,
    supportsRestore: true,
  };
}

export const revenueCatPlatformClient = createRevenueCatPlatformClient();
