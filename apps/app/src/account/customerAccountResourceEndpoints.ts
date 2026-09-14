import { shouldAppendPublicCmsCountryQuery } from "@gogocash/contracts";
import type { CustomerAccountResourceId } from "@mobile/account/customerAccountResourceIds";
import { isPublicAdminConfiguredResource } from "@mobile/account/customerAccountResourceIds";
import { resolveApiCountryParam } from "@mobile/i18n/regionCatalogFilter";
import type { AccountDataSource } from "@mobile/auth/routeGuard";
import { resolveSpecificPageBannerTargetForResource } from "@mobile/account/specificPageBannerTargets";

const merchantEndpointTemplate = "/offer/${merchantId}";

/** Initial home brand-catalog page size — keep modest to shorten first paint payload. */
export const BRAND_CATALOG_PAGE_LIMIT = 20;

export function shouldFetchCustomerAccountResourceFromBackend({
  accountDataSource,
  apiUrl,
  enabled = true,
  resourceId,
}: {
  accountDataSource: AccountDataSource;
  apiUrl: string;
  enabled?: boolean;
  resourceId: CustomerAccountResourceId;
}): boolean {
  if (!enabled || !apiUrl) {
    return false;
  }

  if (accountDataSource === "backend") {
    return true;
  }

  if (accountDataSource === "fixtures") {
    return isPublicAdminConfiguredResource(resourceId);
  }

  return false;
}

function appendCountryQueryParam(path: string, regionCode: string): string {
  const country = resolveApiCountryParam(regionCode);
  if (!country) {
    return path;
  }

  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}country=${encodeURIComponent(country)}`;
}

/**
 * Home banners / app-open popups only. VN/PH/LA/ID/MY/MM send `?country=` so
 * empty is empty. SG/TW/SEA and ISO-seed picker chrome (US/FR/…) omit and
 * keep today's Thai public read.
 */
export function appendWithdrawMarketCountryQueryParam(
  path: string,
  regionCode: string | null | undefined,
): string {
  if (!regionCode) {
    return path;
  }
  const country = resolveApiCountryParam(regionCode);
  if (!country || !shouldAppendPublicCmsCountryQuery(country)) {
    return path;
  }
  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}country=${encodeURIComponent(country)}`;
}

export function resolveCustomerAccountResourceEndpoint({
  merchantId = "brand-grocery-galaxy-1001",
  regionCode = "TH",
  resourceId,
}: {
  merchantId?: string;
  regionCode?: string;
  resourceId: CustomerAccountResourceId;
}): string {
  if (resourceId === "profile") {
    return "/user/profile";
  }

  if (resourceId === "wallet") {
    return "/withdraw/check";
  }

  if (resourceId === "walletMyCashback") {
    return "/withdraw/check-my-cashback";
  }

  if (resourceId === "walletTransactions") {
    return "/withdraw/list-check";
  }

  if (resourceId === "referral") {
    return "/point/referral-list";
  }

  if (resourceId === "offers") {
    return "/offer/my-offers?limit=10&page=1";
  }

  if (resourceId === "catalog") {
    return appendCountryQueryParam("/offer?limit=4&page=1", regionCode);
  }

  if (resourceId === "brandCatalog") {
    return appendCountryQueryParam(
      `/offer?limit=${BRAND_CATALOG_PAGE_LIMIT}&page=1`,
      regionCode,
    );
  }

  if (resourceId === "categoryList") {
    return "/offer/get-category/list";
  }

  if (resourceId === "homeBanner") {
    return appendWithdrawMarketCountryQueryParam(
      "/offer/banner-home",
      regionCode,
    );
  }

  const specificPageBannerTarget =
    resolveSpecificPageBannerTargetForResource(resourceId);
  if (specificPageBannerTarget) {
    return appendWithdrawMarketCountryQueryParam(
      `/offer/banner-specific-page/${specificPageBannerTarget}`,
      regionCode,
    );
  }

  if (resourceId === "topBrand") {
    // M0.5 — the market curation is server-selected by ?country.
    return appendCountryQueryParam("/offer/top-brands", regionCode);
  }

  if (resourceId === "exploreXtraShops") {
    // #586 — Involve Commission Xtra shops (TH v1). Region → ?country=.
    return appendCountryQueryParam(
      "/explore/shops?limit=40&page=1",
      regionCode,
    );
  }

  if (resourceId === "brandPlatformShops") {
    // #503 — a platform brand's own shops for the brand-detail "Explore more
    // Shops" rail. merchantId carries the parent platform offer id.
    return appendCountryQueryParam(
      `/explore/shops?platformOfferId=${encodeURIComponent(merchantId)}&limit=40&page=1`,
      regionCode,
    );
  }

  if (resourceId === "brandPlatformDeals") {
    // #503 — a platform brand's own voucher deals for the "Explore more Deals"
    // rail; merchantId carries the parent platform offer id.
    //
    // #1912 item 2: campaigns ARE region-scoped now. They previously carried no
    // market dimension at all, so VN/PH vouchers mixed into the Thai deal
    // surface. The server gained a `country` filter — sending it is what makes
    // a non-TH session see its own market's deals rather than Thailand's. A TH
    // or region-less session produces the identical URL it always did.
    return appendCountryQueryParam(
      `/explore/deals?platformOfferId=${encodeURIComponent(merchantId)}&limit=40&page=1`,
      regionCode,
    );
  }

  if (resourceId === "landingRails") {
    // M0.5 — the market rail set is server-selected by ?country.
    return appendCountryQueryParam("/offer/landing-rails", regionCode);
  }

  if (resourceId === "merchant") {
    return merchantEndpointTemplate.replace(
      "${merchantId}",
      encodeURIComponent(merchantId),
    );
  }

  if (resourceId === "merchantCoupons") {
    return `/offer/get-coupon-id/${encodeURIComponent(merchantId)}`;
  }

  // #2611 — every live coupon across brands. Takes no merchant id on purpose:
  // the browse exists precisely for members who have no brand in mind yet.
  if (resourceId === "publicCoupons") {
    return "/offer/public-coupons";
  }

  if (resourceId === "policyCategory") {
    return `/policy/category/${encodeURIComponent(merchantId)}`;
  }

  return "/customer-billing/subscription";
}

export type CustomerAccountResourceRequest = {
  body?: Record<string, unknown>;
  method: "GET" | "POST";
  path: string;
};

export function resolveCustomerAccountResourceRequest({
  merchantId,
  regionCode = "TH",
  resourceId,
}: {
  merchantId?: string;
  regionCode?: string;
  resourceId: CustomerAccountResourceId;
}): CustomerAccountResourceRequest {
  if (resourceId === "offers") {
    return {
      body: { limit: 10, page: 1 },
      method: "POST",
      path: "/offer/my-offers",
    };
  }

  if (resourceId === "wallet") {
    return { method: "POST", path: "/withdraw/check" };
  }

  if (resourceId === "walletMyCashback") {
    return { method: "POST", path: "/withdraw/check-my-cashback" };
  }

  if (resourceId === "walletTransactions") {
    return { method: "POST", path: "/withdraw/list-check" };
  }

  return {
    method: "GET",
    path: resolveCustomerAccountResourceEndpoint({
      merchantId,
      regionCode,
      resourceId,
    }),
  };
}
