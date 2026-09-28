import type { AnalyticsDestinationAdapter } from "../adapters";
import type { PostHogClientSurface } from "../posthogContract";

export function createPostHogAdapter(
  client: PostHogClientSurface,
): AnalyticsDestinationAdapter {
  return {
    name: "PH",
    track: (event: string, properties: Record<string, unknown>) => {
      if (typeof client.capture === "function") {
        client.capture(
          event,
          properties as Record<string, string | number | boolean | null>,
        );
      }
    },
    captureException: (error: unknown, context?: Record<string, unknown>) => {
      if (typeof client.captureException === "function") {
        client.captureException(
          error,
          context as
            | Record<string, string | number | boolean | null>
            | undefined,
        );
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
    flush: () =>
      typeof client.flush === "function" ? client.flush() : undefined,
  };
}
