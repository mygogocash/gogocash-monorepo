import type { AnalyticsDestinationAdapter } from "../adapters";
import type { PostHogClientSurface } from "../posthogContract";

/**
 * PostHog Web Analytics and scroll depth read only `$pageview`. Web sends the
 * typed bus `page_view` under that name so web keeps exactly one pageview
 * event; vendor `capture_pageview` stays off. Native keeps `page_view`.
 */
export const WEB_POSTHOG_EVENT_NAMES: Readonly<Record<string, string>> = {
  page_view: "$pageview",
};

export function createPostHogAdapter(
  client: PostHogClientSurface,
  options?: { eventNames?: Readonly<Record<string, string>> },
): AnalyticsDestinationAdapter {
  const eventNames = options?.eventNames;
  return {
    name: "PH",
    track: (event: string, properties: Record<string, unknown>) => {
      if (typeof client.capture === "function") {
        client.capture(
          eventNames?.[event] ?? event,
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
  };
}
