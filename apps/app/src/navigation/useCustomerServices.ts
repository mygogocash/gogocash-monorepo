import { detectLineMiniAppRuntime } from "@mobile/account/lineAppSignInCompleteness";
import { filterHiddenProfileMenuItems } from "@mobile/config/featureFlags";
import { useProductAccessMe } from "@mobile/productAccess";
import { resolveMarketGoLinkMode, useSessionAppChrome } from "./appChrome";
import {
  gatedCustomerServices,
  resolveCustomerServices,
} from "./customerServiceRegistry";

export function useCustomerServices() {
  const chrome = useSessionAppChrome();
  const access = useProductAccessMe();
  return resolveCustomerServices({
    chrome,
    goLinkMode: resolveMarketGoLinkMode(
      chrome,
      process.env.EXPO_PUBLIC_ENABLE_GOLINK === "0",
    ),
    allowedProfileHrefs: filterHiddenProfileMenuItems(
      gatedCustomerServices,
      chrome.features,
      access,
    ).map((service) => service.href),
    inLineMiniApp: detectLineMiniAppRuntime(),
  });
}
