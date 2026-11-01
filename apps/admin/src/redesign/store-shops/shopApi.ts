import client, { fetcher } from "@/lib/axios/client";
import type { CatalogProduct, CatalogShop } from "@/types/catalog";

/** List catalog shops (and brands until #4255 filters shops-only). */
export function listStoreShops(): Promise<CatalogShop[]> {
  return fetcher("/admin/catalog/shops") as Promise<CatalogShop[]>;
}

/** List catalog products — used to name products that hide with a shop. */
export function listStoreProducts(): Promise<CatalogProduct[]> {
  return fetcher("/admin/catalog/products") as Promise<CatalogProduct[]>;
}

/**
 * Create or edit a shop on a brand (PUT only — no create-shop POST, #504).
 */
export async function updateStoreShop(
  brandId: string,
  payload: Partial<CatalogShop>,
): Promise<CatalogShop> {
  return (await client.put(`/admin/catalog/shops/${brandId}`, payload))
    .data as CatalogShop;
}

/** Products that belong to this shop (by brand id or shop slug). */
export function productsForShop(
  products: readonly CatalogProduct[],
  shop: Pick<CatalogShop, "_id" | "shop_slug">,
): CatalogProduct[] {
  const slug = shop.shop_slug?.trim();
  return products.filter(
    (product) =>
      product.brand_id === shop._id ||
      (Boolean(slug) && product.shop_slug === slug),
  );
}
