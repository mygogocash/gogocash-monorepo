import { Redirect } from "expo-router";
import { useWindowDimensions } from "react-native";

import { isDesignMixOn } from "@mobile/design/designMix";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { ServicesGuideScreen } from "@mobile/screens/guide/services/ServicesGuideScreen";

/**
 * /services: the design mix's All services page (guideServices), phones only.
 *
 * gogocash-v2 falls back to its GoGoCash 2.0 More page (CustomerServicesV2Screen)
 * on the v2 shell and to a Home launcher page on the legacy shell. Production has
 * no /services page today and nothing links to it with the piece off, so with
 * the piece off, or on a wide screen, the route goes Home.
 */
export function CustomerServicesScreen() {
  const { width } = useWindowDimensions();
  if (width < mobileShellLayout.desktopBreakpoint && isDesignMixOn("guideServices")) return <ServicesGuideScreen />;
  return <Redirect href="/" />;
}
