import {
  assertRevenueCatIdentityMatches,
  assertRevenueCatProductMatches,
  isRevenueCatCancellation,
  RevenueCatClientError,
  RevenueCatPurchaseCancelledError,
  type GoGoPassBillingPeriod,
  type RevenueCatPlatformClient,
} from "./revenuecatClient.types";

type NativePackage = {
  identifier: string;
  product: {
    currencyCode: string;
    identifier: string;
    price: number;
    priceString: string;
  };
};
type NativePurchasesSdk = {
  configure(configuration: { apiKey: string; appUserID: string }): void;
  getOfferings(): Promise<{
    current: {
      annual?: NativePackage | null;
      monthly?: NativePackage | null;
    } | null;
  }>;
  logIn(appUserId: string): Promise<unknown>;
  purchasePackage(rcPackage: NativePackage): Promise<unknown>;
  restorePurchases(): Promise<unknown>;
};

export type LoadNativeRevenueCatSdk = () => Promise<NativePurchasesSdk>;

async function loadNativeRevenueCatSdk(): Promise<NativePurchasesSdk> {
  const module = await import("react-native-purchases");
  return module.default;
}

export function createRevenueCatPlatformClient(
  loadSdk: LoadNativeRevenueCatSdk = loadNativeRevenueCatSdk,
): RevenueCatPlatformClient {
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
      loadedSdk.configure({
        apiKey: configuration.apiKey,
        appUserID: configuration.appUserId,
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

    purchase(period: GoGoPassBillingPeriod, guard, beginPurchase) {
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
        assertRevenueCatProductMatches(rcPackage.product, guard);
        await beginPurchase();
        try {
          await configuredSdk.purchasePackage(rcPackage);
        } catch (error) {
          if (isRevenueCatCancellation(error)) {
            throw new RevenueCatPurchaseCancelledError();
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

    supportsRestore: true,
  };
}

export const revenueCatPlatformClient = createRevenueCatPlatformClient();
