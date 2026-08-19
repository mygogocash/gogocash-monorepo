import { useLocalSearchParams } from "expo-router";

import { isInvolveXtraShopsEnabled } from "@mobile/config/featureFlags";
import { normalizeRouteParam } from "@mobile/navigation/routeParams";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

export default function ShopDetailRoute() {
  const { id, xtra, xtraShopId } = useLocalSearchParams<{
    id?: string;
    xtra?: string;
    xtraShopId?: string;
  }>();
  const parsedXtraShopId = Number(normalizeRouteParam(xtraShopId));

  return (
    <CustomerShopDetailScreen
      shopId={normalizeRouteParam(id)}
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
  );
}
