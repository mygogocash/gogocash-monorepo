import client, { fetcher } from "@/lib/axios/client";
import { multipartPostConfig } from "@/lib/multipartFormHeaders";
import type { CatalogBanner } from "@/types/catalog";

/** List store catalog banners. */
export function listStoreBanners(): Promise<CatalogBanner[]> {
  return fetcher("/admin/catalog/banners") as Promise<CatalogBanner[]>;
}

/**
 * #4255: upload a store banner picture through the catalog media route
 * (multipart `file`, folder=banner). Returns the served https URL.
 */
export async function uploadStoreBannerPicture(file: File): Promise<string> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("folder", "banner");
  const res = await client.post<{ url?: string }>(
    "/admin/catalog/media/uploads",
    formData,
    multipartPostConfig(),
  );
  const url = typeof res.data?.url === "string" ? res.data.url.trim() : "";
  if (!url) {
    throw new Error(
      "The upload finished but the server returned no usable image URL.",
    );
  }
  return url;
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
