import { Redirect } from "expo-router";
import { useState } from "react";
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
 * the piece off, or on a visit that opens on a wide screen, the route goes Home.
 * A window that crosses the desktop line after the page opened (a foldable
 * opened, a tablet turned, a browser resized) keeps the page, and Edit stays
 * open if it was, as Search does (foldable plan, slice 1.4).
 */
export function CustomerServicesScreen() {
  const { width } = useWindowDimensions();
  const [opensOnDesktop] = useState(
    () => width >= mobileShellLayout.desktopBreakpoint,
  );
  if (!opensOnDesktop && isDesignMixOn("guideServices")) {
    return <ServicesGuideScreen />;
  }
  return <Redirect href="/" />;
}
