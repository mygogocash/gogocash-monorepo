import { useLocalSearchParams, useLoaderData } from "expo-router";
import type { Metadata } from "expo-router/server";
import { createStaticLoader } from "expo-router/server";
import { useQueryClient } from "@tanstack/react-query";

import { resolveCustomerAccountResourceQueryKey } from "@mobile/account/customerAccountResourceQueryKey";
import { getMobileEnv } from "@mobile/config/env";
import { isInvolveXtraShopsEnabled } from "@mobile/config/featureFlags";
import { useCatalogCountry } from "@mobile/i18n/useCatalogCountry";
import { normalizeRouteParam } from "@mobile/navigation/routeParams";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";
import {
  fetchBuildOfferDetail,
  getBuildCatalog,
  getBuildOffer,
} from "@mobile/web/buildCatalog";
import { RouteHead } from "@mobile/web/RouteHead";
import { pageMetadata } from "@mobile/web/staticMetadata";

// SPIKE (static rendering): one HTML file per catalog offer.
export async function generateStaticParams(): Promise<Record<string, string>[]> {
  return (await getBuildCatalog()).map((offer) => ({ id: offer._id }));
}

export async function generateMetadata(
  _request: unknown,
  params: Record<string, string | string[]>,
): Promise<Metadata> {
  const id = String(params.id ?? "");
  const offer = await getBuildOffer(id);
  const name = offer?.offer_name_display || offer?.offer_name || "Shop";
  return pageMetadata(`/shop/${id}`, {
    title: `${name} cashback | GoGoCash`,
    description: `Earn cashback when you shop at ${name} through GoGoCash. Check the current rate and open a tracked link before checkout.`,
  });
}

// SPIKE: build-time merchant read, embedded in the HTML by Expo Router.
export const loader = createStaticLoader(async (params) =>
  fetchBuildOfferDetail(String(params.id ?? "")),
);

export default function ShopDetailRoute() {
  const { id, xtra, xtraShopId } = useLocalSearchParams<{
    id?: string;
    xtra?: string;
    xtraShopId?: string;
  }>();
  const parsedXtraShopId = Number(normalizeRouteParam(xtraShopId));
  const shopId = normalizeRouteParam(id);

  // SPIKE: seed the merchant query from the loader so the static render (and
  // the hydrating client) draw the real shop instead of the loading state.
  const offer = useLoaderData<typeof loader>();
  const queryClient = useQueryClient();
  const catalogCountry = useCatalogCountry();
  if (offer && shopId) {
    const key = resolveCustomerAccountResourceQueryKey({
      apiUrl: getMobileEnv().apiUrl,
      endpoint: `/offer/${encodeURIComponent(shopId)}`,
      regionCode: catalogCountry,
      resourceId: "merchant",
      sessionScope: "public",
    });
    if (queryClient.getQueryData(key) === undefined) {
      queryClient.setQueryData(key, offer);
    }
  }

  const offerName =
    offer && typeof offer === "object"
      ? String(
          (offer as { offer_name_display?: string; offer_name?: string })
            .offer_name_display ||
            (offer as { offer_name?: string }).offer_name ||
            "Shop",
        )
      : "Shop";

  return (
    <>
    <RouteHead
      webPath={`/shop/${shopId ?? ""}`}
      title={`${offerName} cashback | GoGoCash`}
      description={`Earn cashback when you shop at ${offerName} through GoGoCash. Check the current rate and open a tracked link before checkout.`}
    />
    <CustomerShopDetailScreen
      shopId={shopId}
      // #711 — Involve Xtra shops arrive as `/shop/{offerId}?xtra=1`; the flag
      // makes "Shop Now" reuse the pre-minted trackingLink + aff_sub (no mint).
      // Explore is already dark when the flag is off; this query-param path
      // must stay dark with it so a bookmarked `?xtra=1` cannot register.
      isXtra={
        isInvolveXtraShopsEnabled() && normalizeRouteParam(xtra) === "1"
      }
      xtraShopId={
        Number.isSafeInteger(parsedXtraShopId) && parsedXtraShopId > 0
          ? parsedXtraShopId
          : undefined
      }
    />
    </>
  );
}
