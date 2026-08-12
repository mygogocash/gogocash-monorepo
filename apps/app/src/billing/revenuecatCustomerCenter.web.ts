import {
  RevenueCatCustomerCenterError,
  type RevenueCatCustomerCenterClient,
} from "./revenuecatCustomerCenter.types";

// The RevenueCat UI package has no web implementation, so the web experience
// degrades explicitly: callers keep the existing managementUrl link flow.
export function createRevenueCatCustomerCenterClient(): RevenueCatCustomerCenterClient {
  return {
    supportsCustomerCenter: false,
    async presentCustomerCenter() {
      throw new RevenueCatCustomerCenterError(
        "unsupported_platform",
        "The RevenueCat Customer Center is unavailable on web.",
      );
    },
  };
}

export const revenueCatCustomerCenterClient =
  createRevenueCatCustomerCenterClient();
