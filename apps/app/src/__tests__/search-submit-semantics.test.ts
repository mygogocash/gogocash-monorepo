import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      version: "1.0.0",
      ios: { buildNumber: "1" },
      android: { versionCode: 1 },
    },
  },
}));

import {
  ANALYTICS_EVENTS,
  trackSearchSubmitted,
} from "@mobile/analytics/events";
import {
  _resetAnalyticsAmbientForTesting,
  registerAnalyticsAdapter,
  unregisterAnalyticsAdapter,
} from "@mobile/analytics/bus";
import {
  writeGranularConsent,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";

function makeAdapter() {
  const capture = vi.fn();
  registerAnalyticsAdapter({
    name: "PH",
    track: (event, props) => {
      capture(event, props);
    },
  });
  return { capture };
}

/**
 * UX-06-AC01 — explicit submission and results-resolved are one meaning per
 * event. `search_submit` fires when results resolve; the explicit user action
 * gets its own signal so a refresh can never masquerade as a submission.
 */
describe("search submission semantics (UX-06-AC01/AC05)", () => {
  beforeEach(async () => {
    _resetConsentCacheForTesting();
    _resetAnalyticsAmbientForTesting();
    unregisterAnalyticsAdapter("PH");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ recorded: true }), { status: 200 }),
      ),
    );
    await writeGranularConsent({ product_analytics: true });
  });

  it("emits an explicit-submission signal distinct from results-resolved", () => {
    const { capture } = makeAdapter();
    trackSearchSubmitted(null, {
      source: "mobile_search",
      queryLength: 6,
    });
    expect(capture).toHaveBeenCalledTimes(1);
    const [event, props] = capture.mock.calls[0] as [string, Record<string, unknown>];
    expect(event).toBe(ANALYTICS_EVENTS.searchSubmitted);
    expect(event).not.toBe(ANALYTICS_EVENTS.searchSubmit);
    expect(props.source_section).toBe("mobile_search");
    expect(props.query_length_band).toBe("6-10");
  });

  it("never carries the raw query string (AC05)", () => {
    const { capture } = makeAdapter();
    trackSearchSubmitted(null, { source: "mobile_search", queryLength: 6 });
    const serialized = JSON.stringify(capture.mock.calls[0][1]);
    expect(serialized).not.toContain("Shopee");
    expect(serialized).not.toContain("ช้อปปี้");
  });
});
