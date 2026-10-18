import { Redirect, useLocalSearchParams } from "expo-router";

import { shopSmartLinkHref } from "@mobile/navigation/smartLinkRoutes";

/**
 * Shop smart link opened in the app (universal link): straight to the shop,
 * every query parameter kept. On the web nginx serves `/s/` from the API's
 * link preview page instead, which redirects to the same place.
 */
export default function ShopSmartLinkRoute() {
  const params = useLocalSearchParams<Record<string, string | string[]>>();
  return <Redirect href={shopSmartLinkHref(params) as never} />;
}
