import { beforeEach, describe, expect, it, vi } from "vitest";

// The API already parses `X-PostHog-Distinct-Id` / `X-PostHog-Anonymous-Id`
// (apps/api/src/analytics/analytics-context.ts) and CORS already allows them —
// nothing populated them, so pre-login server events landed on a different
// person than the device's own anonymous events and the signup funnel was
// severed at the anonymous->identified boundary.
//
// The headers are consent-gated: emitting an analytics identifier for someone
// who declined product_analytics would create exactly the tracking trail the
// decline was meant to prevent.

vi.mock("@mobile/pdpa/cookieConsentStorage", () => ({
  readAnalyticsConsentGrantedSync: () => mockConsentGranted,
}));

let mockConsentGranted = true;

const {
  analyticsIdentityHeaders,
  setAnalyticsDistinctIdProvider,
  _resetAnalyticsIdentityProviderForTesting,
} = await import("@mobile/analytics/identityHeaders");

describe("analyticsIdentityHeaders", () => {
  beforeEach(() => {
    mockConsentGranted = true;
    _resetAnalyticsIdentityProviderForTesting();
  });

  it("given no registered provider > then no headers are produced", () => {
    expect(analyticsIdentityHeaders()).toEqual({});
  });

  it("given a provider and granted consent > then both identity headers are sent", () => {
    setAnalyticsDistinctIdProvider(() => "0199fa66-anon-device");

    expect(analyticsIdentityHeaders()).toEqual({
      "X-PostHog-Distinct-Id": "0199fa66-anon-device",
      "X-PostHog-Anonymous-Id": "0199fa66-anon-device",
    });
  });

  it("given consent was declined > then nothing is sent even with a provider", () => {
    setAnalyticsDistinctIdProvider(() => "0199fa66-anon-device");
    mockConsentGranted = false;

    expect(analyticsIdentityHeaders()).toEqual({});
  });

  it("given the provider returns nothing > then no headers are produced", () => {
    setAnalyticsDistinctIdProvider(() => undefined);
    expect(analyticsIdentityHeaders()).toEqual({});
  });

  it("given the provider throws > then it fails closed instead of breaking the request", () => {
    setAnalyticsDistinctIdProvider(() => {
      throw new Error("SDK torn down mid-request");
    });

    expect(() => analyticsIdentityHeaders()).not.toThrow();
    expect(analyticsIdentityHeaders()).toEqual({});
  });

  it("given the provider is cleared on teardown > then headers stop immediately", () => {
    setAnalyticsDistinctIdProvider(() => "0199fa66-anon-device");
    setAnalyticsDistinctIdProvider(null);

    expect(analyticsIdentityHeaders()).toEqual({});
  });
});
