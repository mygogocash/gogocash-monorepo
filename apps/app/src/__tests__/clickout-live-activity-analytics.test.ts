import { projectEventPayload } from "@gogocash/analytics-schema";
import { describe, expect, it } from "vitest";

/**
 * Payload-projection contract for the Live Activity events.
 *
 * Two distinct failures are guarded here, and they run in OPPOSITE directions:
 *
 *  1. A key present in the emitter but MISSING from `EVENT_PAYLOAD_KEYS`
 *     (project.ts) is dropped, so the event lands without that property.
 *  2. A whole event MISSING from `EVENT_PAYLOAD_KEYS` is the dangerous case,
 *     and it is not a data-loss bug — it is the reverse. `projectEventPayload`
 *     reads `EVENT_PAYLOAD_KEYS[event]`, and a falsy result becomes
 *     `allowedKeySet = null`, which means UNCONSTRAINED: every property passes
 *     through unfiltered, and the event loses its allowlist. Only
 *     `FORBIDDEN_PII_KEYS` still applies.
 *
 * So a round-trip retention assertion alone proves nothing about (2) — it
 * passes whether the allowlist exists or not. The "unknown key" assertions
 * below are what actually pin the allowlist into place.
 */
const PROJECT = { side: "client" } as const;

describe("live activity analytics > payload keys survive projection", () => {
  it("given live_activity_started > then every property is retained", () => {
    const projected = projectEventPayload(
      "live_activity_started",
      {
        brand_id: "shopee-th",
        open_method: "external",
        tracking_days: 30,
        locale: "th",
      },
      PROJECT,
    );
    expect(projected).not.toBeNull();
    expect(projected).toMatchObject({
      brand_id: "shopee-th",
      open_method: "external",
      tracking_days: 30,
      locale: "th",
    });
  });

  it("given live_activity_ended > then the end reason is retained", () => {
    const projected = projectEventPayload(
      "live_activity_ended",
      { brand_id: "shopee-th", end_reason: "app_foregrounded" },
      PROJECT,
    );
    expect(projected).toMatchObject({
      brand_id: "shopee-th",
      end_reason: "app_foregrounded",
    });
  });

  it("given live_activity_blocked > then the blocked reason is retained", () => {
    const projected = projectEventPayload(
      "live_activity_blocked",
      { brand_id: "shopee-th", blocked_reason: "feature_disabled" },
      PROJECT,
    );
    expect(projected).toMatchObject({
      brand_id: "shopee-th",
      blocked_reason: "feature_disabled",
    });
  });
});

describe("live activity analytics > the allowlist actually exists", () => {
  it.each([
    "live_activity_started",
    "live_activity_ended",
    "live_activity_blocked",
  ] as const)(
    "given %s carrying an undeclared key > then it is stripped, proving the event is in EVENT_PAYLOAD_KEYS",
    (event) => {
      // Delete the event's entry in project.ts and this goes red: with no
      // entry the allowlist is null, meaning unconstrained, and the junk key
      // survives. A retention-only test cannot see that.
      const projected = projectEventPayload(
        event,
        { brand_id: "shopee-th", totally_undeclared_key: "leaked" },
        PROJECT,
      );
      expect(projected).not.toBeNull();
      expect(Object.keys(projected!)).not.toContain("totally_undeclared_key");
      expect(projected).toMatchObject({ brand_id: "shopee-th" });
    },
  );
});

describe("live activity analytics > privacy", () => {
  it.each([
    "live_activity_started",
    "live_activity_ended",
    "live_activity_blocked",
  ] as const)(
    "given %s carrying a destination URL > then the URL never survives projection",
    (event) => {
      // A Lock Screen card is not a reason to widen collection. The merchant
      // URL is the customer's shopping destination and stays out.
      const projected = projectEventPayload(
        event,
        {
          brand_id: "shopee-th",
          destination_url: "https://shopee.co.th/product/123",
          deeplink: "https://track.example/abc",
        },
        PROJECT,
      );
      expect(JSON.stringify(projected)).not.toContain("http");
      expect(JSON.stringify(projected)).not.toContain("shopee.co.th");
    },
  );
});

describe("live activity analytics > routed away from the money funnel", () => {
  it.each([
    "live_activity_started",
    "live_activity_ended",
    "live_activity_blocked",
  ] as const)(
    "given %s > then it is a client event that projects on the client side",
    (event) => {
      // A source:"server" event would be refused here; these are client-owned.
      expect(
        projectEventPayload(event, { brand_id: "x" }, PROJECT),
      ).not.toBeNull();
    },
  );
});
