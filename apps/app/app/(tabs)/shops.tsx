import { ObserveInteractiveMarker } from "expo-observe";

import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";
import { pageMetadata } from "@mobile/web/staticMetadata";

export const generateMetadata = () => pageMetadata("/shops");

export default function ShopsRoute() {
  return (
    <>
      <CustomerDiscoveryScreen routeId="shops" />
      {/* EAS Observe TTI: same shape as /discover — the brand catalog and category
          resources feed derived store lists with fixture fallbacks rather than gating the
          screen behind a skeleton, so it is interactive at first paint. Fire-once on
          mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
