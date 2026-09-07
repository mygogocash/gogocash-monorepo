/**
 * Markets cockpit helpers (Country OS Phase 0).
 *
 * Parse ISO2 the same way as list filters: unknown values are dropped, never
 * folded to TH. Occupancy and CMS deep links stay on existing GET surfaces.
 */
import { BANNER_SLOT_IDS, type BannerData } from "@/types/banner";
import { getBannerSlotRowFields } from "@/lib/bannerSlotStatus";
import { parseIso2 } from "@gogocash/contracts";

import { type MarketFilter } from "@/lib/marketFilter";

/**
 * Unknown ISO-2 is kept, never folded to TH. A two-letter code that is
 * not yet in the registry still reaches the country page. Writes fail
 * closed until Create country registers it.
 */
export function parseMarketCockpitIso2(
  iso2: string | string[] | undefined,
): string | undefined {
  const raw = Array.isArray(iso2) ? iso2[0] : iso2;
  return parseIso2(raw);
}

export function marketCockpitHref(iso2: string): string {
  return `/markets/${iso2}`;
}

export function marketCmsHrefs(market: MarketFilter): {
  banners: string;
  popups: string;
  topBrands: string;
  landingRails: string;
  allBrands: string;
  allShops: string;
  productDiscovery: string;
  brands: string;
  shops: string;
  products: string;
  fee: string;
  legal: string;
} {
  const q = encodeURIComponent(market);
  return {
    banners: `/banner?market=${q}`,
    popups: `/banner/modal-popups?market=${q}`,
    topBrands: `/brands?tab=top-brands&market=${q}`,
    landingRails: `/brands?tab=landing-rails&market=${q}`,
    allBrands: `/banner/all-brand-page?target=all-brands&market=${q}`,
    allShops: `/banner/all-brand-page?target=all-shops&market=${q}`,
    productDiscovery: `/banner/all-brand-page?target=product-discovery&market=${q}`,
    brands: `/brands?market=${q}`,
    shops: `/catalog/shops?market=${q}`,
    products: `/catalog/products?market=${q}`,
    fee: "/fee",
    legal: "/legal",
  };
}

/** Artwork-bearing home-hero slots (1–5). Empty / missing doc → 0, not TH. */
export function occupiedHomeBannerSlotCount(
  data: BannerData | null | undefined,
): number {
  if (!data) return 0;
  return BANNER_SLOT_IDS.filter(
    (slot) => getBannerSlotRowFields(data, slot).hasImage,
  ).length;
}

export const HOME_BANNER_SLOT_TOTAL = BANNER_SLOT_IDS.length;

export type MarketLaunchGateStatus = "ready" | "attention" | "blocked";

export type MarketLaunchGate = {
  id: "fee" | "legal" | "home-cms" | "top-brands" | "landing-rails";
  label: string;
  status: MarketLaunchGateStatus;
  detail: string;
};

/**
 * Compact 5-gate launch checklist for the market cockpit (PostHog Wave B3).
 * Advisory only — unpause still enforces feeRule on the API.
 */
export function marketLaunchReadinessGates(input: {
  feeRule: "ready" | "lane-default" | "missing" | "not-required" | undefined;
  legalVariants: number | undefined;
  homeBannerSlots: number;
  topBrandsDesktop: number;
  topBrandsMobile: number;
  landingRails: number;
}): MarketLaunchGate[] {
  const feeStatus: MarketLaunchGateStatus =
    input.feeRule === "missing"
      ? "blocked"
      : input.feeRule === undefined
        ? "attention"
        : "ready";
  const feeDetail =
    input.feeRule === "missing"
      ? "Missing USD withdraw-regions fee row"
      : input.feeRule === "lane-default"
        ? "Using lane default fee"
        : input.feeRule === "not-required"
          ? "Home market uses global fee lane"
          : input.feeRule === "ready"
            ? "Fee rule ready"
            : "Fee readiness unread";

  const legalStatus: MarketLaunchGateStatus =
    input.legalVariants === undefined ? "attention" : "ready";
  const legalDetail =
    input.legalVariants === undefined
      ? "Legal readiness unread"
      : input.legalVariants > 0
        ? `${input.legalVariants} market legal variant${input.legalVariants === 1 ? "" : "s"}`
        : "Using shared base legal documents";

  const cmsStatus: MarketLaunchGateStatus =
    input.homeBannerSlots > 0 ? "ready" : "attention";
  const brandsTotal = input.topBrandsDesktop + input.topBrandsMobile;
  const brandsStatus: MarketLaunchGateStatus =
    brandsTotal > 0 ? "ready" : "attention";
  const railsStatus: MarketLaunchGateStatus =
    input.landingRails > 0 ? "ready" : "attention";

  return [
    {
      id: "fee",
      label: "Fee structure",
      status: feeStatus,
      detail: feeDetail,
    },
    {
      id: "legal",
      label: "Legal documents",
      status: legalStatus,
      detail: legalDetail,
    },
    {
      id: "home-cms",
      label: "Home banners",
      status: cmsStatus,
      detail: `${input.homeBannerSlots} of ${HOME_BANNER_SLOT_TOTAL} slots with artwork`,
    },
    {
      id: "top-brands",
      label: "Top brands",
      status: brandsStatus,
      detail: `${input.topBrandsDesktop} desktop · ${input.topBrandsMobile} mobile`,
    },
    {
      id: "landing-rails",
      label: "Landing rails",
      status: railsStatus,
      detail: `${input.landingRails} rail${input.landingRails === 1 ? "" : "s"}`,
    },
  ];
}
