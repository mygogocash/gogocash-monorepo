import type { CatalogShop, CatalogStatus } from "@/types/catalog";

import { EMPTY_VALUE, formatDateTimeLine } from "../format";
import type { StatusName, StatusTone } from "../ui/statusTones";

export type ShopDraft = {
  /** Brand id for PUT /admin/catalog/shops/:brandId. Empty until Make picks one. */
  brand_id: string;
  brand_name: string;
  link_name: string;
  help_email: string;
  help_link: string;
  shown: boolean;
  /** ISO timestamp for the edit-mode date fact, when the list row has one. */
  updated_at: string;
};

export function emptyDraft(): ShopDraft {
  return {
    brand_id: "",
    brand_name: "",
    link_name: "",
    help_email: "",
    help_link: "",
    shown: true,
    updated_at: "",
  };
}

export function draftFromShop(shop: CatalogShop): ShopDraft {
  return {
    brand_id: shop._id,
    brand_name: shop.brand_name,
    link_name: shop.shop_slug ?? "",
    help_email: shop.support_email ?? "",
    help_link: shop.support_url ?? "",
    shown: shop.shop_visible !== false,
    updated_at: shopUpdatedAt(shop),
  };
}

/** Prefer an explicit timestamp on the row; otherwise empty (em dash on screen). */
function shopUpdatedAt(shop: CatalogShop): string {
  const row = shop as CatalogShop & {
    updatedAt?: string;
    updated_at?: string;
  };
  return row.updatedAt ?? row.updated_at ?? "";
}

/** Live ← published; Draft; Archived. */
export function shopStatusWord(status: CatalogStatus | undefined): StatusName {
  if (status === "published") return "Live";
  if (status === "archived") return "Archived";
  return "Draft";
}

/** Members see it: Shown or Hidden. */
export function membersSeeIt(visible: boolean | undefined): {
  label: string;
  tone: StatusTone;
} {
  if (visible === false) return { label: "Hidden", tone: "danger" };
  return { label: "Shown", tone: "positive" };
}

/** Date fact under the edit panel title / brand row. */
export function shopDateFact(iso: string | undefined): string {
  if (!iso) return EMPTY_VALUE;
  return formatDateTimeLine(iso);
}

/**
 * Brands that already have a shop link name. 1A lists these until #4255
 * adds a server-side shops-only filter.
 */
export function shopsOnly(rows: readonly CatalogShop[]): CatalogShop[] {
  return rows.filter((row) => Boolean(row.shop_slug?.trim()));
}

/**
 * Brands without a shop yet — Make a shop brand picker. Falls back to every
 * row when the list is already shops-only (classic create behaviour).
 */
function brandsForMake(rows: readonly CatalogShop[]): CatalogShop[] {
  const without = rows.filter((row) => !row.shop_slug?.trim());
  return without.length > 0 ? without : [...rows];
}

export function brandOptions(
  rows: readonly CatalogShop[],
): ReadonlyArray<{ value: string; label: string }> {
  return brandsForMake(rows).map((row) => ({
    value: row._id,
    label: row.brand_name,
  }));
}

/** PUT body for make / edit. Hide uses a narrower payload. */
export function draftToPayload(draft: ShopDraft): Partial<CatalogShop> {
  const link = draft.link_name.trim();
  return {
    shop_slug: link || undefined,
    shop_visible: draft.shown,
    shop_status: draft.shown ? "published" : "draft",
    support_email: draft.help_email.trim() || undefined,
    support_url: draft.help_link.trim() || undefined,
  };
}

/** Hide: members stop seeing the shop; keep status and other fields. */
export function hidePayload(): Partial<CatalogShop> {
  return { shop_visible: false };
}

/** Consequence line for Hide confirm, naming the products that hide with it. */
export function hideConsequence(
  shopName: string,
  productTitles: readonly string[],
): string {
  const lead = `Members stop seeing ${shopName} until it is shown again.`;
  if (productTitles.length === 0) {
    return `${lead} No products hide with it.`;
  }
  if (productTitles.length === 1) {
    return `${lead} This product hides with it: ${productTitles[0]}.`;
  }
  return `${lead} These products hide with it: ${productTitles.join(", ")}.`;
}
