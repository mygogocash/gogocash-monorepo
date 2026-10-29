import { cutMoney2 } from "@gogocash/contracts";
import type {
  ShopLink,
  ShopLinkInput,
  ShopLinkPatch,
  ShopMarketplace,
} from "@/types/shopLinks";

type AdminCountrySet = "all" | readonly string[];

export const MARKETPLACES: { code: ShopMarketplace; label: string }[] = [
  { code: "shopee", label: "Shopee" },
  { code: "lazada", label: "Lazada" },
];

/** The countries each marketplace has a site for (mirrors the API rules). */
export const MARKETPLACE_SITES: Record<
  ShopMarketplace,
  Record<string, string>
> = {
  shopee: {
    TH: "shopee.co.th",
    SG: "shopee.sg",
    MY: "shopee.com.my",
    ID: "shopee.co.id",
    PH: "shopee.ph",
    VN: "shopee.vn",
  },
  lazada: {
    TH: "lazada.co.th",
    SG: "lazada.sg",
    MY: "lazada.com.my",
    ID: "lazada.co.id",
    PH: "lazada.com.ph",
    VN: "lazada.vn",
  },
};

const COUNTRY_NAMES: Record<string, string> = {
  TH: "Thailand",
  SG: "Singapore",
  MY: "Malaysia",
  ID: "Indonesia",
  PH: "Philippines",
  VN: "Vietnam",
};

export function marketplaceLabel(code: ShopMarketplace): string {
  return MARKETPLACES.find((m) => m.code === code)?.label ?? code;
}

export function countryName(code: string): string {
  return COUNTRY_NAMES[code] ?? code;
}

/** Countries a shop can be added for, limited to the admin's own markets. */
export function shopCountries(countrySet: AdminCountrySet): string[] {
  const all = Object.keys(COUNTRY_NAMES);
  return countrySet === "all"
    ? all
    : all.filter((code) => countrySet.includes(code));
}

/** The marketplace a brand page is about, when it is Shopee or Lazada. */
export function marketplaceForBrand(name: string): ShopMarketplace | null {
  const n = name.trim().toLowerCase();
  if (n.includes("shopee")) return "shopee";
  if (n.includes("lazada")) return "lazada";
  return null;
}

export function shopsHref(
  marketplace?: ShopMarketplace,
  country?: string,
): string {
  const params = new URLSearchParams();
  if (marketplace) params.set("marketplace", marketplace);
  if (country) params.set("country", country);
  const qs = params.toString();
  return `/shops${qs ? `?${qs}` : ""}`;
}

/** #3106: a shown rate is cut to 2 decimals, never rounded. */
export function formatShopRate(rate: number): string {
  return Number.isFinite(rate) ? `${cutMoney2(rate).toFixed(2)}%` : "—";
}

/**
 * #2835 — a shop's orders of the last 30 days and how many were same-shop,
 * or a dash when the link names the shop by username (no count) or the API
 * sent none.
 */
export function shopOrdersLabel(shop: ShopLink): string {
  const orders = shop.orders_30d;
  const sameShop = shop.same_shop_orders_30d;
  if (
    typeof orders !== "number" ||
    !Number.isFinite(orders) ||
    typeof sameShop !== "number" ||
    !Number.isFinite(sameShop)
  ) {
    return "—";
  }
  return `${orders.toLocaleString("en-US")} ${orders === 1 ? "order" : "orders"}, ${sameShop.toLocaleString("en-US")} same shop`;
}

/** `2026-10-01T00:00:00.000Z` → `2026-10-01` for a date input; UTC day. */
function dateInputValue(value: string | null): string {
  return value ? value.slice(0, 10) : "";
}

export function xtraWindowLabel(shop: ShopLink): string {
  const from = dateInputValue(shop.xtra_valid_from);
  const until = dateInputValue(shop.xtra_valid_until);
  if (!from && !until) return "—";
  if (from && until) return `${from} → ${until}`;
  return from ? `From ${from}` : `Until ${until}`;
}

export type ShopLinkDraft = {
  shop_name: string;
  marketplace: ShopMarketplace;
  country: string;
  shop_url: string;
  cashback_rate: string;
  offer_id: string;
  logo_url: string;
  xtra_valid_from: string;
  xtra_valid_until: string;
  enabled: boolean;
};

export function emptyDraft(
  marketplace: ShopMarketplace,
  country: string,
): ShopLinkDraft {
  return {
    shop_name: "",
    marketplace,
    country,
    shop_url: "",
    cashback_rate: "",
    offer_id: "",
    logo_url: "",
    xtra_valid_from: "",
    xtra_valid_until: "",
    enabled: false,
  };
}

export function draftFrom(shop: ShopLink): ShopLinkDraft {
  return {
    shop_name: shop.shop_name,
    marketplace: shop.marketplace,
    country: shop.country,
    shop_url: shop.shop_url,
    cashback_rate: String(shop.cashback_rate),
    offer_id: shop.programme?.offer_id ?? "",
    logo_url: shop.logo_url ?? "",
    xtra_valid_from: dateInputValue(shop.xtra_valid_from),
    xtra_valid_until: dateInputValue(shop.xtra_valid_until),
    enabled: shop.enabled,
  };
}

/**
 * The first thing missing before a save can be sent, or null. The API checks
 * every rule again; this only stops an obviously empty form.
 */
export function draftProblem(draft: ShopLinkDraft): string | null {
  if (!draft.shop_name.trim()) return "Enter the shop name.";
  if (!draft.shop_url.trim()) return "Paste the shop link.";
  if (!draft.offer_id) return "Pick the programme this shop goes through.";
  if (draft.cashback_rate.trim() === "") return "Enter the cashback rate.";
  if (!Number.isFinite(Number(draft.cashback_rate)))
    return "Cashback rate must be a number.";
  return null;
}

export function inputFromDraft(draft: ShopLinkDraft): ShopLinkInput {
  return {
    shop_name: draft.shop_name.trim(),
    marketplace: draft.marketplace,
    country: draft.country,
    shop_url: draft.shop_url.trim(),
    cashback_rate: Number(draft.cashback_rate),
    offer_id: draft.offer_id,
    logo_url: draft.logo_url.trim() || null,
    xtra_valid_from: draft.xtra_valid_from || null,
    xtra_valid_until: draft.xtra_valid_until || null,
    enabled: draft.enabled,
  };
}

/** Only the fields that changed, so an edit PATCHes what the admin touched. */
export function changedFields(
  draft: ShopLinkDraft,
  original: ShopLinkDraft,
): ShopLinkPatch {
  const next = inputFromDraft(draft);
  const before = inputFromDraft(original);
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(next) as (keyof ShopLinkInput)[]) {
    if (next[key] !== before[key]) patch[key] = next[key];
  }
  return patch as ShopLinkPatch;
}
