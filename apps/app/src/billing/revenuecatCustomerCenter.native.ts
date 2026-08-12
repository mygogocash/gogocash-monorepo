import {
  RevenueCatCustomerCenterError,
  type RevenueCatCustomerCenterClient,
} from "./revenuecatCustomerCenter.types";

type NativeCustomerCenterUi = {
  presentCustomerCenter(): Promise<void>;
};

export type LoadNativeRevenueCatUi = () => Promise<NativeCustomerCenterUi>;

async function loadNativeRevenueCatUi(): Promise<NativeCustomerCenterUi> {
  const module = await import("react-native-purchases-ui");
  return module.default;
}

export function createRevenueCatCustomerCenterClient(
  loadUi: LoadNativeRevenueCatUi = loadNativeRevenueCatUi,
): RevenueCatCustomerCenterClient {
  return {
    supportsCustomerCenter: true,
    async presentCustomerCenter() {
      try {
        const ui = await loadUi();
        await ui.presentCustomerCenter();
      } catch (error) {
        throw new RevenueCatCustomerCenterError(
          "present_failed",
          "The RevenueCat Customer Center could not be presented.",
          { cause: error },
        );
      }
    },
  };
}

export const revenueCatCustomerCenterClient =
  createRevenueCatCustomerCenterClient();
