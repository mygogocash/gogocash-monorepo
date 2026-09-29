import { readScreenWithModules } from "./splitScreenSources";

/**
 * The shop detail screen plus every module split out of it (sections, styles,
 * view-model), joined so source-scanning tests keep reading one surface.
 */
export const readCustomerShopDetailSources = (mobileRoot: string) =>
  readScreenWithModules(
    mobileRoot,
    "src/screens/CustomerShopDetailScreen.tsx",
    "src/screens/customerShopDetail",
  );
