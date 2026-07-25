import type { PostHog } from "posthog-react-native";
import type { AnalyticsDestinationAdapter } from "../bus";

export function createPostHogAdapter(client: PostHog): AnalyticsDestinationAdapter {
  return {
    name: "PH",
    track: (event: string, properties: Record<string, unknown>) => {
      if (typeof client.capture === "function") {
        client.capture(event, properties);
      }
    },
    identify: (distinctId: string, traits?: Record<string, unknown>) => {
      if (typeof client.identify === "function") {
        client.identify(distinctId, traits);
      }
    },
    reset: () => {
      if (typeof client.reset === "function") {
        client.reset();
      }
    },
  };
}
