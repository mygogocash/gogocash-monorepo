/**
 * Store › Products redesign (#4259 / tab 68): list filters, draft helpers,
 * satang money (cut, not rounded), and duplicate-SKU guard for board 1E.
 */

import type {
  AdminV2CatalogProduct,
  AdminV2CatalogProductStatus,
} from "@gogocash/contracts";

import type { StatusName } from "../ui/statusTones";

export const PRODUCT_FETCH_LIMIT = 100;
export const PRODUCT_PAGE_SIZE = 20;

export const DUPLICATE_SKU_MESSAGE =
  "Two sizes share the same SKU. Give each size its own SKU before saving.";

export const PRODUCT_CAP_NOTICE =
  "Showing the latest 100 products. Narrow the shop filter to find older ones.";

export type ProductStatusFilter = "" | "live" | "draft" | "archived";

export type ProductSizeDraft = {
  /** Stable row key while editing (not the SKU). */
  key: string;
  title: string;
  sku: string;
  /** Stock units (integer ≥ 0). */
  stock: string;
  /** Price in THB with up to 2 decimals, as typed. */
  priceThb: string;
};

export type ProductDraft = {
  id: string | null;
  brandId: string;
  shopSlug: string;
  title: string;
  description: string;
  /** Default / list price in THB text. */
  priceThb: string;
  /** Always empty + waiting: server has no "price before" yet. */
  priceBeforeThb: string;
  defaultSku: string;
  live: boolean;
  startDate: string;
  endDate: string;
  sizes: ProductSizeDraft[];
  images: string[];
  expectedUpdatedAt: string | null;
  slug: string;
};

export const STATUS_FILTER_OPTIONS: ReadonlyArray<{
  value: ProductStatusFilter;
  label: string;
}> = [
  { value: "", label: "All" },
  { value: "live", label: "Live" },
  { value: "draft", label: "Draft" },
  { value: "archived", label: "Archived" },
];

/** Live ← published; Draft; Archived. */
export function productStatusWord(
  status: AdminV2CatalogProductStatus,
): StatusName {
  if (status === "published") return "Live";
  if (status === "archived") return "Archived";
  return "Draft";
}

export function availableUnits(product: AdminV2CatalogProduct): number {
  return Math.max(
    0,
    (product.inventory_quantity ?? 0) - (product.reserved_quantity ?? 0),
  );
}

/**
 * The words that tell two products with one title apart on the stacked cards
 * (#5707 S12): titles repeat, while the SKU, else the slug (which the server
 * keeps unique), is the product's own. Store overview's Sold out uses it too.
 */
export function productTieBreak(product: {
  default_sku?: string;
  slug: string;
}): string {
  const sku = product.default_sku?.trim();
  return sku ? `SKU ${sku}` : product.slug;
}

/** Name cell sub-line: single SKU, or "N sizes". */
export function productNameSub(product: AdminV2CatalogProduct): string {
  const sizes = product.variants?.length ?? 0;
  if (sizes > 1) return `${sizes} sizes`;
  const sku = (product.default_sku || product.variants?.[0]?.sku || "").trim();
  return sku || "—";
}

/**
 * Satang → `1,290.00 THB`, cut to 2 decimals (never rounded).
 * Integer satang only; fractional satang is truncated first.
 */
export function formatSatangMoney(satang: number, currency = "THB"): string {
  if (!Number.isFinite(satang)) return "—";
  const negative = satang < 0;
  const abs = Math.trunc(Math.abs(satang));
  const whole = Math.trunc(abs / 100);
  const fraction = String(abs % 100).padStart(2, "0");
  const grouped = whole.toLocaleString("en-US");
  return `${negative ? "-" : ""}${grouped}.${fraction} ${currency}`;
}

/** THB typed text → satang (cut). Empty / invalid → null. */
export function thbToSatang(text: string): number | null {
  const trimmed = text.trim().replace(/,/g, "");
  if (!trimmed) return null;
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const negative = trimmed.startsWith("-");
  const [wholePart = "0", fracPart = ""] = trimmed.replace(/^-/, "").split(".");
  const whole = Number(wholePart);
  if (!Number.isFinite(whole)) return null;
  const frac = (fracPart + "00").slice(0, 2);
  const satang = whole * 100 + Number(frac);
  return negative ? -satang : satang;
}

export function satangToThbInput(satang: number): string {
  if (!Number.isFinite(satang)) return "";
  const negative = satang < 0;
  const abs = Math.trunc(Math.abs(satang));
  const whole = Math.trunc(abs / 100);
  const fraction = String(abs % 100).padStart(2, "0");
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

function matchesSearch(product: AdminV2CatalogProduct, query: string): boolean {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  if (product.title.toLowerCase().includes(term)) return true;
  if (product.default_sku.toLowerCase().includes(term)) return true;
  return (product.variants ?? []).some((variant) =>
    variant.sku.toLowerCase().includes(term),
  );
}

function matchesStatus(
  product: AdminV2CatalogProduct,
  status: ProductStatusFilter,
): boolean {
  if (!status) return true;
  if (status === "live") return product.status === "published";
  if (status === "draft") return product.status === "draft";
  return product.status === "archived";
}

export function filterProducts(
  products: readonly AdminV2CatalogProduct[],
  opts: {
    search: string;
    status: ProductStatusFilter;
    shop: string;
  },
): AdminV2CatalogProduct[] {
  return products.filter((product) => {
    if (opts.shop && (product.shop_slug ?? "") !== opts.shop) return false;
    if (!matchesStatus(product, opts.status)) return false;
    return matchesSearch(product, opts.search);
  });
}

export function paginateProducts(
  products: readonly AdminV2CatalogProduct[],
  page: number,
  pageSize: number,
): {
  rows: AdminV2CatalogProduct[];
  page: number;
  total: number;
} {
  const total = products.length;
  const pages = Math.max(1, Math.ceil(total / pageSize) || 1);
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * pageSize;
  return {
    rows: products.slice(start, start + pageSize),
    page: current,
    total,
  };
}

let sizeKeySeq = 0;
function nextSizeKey(): string {
  sizeKeySeq += 1;
  return `size-${sizeKeySeq}`;
}

export function emptySizeDraft(): ProductSizeDraft {
  return {
    key: nextSizeKey(),
    title: "",
    sku: "",
    stock: "0",
    priceThb: "0.00",
  };
}

export function emptyProductDraft(shop?: {
  brandId: string;
  shopSlug: string;
}): ProductDraft {
  return {
    id: null,
    brandId: shop?.brandId ?? "",
    shopSlug: shop?.shopSlug ?? "",
    title: "",
    description: "",
    priceThb: "100.00",
    priceBeforeThb: "",
    defaultSku: "default",
    live: false,
    startDate: "",
    endDate: "",
    sizes: [emptySizeDraft()],
    images: [],
    expectedUpdatedAt: null,
    slug: "",
  };
}

function dateInput(value: string | undefined): string {
  if (!value) return "";
  const day = value.slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
}

export function draftFromProduct(product: AdminV2CatalogProduct): ProductDraft {
  const sizes =
    product.variants && product.variants.length > 0
      ? product.variants.map((variant) => ({
          key: nextSizeKey(),
          title: variant.title ?? "",
          sku: variant.sku,
          stock: String(variant.inventory_quantity ?? 0),
          priceThb: satangToThbInput(variant.price_amount),
        }))
      : [emptySizeDraft()];
  return {
    id: product._id,
    brandId: product.brand_id,
    shopSlug: product.shop_slug ?? "",
    title: product.title,
    description: product.description ?? "",
    priceThb: satangToThbInput(product.price_amount),
    priceBeforeThb: "",
    defaultSku: product.default_sku,
    live: product.status === "published",
    startDate: dateInput(product.scheduled_start_at),
    endDate: dateInput(product.scheduled_end_at),
    sizes,
    images: [...(product.images ?? [])],
    expectedUpdatedAt: product.updatedAt,
    slug: product.slug,
  };
}

/** First duplicate SKU (case-insensitive, trimmed), or null. */
export function findDuplicateSku(
  sizes: readonly ProductSizeDraft[],
): string | null {
  const seen = new Set<string>();
  for (const size of sizes) {
    const sku = size.sku.trim().toLowerCase();
    if (!sku) continue;
    if (seen.has(sku)) return size.sku.trim();
    seen.add(sku);
  }
  return null;
}

function slugify(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 160);
}

export type ProductSavePayload = {
  title: string;
  slug: string;
  description?: string;
  brand_id: string;
  shop_slug?: string;
  default_sku: string;
  price_amount: number;
  currency: "THB";
  inventory_quantity: number;
  images?: string[];
  variants: Array<{
    sku: string;
    title?: string;
    price_amount: number;
    currency: "THB";
    inventory_quantity: number;
    active: boolean;
  }>;
  status: AdminV2CatalogProductStatus;
  scheduled_start_at?: string;
  scheduled_end_at?: string;
  expected_updated_at?: string;
};

export function draftToSavePayload(
  draft: ProductDraft,
): { ok: true; payload: ProductSavePayload } | { ok: false; error: string } {
  const title = draft.title.trim();
  if (!title) return { ok: false, error: "Enter a product name." };
  if (!draft.brandId) return { ok: false, error: "Pick a shop." };
  const price = thbToSatang(draft.priceThb);
  if (price === null || price < 0) {
    return { ok: false, error: "Enter a price in THB." };
  }
  const dup = findDuplicateSku(draft.sizes);
  if (dup) return { ok: false, error: DUPLICATE_SKU_MESSAGE };

  const variants: ProductSavePayload["variants"] = [];
  for (const size of draft.sizes) {
    const sku = size.sku.trim();
    if (!sku) continue;
    const stock = Number(size.stock);
    if (!Number.isInteger(stock) || stock < 0) {
      return {
        ok: false,
        error: `Stock for ${sku} must be a whole number of 0 or more.`,
      };
    }
    const sizePrice = thbToSatang(size.priceThb);
    if (sizePrice === null || sizePrice < 0) {
      return { ok: false, error: `Enter a price for size ${sku}.` };
    }
    variants.push({
      sku,
      title: size.title.trim() || undefined,
      price_amount: sizePrice,
      currency: "THB",
      inventory_quantity: stock,
      active: true,
    });
  }

  const defaultSku = draft.defaultSku.trim() || variants[0]?.sku || "default";
  const inventory =
    variants.length > 0
      ? variants.reduce((sum, row) => sum + row.inventory_quantity, 0)
      : 0;

  const payload: ProductSavePayload = {
    title,
    slug: draft.slug.trim() || slugify(title) || `product-${Date.now()}`,
    brand_id: draft.brandId,
    default_sku: defaultSku,
    price_amount: price,
    currency: "THB",
    inventory_quantity: inventory,
    variants,
    status: draft.live ? "published" : "draft",
  };
  if (draft.description.trim()) payload.description = draft.description.trim();
  if (draft.shopSlug.trim()) payload.shop_slug = draft.shopSlug.trim();
  if (draft.images.length) payload.images = [...draft.images];
  if (draft.startDate)
    payload.scheduled_start_at = `${draft.startDate}T00:00:00.000Z`;
  if (draft.endDate)
    payload.scheduled_end_at = `${draft.endDate}T23:59:59.000Z`;
  if (draft.expectedUpdatedAt) {
    payload.expected_updated_at = draft.expectedUpdatedAt;
  }
  return { ok: true, payload };
}

export function draftsEqual(a: ProductDraft, b: ProductDraft): boolean {
  return (
    JSON.stringify(normalizeDraft(a)) === JSON.stringify(normalizeDraft(b))
  );
}

function normalizeDraft(draft: ProductDraft) {
  return {
    ...draft,
    sizes: draft.sizes.map(({ title, sku, stock, priceThb }) => ({
      title,
      sku,
      stock,
      priceThb,
    })),
  };
}

export type { AdminV2CatalogProduct };
