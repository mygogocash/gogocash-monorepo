import type { PostHog } from "posthog-react-native";
import type { AnalyticsDestinationAdapter } from "../adapters";

export function createPostHogAdapter(client: PostHog): AnalyticsDestinationAdapter {
  return {
    name: "PH",
    track: (event: string, properties: Record<string, unknown>) => {
      if (typeof client.capture === "function") {
        client.capture(event, properties as Record<string, string | number | boolean | null>);
      }
    },
    identify: (distinctId: string, traits?: Record<string, unknown>) => {
      if (typeof client.identify === "function") {
        client.identify(
          distinctId,
          traits as Record<string, string | number | boolean | null> | undefined,
        );
      }
    },
    reset: () => {
      if (typeof client.reset === "function") {
        client.reset();
      }
    },
  };
}
