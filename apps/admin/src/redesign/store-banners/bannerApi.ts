import client, { fetcher } from "@/lib/axios/client";
import type { CatalogBanner } from "@/types/catalog";

/** List store catalog banners. */
export function listStoreBanners(): Promise<CatalogBanner[]> {
  return fetcher("/admin/catalog/banners") as Promise<CatalogBanner[]>;
}

/** Create a draft or live store banner. */
export async function createStoreBanner(
  payload: Partial<CatalogBanner>,
): Promise<CatalogBanner> {
  return (await client.post("/admin/catalog/banners", payload))
    .data as CatalogBanner;
}

/** Update every drawn field on an existing banner. */
export async function updateStoreBanner(
  id: string,
  payload: Partial<CatalogBanner>,
): Promise<CatalogBanner> {
  return (await client.put(`/admin/catalog/banners/${id}`, payload))
    .data as CatalogBanner;
}

/** Archive (DELETE) — server sets status archived. */
export async function archiveStoreBanner(id: string): Promise<CatalogBanner> {
  return (await client.delete(`/admin/catalog/banners/${id}`))
    .data as CatalogBanner;
}
