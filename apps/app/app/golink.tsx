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
  // Design mix: the new GoLink sheet on the old base (off until the owner turns the piece on).
  if (isDesignMixOn("goLink")) {
    return (
      <CustomerShellContext.Provider value="v2">
        <CustomerGoLinkScreen />
      </CustomerShellContext.Provider>
    );
  }
  return <CustomerGoLinkScreen />;
}
