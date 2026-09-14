export type CustomerAccountResourceId =
  | "allBrandBanner"
  | "allShopBanner"
  | "billing"
  | "brandCatalog"
  | "brandPlatformDeals"
  | "brandPlatformShops"
  | "catalog"
  | "categoryList"
  | "exploreXtraShops"
  | "homeBanner"
  | "landingRails"
  | "merchant"
  | "merchantCoupons"
  | "offers"
  | "policyCategory"
  | "profile"
  | "productDiscoveryBanner"
  | "publicCoupons"
  | "referral"
  | "topBrand"
  | "wallet"
  | "walletMyCashback"
  | "walletTransactions";

/** Public, no-auth resources whose live admin config should load even in fixtures mode. */
export const PUBLIC_ADMIN_CONFIGURED_RESOURCE_IDS = [
  "allBrandBanner",
  "allShopBanner",
  "brandPlatformDeals",
  "brandPlatformShops",
  "exploreXtraShops",
  "homeBanner",
  "landingRails",
  "merchant",
  "merchantCoupons",
  "productDiscoveryBanner",
  "publicCoupons",
  "topBrand",
] as const satisfies readonly CustomerAccountResourceId[];

export type PublicAdminConfiguredResourceId =
  (typeof PUBLIC_ADMIN_CONFIGURED_RESOURCE_IDS)[number];

export function isPublicAdminConfiguredResource(
  resourceId: CustomerAccountResourceId,
): resourceId is PublicAdminConfiguredResourceId {
  return (PUBLIC_ADMIN_CONFIGURED_RESOURCE_IDS as readonly string[]).includes(
    resourceId,
  );
}
