import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import type { MobileSessionIdentity } from "@mobile/auth/session";
import { resolveApiCountryParam } from "@mobile/i18n/regionCatalogFilter";
import type { BrandDirectoryStore } from "@mobile/screens/discovery/discoveryTypes";

import { mapExploreShopsToDirectoryStores, type ExploreShopRow } from "./exploreShopsResource";

/**
 * รายการโปรด (owner, 2026-10-11, picked 1): saved Xtra shops and saved products, kept
 * by the server the same way. A shop is saved by its Involve shopId; a product by its
 * id (the Discover samples' ids until real product data exists). Brands stay on
 * today's favourites (favoriteResource.ts).
 */
export type SavedKind = "shop" | "product";

/** Cleared with the session (sessionQueryCacheBridge), so one member never sees another's list. */
export const SAVED_ITEMS_QUERY_ROOT = "saved-items";

const PATH: Record<SavedKind, string> = { product: "/saved/products", shop: "/saved/shops" };
/** The server's page ceiling. */
const PAGE_LIMIT = 100;
/** The server keeps at most 500 of each kind, so five pages hold them all. */
const MAX_PAGES = 5;

type SavedPage<Row> = { data?: Row[]; totalPages?: number };

async function requireClient(apiUrl: string) {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }
  return client;
}

/** Saves (PUT) or removes (DELETE) one item; both are safe to repeat. */
export async function setSavedItem({
  apiUrl,
  kind,
  ref,
  requestIdentity,
  saved,
}: {
  apiUrl: string;
  kind: SavedKind;
  ref: string;
  requestIdentity: MobileSessionIdentity;
  saved: boolean;
}): Promise<void> {
  const client = await requireClient(apiUrl);
  const path = `${PATH[kind]}/${encodeURIComponent(ref)}`;
  const options = { expectedSessionIdentity: requestIdentity };
  if (saved) {
    await client.put(path, undefined, undefined, options);
  } else {
    await client.delete(path, undefined, options);
  }
}

/** Every page of one kind's list, newest first. */
async function fetchAllPages<Row>(
  apiUrl: string,
  kind: SavedKind,
  requestIdentity: MobileSessionIdentity,
  extra: Record<string, string> = {},
): Promise<Row[]> {
  const client = await requireClient(apiUrl);
  const rows: Row[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const params = new URLSearchParams({ ...extra, limit: String(PAGE_LIMIT), page: String(page) });
    const response = await client.get<SavedPage<Row>>(`${PATH[kind]}?${params.toString()}`, {
      expectedSessionIdentity: requestIdentity,
    });
    rows.push(...(response?.data ?? []));
    if (page >= (response?.totalPages ?? 0)) break;
  }
  return rows;
}

/** The member's saved shops as shop cards (the All shops tile), with their shopIds. */
export async function fetchSavedShops({
  apiUrl,
  regionCode,
  requestIdentity,
}: {
  apiUrl: string;
  regionCode: string;
  requestIdentity: MobileSessionIdentity;
}): Promise<{ refs: string[]; stores: BrandDirectoryStore[] }> {
  const country = resolveApiCountryParam(regionCode);
  const rows = await fetchAllPages<ExploreShopRow>(apiUrl, "shop", requestIdentity, country ? { country } : {});
  return {
    refs: rows.flatMap((row) => (typeof row.shopId === "number" ? [String(row.shopId)] : [])),
    stores: mapExploreShopsToDirectoryStores({ data: rows }),
  };
}

/** The member's saved product ids. */
export async function fetchSavedProducts({
  apiUrl,
  requestIdentity,
}: {
  apiUrl: string;
  requestIdentity: MobileSessionIdentity;
}): Promise<{ refs: string[] }> {
  const rows = await fetchAllPages<{ ref?: unknown }>(apiUrl, "product", requestIdentity);
  return { refs: rows.flatMap((row) => (typeof row.ref === "string" ? [row.ref] : [])) };
}
