import { ObserveInteractiveMarker } from "expo-observe";

import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";

export default function DiscoverRoute() {
  return (
    <>
      <CustomerDiscoveryScreen routeId="discover" />
      {/* EAS Observe TTI: reachable as a cold-start landing via deep link. Unlike home,
          this screen has NO full-screen data gate — `categoryList` only enriches category
          icons on top of fixture fallbacks, so the chrome, search and nav are usable at
          first paint. Mount is the honest interactive moment here; waiting on the resource
          would report the screen as slower than it actually is. Fire-once on mount. */}
      <ObserveInteractiveMarker />
    </>
  );
}
