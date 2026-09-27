import { Redirect, Unmatched, usePathname } from "expo-router";

import { resolveUnmatchedRouteRedirect } from "@mobile/navigation/unmatchedRouteRedirect";

/**
 * Any path no route file matches. `/wallet/*` (a push or link naming a chat
 * screen this build does not have yet) is replaced by the Activity tab's
 * Messages segment; everything else renders expo-router's own "Unmatched
 * Route" screen, exactly as before this file existed.
 */
export default function NotFoundRoute() {
  const pathname = usePathname();
  const target = resolveUnmatchedRouteRedirect(pathname);
  if (target) return <Redirect href={target as never} />;
  return <Unmatched />;
}
