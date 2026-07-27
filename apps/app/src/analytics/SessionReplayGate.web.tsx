import { usePathname } from "expo-router";
import posthog from "posthog-js";
import { useEffect } from "react";

import { getOrCreateSessionId } from "@mobile/analytics/bus";
import { shouldRecordSessionReplay } from "@mobile/analytics/sessionReplayPolicy";
import { useConsentStore } from "@mobile/pdpa/consentStore";

/**
 * Web-only: start/stop posthog-js session recording from consent + route +
 * sample. Init keeps `disable_session_recording: true`; this gate is the only
 * path that turns recording on.
 *
 * Path comes from expo-router `usePathname()` — never the browser location API —
 * so a client navigation into `/withdraw` stops recording before a laggy URL
 * update can leak a frame.
 */
export function SessionReplayGate() {
  const pathname = usePathname();
  const { consent } = useConsentStore();

  useEffect(() => {
    const should = shouldRecordSessionReplay({
      sessionReplayConsent: consent.session_replay === true,
      pathname: pathname ?? "",
      sessionId: getOrCreateSessionId(),
    });

    try {
      if (should) {
        posthog.startSessionRecording();
      } else {
        posthog.stopSessionRecording();
      }
    } catch (error) {
      console.warn("[analytics] Session replay gate failed", error);
    }
  }, [pathname, consent.session_replay]);

  return null;
}
