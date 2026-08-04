import { describe, expect, it } from "vitest";
import {
  CONSENT_PURPOSES,
  LEGACY_PURPOSE_CODE_MAP,
  LEGITIMATE_INTEREST_EVENTS,
  normalizeConsentPurpose,
  purposeCodeAliases,
} from "../consent";

describe("normalizeConsentPurpose", () => {
  it("returns canonical purposes unchanged", () => {
    for (const purpose of CONSENT_PURPOSES) {
      expect(normalizeConsentPurpose(purpose)).toBe(purpose);
    }
  });

  it("maps legacy banner/API codes onto ConsentPurpose", () => {
    expect(normalizeConsentPurpose("CASHBACK_TRACKING")).toBe("essential");
    expect(normalizeConsentPurpose("ANALYTICS_TRACKING")).toBe(
      "product_analytics",
    );
    expect(normalizeConsentPurpose("MARKETING_ANALYTICS")).toBe(
      "marketing_analytics",
    );
  });

  it("trims whitespace before normalizing", () => {
    expect(normalizeConsentPurpose("  product_analytics  ")).toBe(
      "product_analytics",
    );
    expect(normalizeConsentPurpose("  ANALYTICS_TRACKING  ")).toBe(
      "product_analytics",
    );
  });

  it("returns null for unknown or empty codes", () => {
    expect(normalizeConsentPurpose("")).toBeNull();
    expect(normalizeConsentPurpose("   ")).toBeNull();
    expect(normalizeConsentPurpose("TRACKING_EVERYTHING")).toBeNull();
  });

  it("exposes the documented legacy map entries", () => {
    expect(LEGACY_PURPOSE_CODE_MAP).toEqual({
      CASHBACK_TRACKING: "essential",
      ANALYTICS_TRACKING: "product_analytics",
      MARKETING_ANALYTICS: "marketing_analytics",
    });
  });
});

describe("purposeCodeAliases", () => {
  it("includes the canonical code and every legacy alias", () => {
    expect(purposeCodeAliases("essential")).toEqual(
      expect.arrayContaining(["essential", "CASHBACK_TRACKING"]),
    );
    expect(purposeCodeAliases("product_analytics")).toEqual(
      expect.arrayContaining(["product_analytics", "ANALYTICS_TRACKING"]),
    );
    expect(purposeCodeAliases("marketing_analytics")).toEqual(
      expect.arrayContaining(["marketing_analytics", "MARKETING_ANALYTICS"]),
    );
    expect(purposeCodeAliases("session_replay")).toEqual(["session_replay"]);
  });
});

describe("LEGITIMATE_INTEREST_EVENTS", () => {
  it("covers security, consent audit, data-rights, and integrity events", () => {
    const expected = [
      "login_failed",
      "consent_banner_shown",
      "consent_granted",
      "consent_denied",
      "consent_revoked",
      "data_export_requested",
      "data_deletion_requested",
      "conversion_orphaned",
      "involve_xtra_sync",
      // #1465 — the consent-gate suppression counter. Exempt by NECESSITY
      // rather than by category: it is emitted when the gate denies something,
      // so if the gate could deny it in turn, that denial would emit another
      // one and recurse. It carries no member identity — only which event,
      // which destination, and why.
      "analytics_consent_suppressed",
    ];
    expect([...LEGITIMATE_INTEREST_EVENTS].sort()).toEqual(expected.sort());
  });
});
