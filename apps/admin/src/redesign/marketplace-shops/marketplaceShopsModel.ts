/**
 * Marketplace shops redesign (#4227 / tab 39) — pure helpers for frames,
 * filters, drafts and Xtra import labels.
 */

import {
  countryName,
  draftFrom,
  draftProblem,
  emptyDraft,
  formatShopRate,
  inputFromDraft,
  changedFields,
  marketplaceLabel,
  MARKETPLACES,
  shopCountries,
  type ShopLinkDraft,
} from "@/components/shop-links/shopLinkDisplay";
import type {
  ShopLink,
  ShopMarketplace,
  XtraImportSkipReason,
} from "@/types/shopLinks";

export {
  countryName,
  draftFrom,
  draftProblem,
  emptyDraft,
  formatShopRate,
  inputFromDraft,
  changedFields,
  marketplaceLabel,
  MARKETPLACES,
  shopCountries,
  type ShopLinkDraft,
};

export const MARKETPLACE_SHOPS_QUERY_KEY = ["shop-links", "list"] as const;
export const MARKETPLACE_PROGRAMMES_QUERY_KEY = [
  "shop-links",
  "programmes",
] as const;

export const PAGE_SIZE = 20;

export type MarketplaceFrameKey = "on" | "off" | "extra";

export const MARKETPLACE_FRAME_META: readonly {
  key: MarketplaceFrameKey;
  label: string;
  color: "green" | "grey" | "gold";
  unitOne: string;
  unitMany: string;
}[] = [
  {
    key: "on",
    label: "On",
    color: "green",
    unitOne: "shop",
    unitMany: "shops",
  },
  {
    key: "off",
    label: "Off",
    color: "grey",
    unitOne: "shop",
    unitMany: "shops",
  },
  {
    key: "extra",
    label: "Extra rate running",
    color: "gold",
    unitOne: "shop",
    unitMany: "shops",
  },
] as const;

/** Skip reasons as the admin reads them on the Import preview (1B). */
export const SKIP_REASON_LABELS: Record<XtraImportSkipReason, string> = {
  unchanged: "Already up to date",
  admin_added: "Added by an admin by hand",
  admin_edited: "Edited by an admin after import",
  duplicate_shop: "Same shop link as another shop",
  invalid_link: "Link is not a shop page",
  no_programme: "No programme found",
  programme_not_live: "Programme is not live",
  programme_does_not_cover: "Programme does not cover the shop",
  invalid_rate: "Rate out of range",
  invalid_xtra_dates: "Xtra dates are invalid",
  xtra_expired: "Xtra rate has ended",
};

const FIELD_LABELS: Record<string, string> = {
  shop_name: "name",
  shop_url: "link",
  shop_key: "link",
  offer_id: "programme",
  cashback_rate: "cashback",
  logo_url: "logo",
  xtra_valid_from: "Xtra start",
  xtra_valid_until: "Xtra end",
};

export function updateFieldList(fields: string[]): string {
  return [...new Set(fields.map((f) => FIELD_LABELS[f] ?? f))].join(", ");
}

export function asMarketplace(value: string | null): ShopMarketplace | "" {
  return value === "shopee" || value === "lazada" ? value : "";
}

/**
 * Extra rate is running when now sits inside the Xtra window. A missing from
 * means already open; a missing until means no end yet.
 */
export function isExtraRateRunning(
  shop: ShopLink,
  nowMs: number = Date.now(),
): boolean {
  if (!shop.xtra_valid_from && !shop.xtra_valid_until) return false;
  const from = shop.xtra_valid_from
    ? Date.parse(shop.xtra_valid_from)
    : Number.NEGATIVE_INFINITY;
  const until = shop.xtra_valid_until
    ? Date.parse(shop.xtra_valid_until)
    : Number.POSITIVE_INFINITY;
  if (!Number.isFinite(from) || !Number.isFinite(until)) return false;
  return nowMs >= from && nowMs <= until;
}

export function marketplaceFrameCounts(
  shops: readonly ShopLink[],
  nowMs: number = Date.now(),
): Record<MarketplaceFrameKey, number> {
  let on = 0;
  let off = 0;
  let extra = 0;
  for (const shop of shops) {
    if (shop.enabled) on += 1;
    else off += 1;
    if (isExtraRateRunning(shop, nowMs)) extra += 1;
  }
  return { on, off, extra };
}

export function filterShopsByFrame(
  shops: readonly ShopLink[],
  frame: MarketplaceFrameKey | null,
  nowMs: number = Date.now(),
): ShopLink[] {
  if (!frame) return [...shops];
  switch (frame) {
    case "on":
      return shops.filter((shop) => shop.enabled);
    case "off":
      return shops.filter((shop) => !shop.enabled);
    case "extra":
      return shops.filter((shop) => isExtraRateRunning(shop, nowMs));
    default: {
      const _exhaustive: never = frame;
      return _exhaustive;
    }
  }
}

/** `2026-10-01T00:00:00.000Z` → `01/10/2026` for the list column. */
export function formatXtraDate(value: string | null): string {
  if (!value) return "";
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value.slice(0, 10);
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = d.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function xtraDatesLabel(shop: ShopLink): string {
  const from = formatXtraDate(shop.xtra_valid_from);
  const until = formatXtraDate(shop.xtra_valid_until);
  if (!from && !until) return "—";
  if (from && until) return `${from} → ${until}`;
  return from ? `From ${from}` : `Until ${until}`;
}

export function shopStatusLabel(shop: ShopLink): "On" | "Off" {
  return shop.enabled ? "On" : "Off";
}

export function shopStatusTone(shop: ShopLink): "positive" | "neutral" {
  return shop.enabled ? "positive" : "neutral";
}

export function marketplaceCountryLabel(shop: ShopLink): string {
  return `${marketplaceLabel(shop.marketplace)} ${shop.country}`;
}

export function programmeLabel(shop: ShopLink): string {
  return shop.programme?.name?.trim() || "Programme missing";
}

export function shortenShopUrl(url: string): string {
  return url.replace(/^https:\/\//, "");
}
