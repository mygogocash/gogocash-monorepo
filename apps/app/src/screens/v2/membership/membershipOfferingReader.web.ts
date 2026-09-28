import {
  mapWebStorePlan,
  MembershipOfferingError,
  type MembershipStoreOffering,
  type WebOfferingPackage,
} from "./membershipOffering";

/*
 * Display-only read of the current GoGoPass offering from RevenueCat Web
 * Billing. The purchase client configured the shared instance for this
 * member (`preparePaywall`); this reader only reads it.
 */

type WebOfferingSdk = {
  getSharedInstance(): {
    getOfferings(): Promise<{
      current: {
        annual?: WebOfferingPackage | null;
        monthly?: WebOfferingPackage | null;
      } | null;
    }>;
  };
  isConfigured(): boolean;
};

export type LoadWebOfferingSdk = () => Promise<WebOfferingSdk>;

async function loadWebOfferingSdk(): Promise<WebOfferingSdk> {
  const module = await import("@revenuecat/purchases-js");
  return module.Purchases;
}

export function createMembershipOfferingReader(
  loadSdk: LoadWebOfferingSdk = loadWebOfferingSdk,
) {
  return async function readMembershipStoreOffering({
    allowedProductIds,
  }: {
    allowedProductIds: readonly string[];
  }): Promise<MembershipStoreOffering> {
    const sdk = await loadSdk();
    if (!sdk.isConfigured()) {
      throw new MembershipOfferingError(
        "not_configured",
        "Web Billing must be configured before the GoGoPass offering is read.",
      );
    }
    const offerings = await sdk.getSharedInstance().getOfferings();
    return {
      annual: mapWebStorePlan(
        offerings.current?.annual,
        "annual",
        allowedProductIds,
      ),
      monthly: mapWebStorePlan(
        offerings.current?.monthly,
        "monthly",
        allowedProductIds,
      ),
    };
  };
}

export const readMembershipStoreOffering = createMembershipOfferingReader();
