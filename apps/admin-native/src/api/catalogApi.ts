/**
 * Commerce catalogue: banners, shops, products, orders.
 *
 * TWO traps here.
 *
 * 1. Orders are NOT under /admin/catalog. The route is /catalog/orders but the
 *    endpoint is /admin/commerce/orders — a different namespace. Deriving the
 *    endpoint from the route name 404s into an empty order list, which on an
 *    orders screen reads as "no orders today" rather than as a bug.
 *
 * 2. These return BARE ARRAYS, not a page envelope. This app has now met four
 *    shapes across eight endpoints:
 *       { data, pagination: { total } }   /user, /admin
 *       { data, total }                   /admin/referrals, /offer/admin
 *       { data }                          /admin/roles
 *       [ ... ]                           these
 *    Reading `.data` off an array yields undefined and an empty screen, so the
 *    array form is asserted for each.
 *
 * Unpaginated upstream: `total` is the row count. Inventing a page envelope the
 * server does not send would be a lie the UI then paginates against.
 *
 * Do not send `?market=` here. ListCatalogDto and the commerce admin list
 * reject unknown query fields, and shops/products/orders are already scoped
 * from the JWT. Empty country assignment still must not fetch.
 */
import type { AdminApiClient } from "./client";
import {
  canFetchForCountrySet,
  type AdminCountrySet,
} from "@admin/auth/adminGeoScope";

export type CatalogBannerRow = {
  _id: string;
  title?: string;
  placement?: string;
};
export type CatalogShopRow = {
  _id: string;
  brand_name?: string;
  shop_status?: string;
};
export type CatalogProductRow = {
  _id: string;
  title?: string;
  status?: string;
};
export type CommerceOrderRow = {
  _id: string;
  user_id?: string;
  status?: string;
  payment_status?: string;
};

async function listBare<T>(
  client: AdminApiClient,
  path: string,
  countrySet?: AdminCountrySet,
): Promise<{ rows: T[]; total: number }> {
  if (!canFetchForCountrySet(countrySet)) {
    return { rows: [], total: 0 };
  }
  const body = await client.request<T[] | { data?: T[] }>(path);
  // Tolerate an envelope appearing later without breaking the screen, but do
  // not require one.
  const rows = Array.isArray(body) ? body : (body?.data ?? []);
  return { rows, total: rows.length };
}

export const listCatalogBanners = (
  c: AdminApiClient,
  countrySet?: AdminCountrySet,
) => listBare<CatalogBannerRow>(c, "/admin/catalog/banners", countrySet);

export const listCatalogShops = (
  c: AdminApiClient,
  countrySet?: AdminCountrySet,
) => listBare<CatalogShopRow>(c, "/admin/catalog/shops", countrySet);

export const listCatalogProducts = (
  c: AdminApiClient,
  countrySet?: AdminCountrySet,
) => listBare<CatalogProductRow>(c, "/admin/catalog/products", countrySet);

/** NOTE the namespace: commerce, not catalog. */
export const listCommerceOrders = (
  c: AdminApiClient,
  countrySet?: AdminCountrySet,
) => listBare<CommerceOrderRow>(c, "/admin/commerce/orders", countrySet);
