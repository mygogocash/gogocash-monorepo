/**
 * Store › Products API (#4259). List uses the typed v2 reader; create /
 * update / archive hit today's catalog routes.
 */

import type {
  AdminV2CatalogProduct,
  AdminV2CatalogProductsQuery,
} from "@gogocash/contracts";

import { getCatalogProducts } from "@/lib/api/adminV2SettingsInboxStoreApi";
import client, { fetcher } from "@/lib/axios/client";
import type { CatalogShop } from "@/types/catalog";

import { PRODUCT_FETCH_LIMIT, type ProductSavePayload } from "./productModel";

export function listStoreProducts(
  query: Omit<AdminV2CatalogProductsQuery, "limit"> = {},
): Promise<AdminV2CatalogProduct[]> {
  return getCatalogProducts({ ...query, limit: PRODUCT_FETCH_LIMIT });
}

export function listStoreShops(): Promise<CatalogShop[]> {
  return fetcher("/admin/catalog/shops") as Promise<CatalogShop[]>;
}

export async function createStoreProduct(
  payload: ProductSavePayload,
): Promise<AdminV2CatalogProduct> {
  return (await client.post("/admin/catalog/products", payload))
    .data as AdminV2CatalogProduct;
}

export async function updateStoreProduct(
  id: string,
  payload: ProductSavePayload,
): Promise<AdminV2CatalogProduct> {
  return (await client.put(`/admin/catalog/products/${id}`, payload))
    .data as AdminV2CatalogProduct;
}

export async function archiveStoreProduct(
  id: string,
): Promise<AdminV2CatalogProduct> {
  return (await client.delete(`/admin/catalog/products/${id}`))
    .data as AdminV2CatalogProduct;
}
