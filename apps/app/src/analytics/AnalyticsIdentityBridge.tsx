import { useEffect, useRef } from "react";

import { identifyUser, resetIdentity, type AppLocale } from "@mobile/analytics/events";
import { resolveIdentityDecision } from "@mobile/analytics/identitySync";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { useLocale } from "@mobile/i18n/LocaleProvider";
import { useConsentStore } from "@mobile/pdpa/consentStore";

// Render-null session->identity bridge. The server sets PostHog distinct_id =
// Mongo user._id, but the client (anonymous device) never called identify, so
// client and server events landed on SEPARATE persons. This mounts once inside
// AppProviders (next to RouteAnalyticsTracker, so it has PostHog + LocaleProvider
// in scope) and, when a session becomes authenticated, calls identify with the
// backend user._id (the same id the server uses) so the two persons stitch. On
// sign-out it resets the identity. A direct account replacement is stricter:
// reset A before identifying B so vendor SDK state cannot cross the boundary.
//
// Person props are PDPA-safe only (region/locale/login_state/platform/auth_flow) —
// no email/phone/name — matching the web PostHogAuthSync payload but platform:
// "mobile". Goes through the bus identifyClientUser path (D2); adapters no-op
// when none are registered (keyless dev).
export function AnalyticsIdentityBridge() {
  const session = useMobileSessionSnapshot();
  const { locale } = useLocale();
  const { consent } = useConsentStore();
  // The last id we identified; lets us identify once per authenticated session
  // (not on every session-object edit like an avatar merge) and reset on logout.
  const lastIdentifiedUserIdRef = useRef<string | null>(null);
  // Watch product_analytics false→true so granting consent while the user sits
  // still can re-identify (the id latch would otherwise hold against the no-op
  // client that swallowed the first attempt).
  const prevProductAnalyticsRef = useRef(consent.product_analytics);

  useEffect(() => {
    const prevGranted = prevProductAnalyticsRef.current;
    prevProductAnalyticsRef.current = consent.product_analytics;
    if (!prevGranted && consent.product_analytics) {
      lastIdentifiedUserIdRef.current = null;
    }

    const decision = resolveIdentityDecision({
      lastIdentifiedUserId: lastIdentifiedUserIdRef.current,
      session,
    });

    if (
      decision.kind === "identify" ||
      decision.kind === "reset_then_identify"
    ) {
      if (decision.kind === "reset_then_identify") {
        lastIdentifiedUserIdRef.current = null;
        resetIdentity(null);
      }

      lastIdentifiedUserIdRef.current = decision.userId;
      identifyUser(null, decision.userId, {
        region: typeof session?.region === "string" ? session.region : undefined,
        locale: locale as AppLocale,
        authFlow: decision.authFlow,
      });
      return;
    }

    if (decision.kind === "reset") {
      lastIdentifiedUserIdRef.current = null;
      resetIdentity(null);
    }
  }, [session, locale, consent.product_analytics]);

  return null;
}
