import { Platform } from "react-native";

import {
  mapNativeStorePlan,
  MembershipOfferingError,
  type MembershipStoreOffering,
  type NativeOfferingPackage,
} from "./membershipOffering";

/*
 * Display-only read of the current GoGoPass offering on iOS and Android.
 *
 * The purchase controller owns configuration (`preparePaywall` ->
 * `configureForDisplay` -> `client.configure`), so the SDK singleton is
 * already bound to this member's server-issued RevenueCat id when this runs.
 * This reader never configures, logs in or purchases; it refuses to read an
 * unconfigured SDK instead of racing the controller.
 */

type NativeOfferingSdk = {
  checkTrialOrIntroductoryPriceEligibility(
    productIdentifiers: string[],
  ): Promise<Record<string, { readonly status: number }>>;
  getOfferings(): Promise<{
    current: {
      annual?: NativeOfferingPackage | null;
      monthly?: NativeOfferingPackage | null;
    } | null;
  }>;
  isConfigured(): Promise<boolean>;
};

export type LoadNativeOfferingSdk = () => Promise<NativeOfferingSdk>;

/** `INTRO_ELIGIBILITY_STATUS_ELIGIBLE`. UNKNOWN (0) is treated as not eligible. */
const INTRO_ELIGIBLE = 2;

async function loadNativeOfferingSdk(): Promise<NativeOfferingSdk> {
  const module = await import("react-native-purchases");
  return module.default;
}

export function createMembershipOfferingReader(
  loadSdk: LoadNativeOfferingSdk = loadNativeOfferingSdk,
  platformOS: string = Platform.OS,
) {
  const platform = platformOS === "ios" ? "ios" : "android";
  return async function readMembershipStoreOffering({
    allowedProductIds,
  }: {
    allowedProductIds: readonly string[];
  }): Promise<MembershipStoreOffering> {
    const sdk = await loadSdk();
    if (!(await sdk.isConfigured())) {
      throw new MembershipOfferingError(
        "not_configured",
        "The store SDK must be configured before the GoGoPass offering is read.",
      );
    }
    const offerings = await sdk.getOfferings();
    const monthly = offerings.current?.monthly ?? null;
    const annual = offerings.current?.annual ?? null;

    let eligibility: Record<string, { readonly status: number }> = {};
    if (platform === "ios") {
      const productIds = [monthly, annual]
        .map((rcPackage) => rcPackage?.product.identifier)
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      if (productIds.length > 0) {
        try {
          eligibility =
            await sdk.checkTrialOrIntroductoryPriceEligibility(productIds);
        } catch {
          // RevenueCat's guidance for an undetermined answer: show the regular
          // price. The store sheet still applies any trial the member has.
          eligibility = {};
        }
      }
    }

    const plan = (
      rcPackage: NativeOfferingPackage | null,
      period: "annual" | "monthly",
    ) =>
      mapNativeStorePlan(rcPackage, period, {
        allowedProductIds,
        iosIntroEligible:
          rcPackage !== null &&
          eligibility[rcPackage.product.identifier]?.status === INTRO_ELIGIBLE,
        platform,
      });

    return { annual: plan(annual, "annual"), monthly: plan(monthly, "monthly") };
  };
}

export const readMembershipStoreOffering = createMembershipOfferingReader();
