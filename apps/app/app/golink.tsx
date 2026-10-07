import { Redirect } from "expo-router";

import { isDesignMixOn } from "@mobile/design/designMix";
import { useMarketGoLinkMode } from "@mobile/navigation/appChrome";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";
import { CustomerGoLinkScreen } from "@mobile/screens/CustomerGoLinkScreen";

export default function GolinkRoute() {
  const goLinkMode = useMarketGoLinkMode();
  if (goLinkMode !== "enabled") {
    return <Redirect href="/" />;
  }
  // Local design mix: the new GoLink sheet on the old base (dev builds only).
  if (isDesignMixOn("goLink")) {
    return (
      <CustomerShellContext.Provider value="v2">
        <CustomerGoLinkScreen />
      </CustomerShellContext.Provider>
    );
  }
  return <CustomerGoLinkScreen />;
}
