import type { AnalyticsDestinationAdapter } from "../adapters";

/**
 * Client GA4 adapter — hollowed (Q6). Do not expand GA/Ads routing in this PR.
 * Server GA Measurement Protocol remains for a later delete. EVENT_ROUTING_POLICY
 * still lists GA destinations; the bus will not deliver them without an adapter.
 */
export function createGA4Adapter(
  _gaMeasurementId?: string,
): AnalyticsDestinationAdapter {
  return {
    name: "GA",
    track: () => {
      // no-op — client GA destination retired pending marketing_analytics decision
    },
    identify: () => {
      // no-op
    },
    reset: () => {
      // no-op
    },
  };
}
