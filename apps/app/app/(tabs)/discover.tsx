import { ObserveInteractiveMarker } from "expo-observe";

import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";
import { ShopsExploreV2Screen } from "@mobile/screens/v2/shops/ShopsExploreV2Screen";

export default function DiscoverRoute() {
  const variant = useCustomerShellVariant();
  return (
    <>
      {/* v2 (Decision D1-A): the shop Explore layout, no product grid — the legacy
          grid's prices and discounts are invented from sample stores. */}
      {variant === "v2" ? (
        <ShopsExploreV2Screen routeId="discover" />
      ) : (
        <CustomerDiscoveryScreen routeId="discover" />
      )}
      {/* EAS Observe TTI: reachable as a cold-start landing via deep link. Unlike home,
          this screen has NO full-screen data gate — `categoryList` only enriches category
          icons on top of fixture fallbacks, so the chrome, search and nav are usable at
          first paint. Mount is the honest interactive moment here; waiting on the resource
          would report the screen as slower than it actually is. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
