import {
  assertRevenueCatIdentityMatches,
  assertRevenueCatProductMatches,
  isRevenueCatCancellation,
  RevenueCatClientError,
  RevenueCatPurchaseCancelledError,
  type GoGoPassBillingPeriod,
  type RevenueCatPlatformClient,
} from "./revenuecatClient.types";

type WebPackage = {
  identifier: string;
  webBillingProduct: {
    currentPrice: {
      amountMicros: number;
      currency: string;
      formattedPrice: string;
    };
    identifier: string;
    /** ISO 8601 billing period ("P1M", "P1Y"); null for non-subscriptions. */
    normalPeriodDuration?: string | null;
  };
};
type WebPurchasesInstance = {
  changeUser(appUserId: string): Promise<unknown>;
  getOfferings(): Promise<{
    current: { annual?: WebPackage | null; monthly?: WebPackage | null } | null;
  }>;
  purchase(parameters: { rcPackage: WebPackage }): Promise<unknown>;
};
type WebPurchasesSdk = {
  configure(configuration: {
    apiKey: string;
    appUserId: string;
  }): WebPurchasesInstance;
};

export type LoadWebRevenueCatSdk = () => Promise<WebPurchasesSdk>;

async function loadWebRevenueCatSdk(): Promise<WebPurchasesSdk> {
  const module = await import("@revenuecat/purchases-js");
  return module.Purchases;
}

export function createRevenueCatPlatformClient(
  loadSdk: LoadWebRevenueCatSdk = loadWebRevenueCatSdk,
): RevenueCatPlatformClient {
  let purchases: WebPurchasesInstance | null = null;
  let apiKey: string | null = null;
  let appUserId: string | null = null;
  let configurationQueue = Promise.resolve();
  let pendingConfigurations = 0;
  let operation: Promise<void> | null = null;

  const requireConfiguredPurchases = (): WebPurchasesInstance => {
    if (!purchases || !appUserId) {
      throw new RevenueCatClientError(
        "not_configured",
        "RevenueCat must be configured before starting a purchase.",
      );
    }
    return purchases;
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
    if (!purchases) {
      const sdk = await loadSdk();
      const configuredPurchases = sdk.configure(configuration);
      purchases = configuredPurchases;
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
      await purchases.changeUser(configuration.appUserId);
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
        if (productChange) {
          // Web Billing changes periods on its own manage page.
          throw new RevenueCatClientError(
            "plan_change_unsupported",
            "GoGoPass plan changes on the web happen in Manage subscription.",
          );
        }
        const configuredPurchases = requireConfiguredPurchases();
        assertRevenueCatIdentityMatches(appUserId, guard.expectedAppUserId);
        const offerings = await configuredPurchases.getOfferings();
        const rcPackage = offerings.current?.[period] ?? null;
        if (!rcPackage) {
          throw new RevenueCatClientError(
            "package_unavailable",
            `RevenueCat ${period} package is unavailable.`,
          );
        }
        assertRevenueCatProductMatches(
          {
            currencyCode: rcPackage.webBillingProduct.currentPrice.currency,
            identifier: rcPackage.webBillingProduct.identifier,
            price:
              rcPackage.webBillingProduct.currentPrice.amountMicros / 1_000_000,
            subscriptionPeriod: rcPackage.webBillingProduct.normalPeriodDuration,
          },
          guard,
          period,
        );
        await beginPurchase();
        try {
          await configuredPurchases.purchase({ rcPackage });
        } catch (error) {
          if (isRevenueCatCancellation(error)) {
            throw new RevenueCatPurchaseCancelledError();
          }
          throw error;
        }
      });
    },

    supportsPlanChange: false,
    supportsRestore: false,
  };
}

export const revenueCatPlatformClient = createRevenueCatPlatformClient();
