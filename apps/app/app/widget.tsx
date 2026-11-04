import { Redirect } from "expo-router";

import { isHomeWidgetsEnabled } from "@mobile/config/featureFlags";
import { WidgetCustomizeScreen } from "@mobile/screens/guide/widget/WidgetCustomizeScreen";

export default function WidgetCustomizeRoute() {
  // The page customizes a widget that only exists where the flag is on (never
  // on web or a release lane); anywhere else the link goes back to Profile.
  if (!isHomeWidgetsEnabled()) return <Redirect href="/profile" />;
  return <WidgetCustomizeScreen />;
}
