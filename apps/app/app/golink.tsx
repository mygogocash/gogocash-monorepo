import { Redirect } from "expo-router";

import { useMarketGoLinkMode } from "@mobile/navigation/appChrome";
import { CustomerGoLinkScreen } from "@mobile/screens/CustomerGoLinkScreen";

export default function GolinkRoute() {
  const goLinkMode = useMarketGoLinkMode();
  if (goLinkMode !== "enabled") {
    return <Redirect href="/" />;
  }
  return <CustomerGoLinkScreen />;
}
