import { Platform } from "react-native";

import type { AnalyticsDestinationAdapter } from "../adapters";
import { redactChatLinkParams } from "../redactChatLinkParams";
import { GTAG_PRIVACY_CONFIG, gtagPageFields } from "./gtagLoader";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    dataLayer?: unknown[];
  }
}

function canUseGtag(): boolean {
  return (
    Platform.OS === "web" &&
    typeof window !== "undefined" &&
    typeof window.gtag === "function"
  );
}

/**
 * Client GA4 adapter — web only. Bus still gates "GA" behind
 * `marketing_analytics`; AppProviders loads gtag before registering this.
 */
export function createGA4Adapter(
  gaMeasurementId?: string,
): AnalyticsDestinationAdapter {
  const measurementId = gaMeasurementId?.trim() ?? "";

  return {
    name: "GA",
    track: (event: string, properties: Record<string, unknown>) => {
      if (!canUseGtag()) return;
      // Name the page ourselves (chat-link params removed) instead of letting
      // gtag.js read the address; the same scrub covers any URL-shaped value.
      const page = gtagPageFields();
      // `set` also covers gtag.js's own hits that read it (scroll, engagement).
      // Enhanced measurement's history-change page views read the address bar
      // themselves, so the GA4 property must turn off "Page changes based on
      // browser history events" and redact URL query parameters (#5031).
      if (Object.keys(page).length > 0) window.gtag!("set", page);
      const params = redactChatLinkParams({ properties: { ...properties, ...page } });
      window.gtag!("event", event, params?.properties ?? {});
    },
    identify: (distinctId: string) => {
      if (!canUseGtag() || !measurementId) return;
      window.gtag!("config", measurementId, {
        ...GTAG_PRIVACY_CONFIG,
        user_id: distinctId,
      });
    },
    reset: () => {
      if (!canUseGtag() || !measurementId) return;
      window.gtag!("config", measurementId, {
        ...GTAG_PRIVACY_CONFIG,
        user_id: null,
      });
    },
  };
}
