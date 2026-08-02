import { Platform } from "react-native";

import type { AnalyticsDestinationAdapter } from "../adapters";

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
      window.gtag!("event", event, properties);
    },
    identify: (distinctId: string) => {
      if (!canUseGtag() || !measurementId) return;
      window.gtag!("config", measurementId, {
        send_page_view: false,
        user_id: distinctId,
      });
    },
    reset: () => {
      if (!canUseGtag() || !measurementId) return;
      window.gtag!("config", measurementId, {
        send_page_view: false,
        user_id: null,
      });
    },
  };
}
