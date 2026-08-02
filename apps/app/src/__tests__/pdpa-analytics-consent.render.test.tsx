import { beforeEach, describe, expect, it } from "vitest";

import {
  readAnalyticsConsentGrantedSync,
  writeAnalyticsConsent,
} from "@mobile/pdpa/cookieConsentStorage";

// PDPA: analytics consent is stored SEPARATELY from banner dismissal, because
// declining also dismisses the banner — dismissal must never be read as
// "analytics allowed". Reads fail closed.
//
// Lives in the render (happy-dom) suite because the node env has no
// localStorage; there, writes no-op and reads stay false — still fail-closed,
// but it cannot verify the granted path.
describe("analytics consent storage", () => {
  beforeEach(() => {
    globalThis.localStorage?.clear?.();
  });

  it("readAnalyticsConsentGrantedSync > given nothing stored > then it fails closed", () => {
    expect(readAnalyticsConsentGrantedSync()).toBe(false);
  });

  it("writeAnalyticsConsent > given an accept > then consent reads back as granted", async () => {
    await writeAnalyticsConsent(true);
    expect(readAnalyticsConsentGrantedSync()).toBe(true);
  });

  it("writeAnalyticsConsent > given a decline > then consent stays false", async () => {
    await writeAnalyticsConsent(false);
    expect(readAnalyticsConsentGrantedSync()).toBe(false);
  });

  it("writeAnalyticsConsent > given accept then decline > then the decline wins", async () => {
    await writeAnalyticsConsent(true);
    await writeAnalyticsConsent(false);
    expect(readAnalyticsConsentGrantedSync()).toBe(false);
  });

  it("readAnalyticsConsentGrantedSync > given an unrelated stored value > then it fails closed", () => {
    globalThis.localStorage?.setItem("pdpa_analytics_consent_v1", "maybe");
    expect(readAnalyticsConsentGrantedSync()).toBe(false);
  });
});
