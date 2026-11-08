/**
 * Inventory redesign (#4260): flatten catalog products into one row per size,
 * client filters/paging over the latest 100 products, and stock save bodies.
 */
import {
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
  ADMIN_V2_CATALOG_PRODUCTS_MAX_LIMIT,
  type AdminV2CatalogProduct,
  type AdminV2CatalogProductCurrentStock,
  type AdminV2CatalogProductStockSave,
  type AdminV2CatalogProductVariant,
} from "@gogocash/contracts";
import { DEFAULT_PAGE_SIZE } from "../ui/Pager";

/** Running low shows at this available count or fewer (D1, page-side). */
const RUNNING_LOW_AT = 3;

/** Fetch cap: the page loads this many newest products, then filters locally. */
export const INVENTORY_FETCH_LIMIT = ADMIN_V2_CATALOG_PRODUCTS_MAX_LIMIT;

export type StockFilter = "" | "sold_out";

export type StockRow = {
  /** Stable key: `${productId}:${sku}`. */
  key: string;
  productId: string;
  productTitle: string;
  shopSlug: string;
  sku: string;
  /** Size / colour chip; empty when the product has no named size. */
  sizeLabel: string;
  imageUrl: string | null;
  inStock: number;
  held: number;
  /** Product `updatedAt` when this row was read — sent as `expected_updated_at`. */
  updatedAt: string;
  /** True when this row is the product's own stock (no variants). */
  productLevel: boolean;
};

export type StockDraft = Record<string, number>;

export function availableCount(inStock: number, held: number): number {
  return inStock - held;
}

export function isSoldOut(inStock: number, held: number): boolean {
  return availableCount(inStock, held) <= 0;
}

export function isRunningLow(inStock: number, held: number): boolean {
  const available = availableCount(inStock, held);
  return available > 0 && available <= RUNNING_LOW_AT;
}

function variantSizeLabel(variant: AdminV2CatalogProductVariant): string {
  const title = variant.title?.trim();
  if (title) return title;
  const attrs = Object.values(variant.attributes ?? {})
    .map((value) => value.trim())
    .filter(Boolean);
  return attrs[0] ?? "";
}

/** One list row per size; products without variants use the product stock. */
export function stockRowsFromProducts(
  products: readonly AdminV2CatalogProduct[],
): StockRow[] {
  const rows: StockRow[] = [];
  for (const product of products) {
    const imageUrl = product.images[0] ?? null;
    if (product.variants.length === 0) {
      const sku = product.default_sku;
      rows.push({
        key: `${product._id}:${sku}`,
        productId: product._id,
        productTitle: product.title,
        shopSlug: product.shop_slug ?? "",
        sku,
        sizeLabel: "",
        imageUrl,
        inStock: product.inventory_quantity,
        held: product.reserved_quantity,
        updatedAt: product.updatedAt,
        productLevel: true,
      });
      continue;
    }
    for (const variant of product.variants) {
      rows.push({
        key: `${product._id}:${variant.sku}`,
        productId: product._id,
        productTitle: product.title,
        shopSlug: product.shop_slug ?? "",
        sku: variant.sku,
        sizeLabel: variantSizeLabel(variant),
        imageUrl: variant.image_url ?? imageUrl,
        inStock: variant.inventory_quantity,
        held: variant.reserved_quantity,
        updatedAt: product.updatedAt,
        productLevel: false,
      });
    }
  }
  return rows;
}

export function draftFromRows(rows: readonly StockRow[]): StockDraft {
  const draft: StockDraft = {};
  for (const row of rows) draft[row.key] = row.inStock;
  return draft;
}

export function inStockForRow(row: StockRow, draft: StockDraft): number {
  return draft[row.key] ?? row.inStock;
}

export function rowIsDirty(row: StockRow, draft: StockDraft): boolean {
  return inStockForRow(row, draft) !== row.inStock;
}

export function countStockChanges(
  rows: readonly StockRow[],
  draft: StockDraft,
): number {
  let count = 0;
  for (const row of rows) {
    if (rowIsDirty(row, draft)) count += 1;
  }
  return count;
}

function rowMatchesSearch(row: StockRow, search: string): boolean {
  const term = search.trim().toLowerCase();
  if (!term) return true;
  return (
    row.productTitle.toLowerCase().includes(term) ||
    row.sku.toLowerCase().includes(term) ||
    row.sizeLabel.toLowerCase().includes(term) ||
    row.shopSlug.toLowerCase().includes(term)
  );
}

export function filterStockRows(
  rows: readonly StockRow[],
  {
    search = "",
    filter = "",
    draft,
  }: {
    search?: string;
    filter?: StockFilter;
    draft: StockDraft;
  },
): StockRow[] {
  return rows.filter((row) => {
    if (!rowMatchesSearch(row, search)) return false;
    if (filter === "sold_out") {
      return isSoldOut(inStockForRow(row, draft), row.held);
    }
    return true;
  });
}

export function paginateStockRows(
  rows: readonly StockRow[],
  page: number,
  pageSize = DEFAULT_PAGE_SIZE,
): { rows: StockRow[]; page: number; total: number } {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / pageSize) || 1);
  const safePage = Math.min(Math.max(1, page), pages);
  const start = (safePage - 1) * pageSize;
  return {
    rows: rows.slice(start, start + pageSize),
    page: safePage,
    total,
  };
}

/**
 * Build one PUT body per dirty product. Variants products send every SKU so
 * the API can replace the array without dropping held sizes.
 */
export function stockSavesFromDraft(
  products: readonly AdminV2CatalogProduct[],
  rows: readonly StockRow[],
  draft: StockDraft,
): Array<{ productId: string; body: AdminV2CatalogProductStockSave }> {
  const dirtyProductIds = new Set<string>();
  for (const row of rows) {
    if (rowIsDirty(row, draft)) dirtyProductIds.add(row.productId);
  }
  const saves: Array<{
    productId: string;
    body: AdminV2CatalogProductStockSave;
  }> = [];
  for (const product of products) {
    if (!dirtyProductIds.has(product._id)) continue;
    if (product.variants.length === 0) {
      const sku = product.default_sku;
      const key = `${product._id}:${sku}`;
      saves.push({
        productId: product._id,
        body: {
          inventory_quantity: draft[key] ?? product.inventory_quantity,
          expected_updated_at: product.updatedAt,
        },
      });
      continue;
    }
    saves.push({
      productId: product._id,
      body: {
        expected_updated_at: product.updatedAt,
        variants: product.variants.map((variant) => {
          const key = `${product._id}:${variant.sku}`;
          return {
            sku: variant.sku,
            title: variant.title,
            attributes: variant.attributes,
            price_amount: variant.price_amount,
            currency: variant.currency,
            inventory_quantity: draft[key] ?? variant.inventory_quantity,
            active: variant.active,
            image_url: variant.image_url,
          };
        }),
      },
    });
  }
  return saves;
}

/** Apply a 409 `current_stock` onto the product list so the page can re-edit. */
export function applyCurrentStock(
  products: readonly AdminV2CatalogProduct[],
  productId: string,
  current: AdminV2CatalogProductCurrentStock,
): AdminV2CatalogProduct[] {
  return products.map((product) => {
    if (product._id !== productId) return product;
    return {
      ...product,
      inventory_quantity: current.inventory_quantity,
      updatedAt: current.updated_at,
      variants: product.variants.map((variant) => ({
        ...variant,
        inventory_quantity:
          current.variants[variant.sku] ?? variant.inventory_quantity,
      })),
    };
  });
}

/** Read `CATALOG_PRODUCT_CHANGED` + `current_stock` from a rejected axios response. */
export function stockConflictFromError(
  error: unknown,
): { message: string; current: AdminV2CatalogProductCurrentStock } | null {
  if (!error || typeof error !== "object") return null;
  const data =
    "data" in error
      ? (error as { data?: unknown }).data
      : "response" in error
        ? (
            error as {
              response?: { data?: unknown };
            }
          ).response?.data
        : undefined;
  if (!data || typeof data !== "object") return null;
  const body = data as {
    code?: unknown;
    message?: unknown;
    current_stock?: AdminV2CatalogProductCurrentStock;
  };
  if (body.code !== ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE) return null;
  if (!body.current_stock || typeof body.current_stock !== "object") {
    return null;
  }
  const message =
    typeof body.message === "string" && body.message.trim()
      ? body.message.trim()
      : "Someone changed this product's stock while you were editing.";
  return { message, current: body.current_stock };
}
