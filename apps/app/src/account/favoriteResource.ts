import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import {
  mapOffersToCatalogBrands,
  type CatalogBrand,
} from "@mobile/api/catalogMapper";
import { hasUsableMobileSessionToken } from "@mobile/auth/sessionValidity";
import { getSharedSessionStore } from "@mobile/auth/sharedSessionStore";
import { getMobileEnv } from "@mobile/config/env";
import type { MobileSessionIdentity } from "@mobile/auth/session";

/**
 * A row from `GET /offer/favorite/:page/:limit`.
 *
 * `offer_id` arrives POPULATED — the server `.populate()`s the display fields
 * and runs them through `projectLinkedBrandPresentation`, so the row already
 * carries everything a brand card needs. A row whose offer was deleted comes
 * back as a bare id string instead.
 */
type FavoriteOfferRow = {
  offer_id?: Record<string, unknown> | string | null;
};

export type FavoriteOfferListResponse = {
  data?: FavoriteOfferRow[];
} | null | undefined;

/**
 * #1414 — the favorites list must be the SERVER's answer, not an intersection.
 *
 * `CustomerFavoriteBrandsScreen` used to render favorites by filtering the
 * `catalog` resource — `GET /offer?limit=4&page=1` — down to `favoriteIds`. A
 * saved brand therefore appeared only if it happened to be in the first four
 * rows of the public catalog, which for an admin-curated Top Brand like Shopee
 * it never is. The member hearted a brand and the list stayed empty.
 *
 * The favorites endpoint already returns exactly the rows the grid needs; the
 * client was discarding them. Reuses `mapOffersToCatalogBrands` so a favorite
 * card and a catalog card cannot drift apart in shape, logo resolution, or
 * cashback formatting.
 */
export function mapFavoriteOffersToBrands(
  response: FavoriteOfferListResponse,
): CatalogBrand[] {
  const offers = (response?.data ?? []).flatMap((row) => {
    const offer = row?.offer_id;
    // A bare string means the offer was not populated (deleted server-side).
    // Dropping it is deliberate: a nameless card is worse than one fewer card,
    // and the member's remaining favorites must still render.
    return offer && typeof offer === "object" ? [offer] : [];
  });
  return mapOffersToCatalogBrands({
    data: offers,
  } as Parameters<typeof mapOffersToCatalogBrands>[0]);
}

export async function toggleFavoriteOffer({
  apiUrl,
  offerId,
  requestIdentity,
}: {
  apiUrl: string;
  offerId: string;
  requestIdentity: MobileSessionIdentity;
}): Promise<unknown> {
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    throw new Error("No mobile session store is available.");
  }

  return client.post(
    `/offer/favorite/${encodeURIComponent(offerId)}`,
    undefined,
    undefined,
    { expectedSessionIdentity: requestIdentity },
  );
}

/**
 * The member's favorites: both the ids (for heart state) and the brand rows
 * (for the list itself).
 *
 * #1414 — one request, two consumers. The ids drive every heart in the app; the
 * brands ARE the favorites list. They previously came from different places —
 * ids from here, list from the public catalog — which is how the two disagreed.
 */
export async function fetchFavoriteOffers({
  apiUrl,
  limit = 100,
  page = 1,
  requestIdentity,
}: {
  apiUrl: string;
  limit?: number;
  page?: number;
  requestIdentity: MobileSessionIdentity;
}): Promise<{ ids: string[]; brands: CatalogBrand[] }> {
  const empty = { ids: [], brands: [] };
  const client = await getSharedMobileApiClient(apiUrl);
  if (!client) {
    return empty;
  }

  const env = getMobileEnv();
  const sessionStore = await getSharedSessionStore();
  const session = await sessionStore?.getSession();
  if (!hasUsableMobileSessionToken(session ?? null, env.accountDataSource)) {
    return empty;
  }

  const response = await client.get<{
    data?: { offer_id?: { _id?: string } | string }[];
  }>(`/offer/favorite/${page}/${limit}`, {
    expectedSessionIdentity: requestIdentity,
  });

  const ids =
    response?.data
      ?.map((row) => {
        const offer = row.offer_id;
        if (typeof offer === "string") {
          return offer;
        }
        return offer?._id;
      })
      .filter((id): id is string => Boolean(id)) ?? [];

  return { ids, brands: mapFavoriteOffersToBrands(response) };
}

/** Ids only — kept for callers that drive heart state and nothing else. */
export async function fetchFavoriteOfferIds(
  args: Parameters<typeof fetchFavoriteOffers>[0],
): Promise<string[]> {
  return (await fetchFavoriteOffers(args)).ids;
}
