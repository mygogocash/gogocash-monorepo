import { usePathname } from "expo-router";
import { useEffect, useRef, useState } from "react";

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

/**
 * How long the first page_view will wait for an authed member's market.
 *
 * Bounded deliberately. `useMobileSessionSnapshot` has no catch around its
 * `getSession()` read, so a secure-store throw or a sandboxed `localStorage`
 * leaves the snapshot null for the whole process. A page_view that never fires
 * is a worse outcome than one missing a dimension, so the wait always ends.
 */
const MARKET_RESOLUTION_GRACE_MS = 1_500;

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
  // State, not a ref: the tracking effect below has to re-run when the grace
  // window closes, otherwise a snapshot that never resolves would silently
  // swallow every page_view for the session.
  const [marketWaitElapsed, setMarketWaitElapsed] = useState(false);

  // Anchored to `ready`, not to mount. A native cold start can take longer than
  // the grace window just to resolve the auth guard; a mount-anchored timer
  // would already have expired by then, so the wait it exists to provide would
  // be over before the snapshot was ever given a chance to land.
  useEffect(() => {
    if (!ready) return;
    const timer = setTimeout(
      () => setMarketWaitElapsed(true),
      MARKET_RESOLUTION_GRACE_MS,
    );
    return () => clearTimeout(timer);
  }, [ready]);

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

    // `setAnalyticsMarket` already runs before the event — the ordering was
    // never the bug. The bug is that `useMobileSessionSnapshot` resolves on its
    // OWN async session read, independent of the auth guard, and on web the
    // guard is synchronous: `ready` is true on the very first render while the
    // snapshot is still null. Firing here latched a landing page_view with the
    // market dimension absent, and the path latch below then held, so no later
    // render could ever correct it. An authed member always has a session, so a
    // null snapshot means "not read yet", never "no market" — wait for it.
    // Guests have nothing to wait for and are never held.
    if (isAuthed && sessionSnapshot === null && !marketWaitElapsed) {
      return;
    }

    // Above the dedupe latch on purpose: a session write that lands after this
    // path already fired must still refresh ambient context for every event
    // that follows, not just for the next navigation.
    setAnalyticsLoginState(isAuthed ? "authenticated" : "guest");
    setAnalyticsMarket(
      typeof sessionSnapshot?.market === "string"
        ? sessionSnapshot.market
        : undefined,
    );

    if (!shouldTrackPageView(lastTrackedRef.current, pathname)) {
      return;
    }

    const referrerPageType = lastPageTypeRef.current;
    lastTrackedRef.current = pathname;

    trackPageView(
      null,
      buildPageViewArgs(pathname, isAuthed, referrerPageType),
    );
    lastPageTypeRef.current = getMobilePageType(pathname);
    // `sessionSnapshot` belongs here: it was read inside the effect but omitted,
    // so the effect never re-ran when the async session read landed and the
    // market could not reach the first page_view. `marketWaitElapsed` is what
    // ends the wait when that read never lands at all.
  }, [
    pathname,
    isAuthed,
    ready,
    consent.product_analytics,
    sessionSnapshot,
    marketWaitElapsed,
  ]);

  return null;
}
