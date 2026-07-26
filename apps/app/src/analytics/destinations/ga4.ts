import { Platform } from "react-native";
import type { AnalyticsDestinationAdapter } from "../adapters";

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
    dataLayer?: unknown[];
  }
}

export function createGA4Adapter(gaMeasurementId?: string): AnalyticsDestinationAdapter {
  return {
    name: "GA",
    track: (event: string, properties: Record<string, unknown>) => {
      if (Platform.OS === "web" && typeof window !== "undefined" && typeof window.gtag === "function") {
        window.gtag("event", event, properties);
      }
    },
    identify: (distinctId: string) => {
      if (Platform.OS === "web" && typeof window !== "undefined" && typeof window.gtag === "function") {
        window.gtag("config", gaMeasurementId || "", {
          user_id: distinctId,
        });
      }
    },
    reset: () => {
      if (Platform.OS === "web" && typeof window !== "undefined" && typeof window.gtag === "function") {
        window.gtag("config", gaMeasurementId || "", {
          user_id: null,
        });
      }
    },
  };
}
