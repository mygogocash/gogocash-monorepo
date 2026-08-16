import { usePathname } from "expo-router";
import { useEffect, useRef } from "react";

import {
  setAnalyticsLoginState,
  setAnalyticsMarket,
} from "@mobile/analytics/analyticsAmbient";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { trackPageView } from "@mobile/analytics/events";
import {
  buildPageViewArgs,
  getMobilePageType,
  shouldTrackPageView,
} from "@mobile/analytics/pageTracking";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { useConsentStore } from "@mobile/pdpa/consentStore";

// Render-null route tracker — mirrors the web RouteAnalyticsTracker: fire one
// page_view per distinct pathname (deduped), with login_state written into bus
// ambient context from the auth guard session. Mounted once inside AppProviders
// so it covers every screen without per-screen edits.
export function RouteAnalyticsTracker() {
  const pathname = usePathname();
  const { isAuthed, ready } = useAuthGuardSession();
  const sessionSnapshot = useMobileSessionSnapshot();
  const { consent } = useConsentStore();
  const lastTrackedRef = useRef("");
  const lastPageTypeRef = useRef<string | undefined>(undefined);
  // Watch product_analytics false→true so granting consent while the user sits
  // still can re-fire the landing page_view (the path latch would otherwise hold).
  const prevProductAnalyticsRef = useRef(consent.product_analytics);

  useEffect(() => {
    const prevGranted = prevProductAnalyticsRef.current;
    prevProductAnalyticsRef.current = consent.product_analytics;
    if (!prevGranted && consent.product_analytics) {
      lastTrackedRef.current = "";
    }

    // Wait for the auth guard to finish its initial read — firing early would
    // latch login_state: "guest" against the landing path on native.
    if (!ready) {
      return;
    }

    if (!pathname) {
      return;
    }

    if (!shouldTrackPageView(lastTrackedRef.current, pathname)) {
      return;
    }

    const loginState = isAuthed ? "authenticated" : "guest";
    setAnalyticsLoginState(loginState);
    setAnalyticsMarket(
      typeof sessionSnapshot?.market === "string"
        ? sessionSnapshot.market
        : undefined,
    );

    const referrerPageType = lastPageTypeRef.current;
    lastTrackedRef.current = pathname;

    trackPageView(
      null,
      buildPageViewArgs(pathname, isAuthed, referrerPageType),
    );
    lastPageTypeRef.current = getMobilePageType(pathname);
  }, [pathname, isAuthed, ready, consent.product_analytics]);

  return null;
}
