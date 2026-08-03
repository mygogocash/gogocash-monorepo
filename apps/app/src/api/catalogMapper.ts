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

/**
 * `GET /offer/favorite/{page}/{limit}` returns favorite *rows*, each wrapping the
 * populated offer under `offer_id`, rather than the flat envelope `/offer`
 * returns. Unwrap to that envelope so favorites render through exactly the same
 * mapper as every other brand card.
 *
 * GH #1414 — the Favorite Brands screen used to derive its saved list by
 * intersecting the member's favorite ids with `/offer?limit=4&page=1`, so a
 * favorite outside the first four catalog rows rendered the empty state while the
 * heart stayed correctly filled everywhere else. The favorites payload already
 * carries everything the card needs; nothing has to be looked up against a page
 * of the catalog.
 */
export function mapFavoriteOffersToCatalogBrands(payload: unknown): CatalogBrand[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const rows = (payload as { data?: unknown }).data;
  if (!Array.isArray(rows)) {
    return [];
  }

  const offers = rows.flatMap((row) => {
    const offer = (row as { offer_id?: unknown } | null)?.offer_id;
    // A string id means the row was never populated — there is nothing to render
    // and inventing a placeholder card would be worse than omitting it.
    if (typeof offer !== "object" || offer === null) {
      return [];
    }
    return [offer as OfferListResponse["data"][number]];
  });

  return mapOffersToCatalogBrands({
    data: offers,
    limit: offers.length,
    page: 1,
    total: offers.length,
    totalPages: 1,
  });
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
        logo: resolveLogo(offer),
        tint: deriveCatalogTint(name),
        countries: offer.countries?.trim() || undefined,
        isGlobal: offer.is_global === true,
      },
    ];
  });
}
