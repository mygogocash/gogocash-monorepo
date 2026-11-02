import type { OfferListResponse, OfferRecord } from "@mobile/api/catalogTypes";
import { getMobileEnv } from "@mobile/config/env";
import { formatCatalogCashback } from "@mobile/api/offerCashbackFormat";
import { resolvePublicOfferLogo } from "@mobile/api/offerLogo";
import { resolveOfferMediaUrl } from "@mobile/api/mediaUrl";
import { BRAND_LOGO_IMAGE_WIDTH } from "@mobile/api/optimizedImageUrl";
import {
  resolveExpireInDays,
  resolveOfferDisplayCategory,
} from "@mobile/api/offerDisplayCategory";

// View-model the brand cards consume — the same field shape as the
// webFavoriteBrandsPage.recentBrands fixture rows, plus the live-only extras
// (logo URL + derived tint) the upgraded card art can use.
export type CatalogBrand = {
  id: string;
  name: string;
  category: string;
  cashback: string;
  href: string;
  showGrabCoupon: boolean;
  /** #724-adjacent — "Expire in {n} days" tag; null when the admin toggle is off. */
  expireInDays: number | null;
  /** #3885 — Brand info "Platform brand"; false when the list payload omits it. */
  isPlatform: boolean;
  /** #3885 — Brand info "Top brand" (`extra_store`). */
  isTopBrand: boolean;
  logo?: string;
  tint: string;
  countries?: string;
  isGlobal?: boolean;
};

// The fixture cards' brand-tint language, reused so live brands get the same
// palette; the name hash keeps each brand's color stable across renders.
const CATALOG_TINT_PALETTE = [
  "#1D4ED8",
  "#0F766E",
  "#7C3AED",
  "#C2410C",
  "#2E7D5B",
  "#BE185D",
] as const;

export function deriveCatalogTint(name: string): string {
  let hash = 0;
  for (let index = 0; index < name.length; index += 1) {
    hash = (hash * 31 + name.charCodeAt(index)) >>> 0;
  }
  return CATALOG_TINT_PALETTE[hash % CATALOG_TINT_PALETTE.length];
}

function resolveLogo(offer: OfferRecord, apiBaseUrl?: string): string | undefined {
  const baseUrl = apiBaseUrl ?? getMobileEnv().apiUrl;
  return resolveOfferMediaUrl(resolvePublicOfferLogo(offer), baseUrl, {
    width: BRAND_LOGO_IMAGE_WIDTH,
  });
}

export function isCustomerVisibleOffer({
  disabled,
  status,
}: {
  disabled?: boolean;
  status?: string;
}): boolean {
  const normalizedStatus = status?.trim().toLowerCase();
  return (
    disabled !== true &&
    normalizedStatus !== "pending" &&
    normalizedStatus !== "pending_review" &&
    normalizedStatus !== "rejected"
  );
}

export function mapOffersToCatalogBrands(response: OfferListResponse): CatalogBrand[] {
  return response.data.flatMap((offer) => {
    if (!isCustomerVisibleOffer(offer)) {
      return [];
    }

    const name = offer.offer_name_display?.trim() || offer.offer_name?.trim() || "";
    if (!offer._id || !name) {
      return [];
    }
    return [
      {
        id: offer._id,
        name,
        category: resolveOfferDisplayCategory(offer, "Others"),
        cashback: formatCatalogCashback(offer),
        href: `/shop/${offer._id}`,
        // #724-adjacent bug: the Grab Coupon pill must come from the admin
        // "Grab Coupon" toggle (offer_display_tags.grab_coupon_tag), NOT from
        // extra_store — extra_store is the Top Brands flag, so a Top Brand with
        // the coupon toggle OFF was falsely showing "Grab Coupon".
        showGrabCoupon: offer.offer_display_tags?.grab_coupon_tag === true,
        expireInDays: resolveExpireInDays(offer),
        // #3885 — Brand info tags. List may omit is_platform until the public
        // allowlist includes it; treat missing as off.
        isPlatform: offer.is_platform === true,
        isTopBrand: offer.extra_store === true,
        logo: resolveLogo(offer),
        tint: deriveCatalogTint(name),
        countries: offer.countries?.trim() || undefined,
        isGlobal: offer.is_global === true,
      },
    ];
  });
}
