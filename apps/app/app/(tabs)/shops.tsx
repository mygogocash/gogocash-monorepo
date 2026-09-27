import { ObserveInteractiveMarker } from "expo-observe";

import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";
import { ShopsExploreV2Screen } from "@mobile/screens/v2/shops/ShopsExploreV2Screen";

export default function ShopsRoute() {
  const variant = useCustomerShellVariant();
  return (
    <>
      {variant === "v2" ? (
        <ShopsExploreV2Screen routeId="shops" />
      ) : (
        <CustomerDiscoveryScreen routeId="shops" />
      )}
      {/* EAS Observe TTI: same shape as /discover — the brand catalog and category
          resources feed derived store lists with fixture fallbacks rather than gating the
          screen behind a skeleton, so it is interactive at first paint. Fire-once on
          mount. (v2 skeletons only the list; its header and search are live at first
          paint, so mount stays the honest interactive moment.) */}
      <ObserveInteractiveMarker />
    </>
  );
}
