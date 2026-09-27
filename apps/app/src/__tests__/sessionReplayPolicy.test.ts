import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetReplaySamplingForcedOffForTesting,
  forceReplaySamplingOff,
  getEffectiveSessionReplaySampleRate,
  isSessionInReplaySample,
  isSessionReplayAllowedPath,
  isSessionReplayBlockedPath,
  SESSION_REPLAY_ALLOWLIST_PREFIXES,
  SESSION_REPLAY_SAMPLE_RATE,
  shouldRecordSessionReplay,
} from "@mobile/analytics/sessionReplayPolicy";

describe("sessionReplayPolicy > PH-4.1 deny-by-default allowlist", () => {
  it("exports the documented safe route-group prefixes", () => {
    expect([...SESSION_REPLAY_ALLOWLIST_PREFIXES]).toEqual([
      "/",
      "/discover",
      "/brand",
      "/category",
      "/shops",
      "/shop",
      "/quest",
      "/golink",
      "/privacy-notice",
      "/term-of-use",
      "/terms-of-service",
      "/language",
      "/gototrack",
    ]);
  });

  it.each([
    ["/"],
    ["/discover"],
    ["/brand"],
    ["/category"],
    ["/category/electronics"],
    ["/shops"],
    ["/shop/abc123"],
    ["/quest"],
    ["/quest/history"],
    ["/golink"],
    ["/privacy-notice"],
    ["/term-of-use"],
    ["/terms-of-service"],
    ["/language"],
    ["/gototrack"],
    ["/gototrack/settings"],
  ])("given allowlisted %s > then allows recording", (pathname) => {
    expect(isSessionReplayAllowedPath(pathname)).toBe(true);
    expect(isSessionReplayBlockedPath(pathname)).toBe(false);
  });

  it.each([
    ["/login"],
    ["/register"],
    ["/auth/callback"],
    ["/account-setup"],
    ["/profile"],
    ["/profile/info"],
    ["/profile/verify-phone"],
    ["/favorite"],
    ["/referral"],
    ["/wallet"],
    // In-app chat (plan §10.10): the Messages segment, the updates feed and
    // the support thread must never be recorded.
    ["/wallet?tab=messages"],
    ["/wallet/updates"],
    ["/wallet/updates?focus=6512a1b2c3d4e5f6a7b8c9d0"],
    ["/wallet/support"],
    ["/withdraw"],
    ["/withdraw/confirm"],
    ["/method"],
    ["/method/create"],
    ["/billing"],
    ["/subscription"],
    ["/pricing"],
    ["/membership"],
    ["/credit-score"],
    ["/missing-orders"],
    ["/age-verification"],
    ["/privacy-center"],
    ["/link-mycashback"],
    ["/commerce/checkout"],
    ["/support"],
  ])(
    "given denied route group %s (auth/account/wallet/billing/checkout/missing-order/withdrawal/KYC/phone-age/support) > then blocks recording",
    (pathname) => {
      expect(isSessionReplayBlockedPath(pathname)).toBe(true);
      expect(isSessionReplayAllowedPath(pathname)).toBe(false);
    },
  );

  it("given an unknown/new route not yet reviewed > then blocks by default (deny-by-default)", () => {
    expect(isSessionReplayBlockedPath("/some-brand-new-screen")).toBe(true);
    expect(isSessionReplayAllowedPath("/some-brand-new-screen")).toBe(false);
  });

  it("given an empty pathname > then is not allowed (fails closed)", () => {
    expect(isSessionReplayAllowedPath("")).toBe(false);
    expect(isSessionReplayBlockedPath("")).toBe(false);
  });
});

describe("sessionReplayPolicy > sampling", () => {
  afterEach(() => {
    _resetReplaySamplingForcedOffForTesting();
  });

  it("pauses replay at sample rate 0 by default (no env override in this test run)", () => {
    expect(SESSION_REPLAY_SAMPLE_RATE).toBe(0);
  });

  it("given the default sample rate > then never admits any session", () => {
    expect(isSessionInReplaySample("s_test_stable_session_abc")).toBe(false);
    expect(isSessionInReplaySample("s_sample_0")).toBe(false);
    expect(isSessionInReplaySample("s_sample_42")).toBe(false);
  });

  it("given sampleRate 0 > then never admits", () => {
    expect(isSessionInReplaySample("s_any", 0)).toBe(false);
  });

  it("given sampleRate 1 > then always admits", () => {
    expect(isSessionInReplaySample("s_any", 1)).toBe(true);
  });

  it("getEffectiveSessionReplaySampleRate mirrors the constant until forced off", () => {
    expect(getEffectiveSessionReplaySampleRate()).toBe(SESSION_REPLAY_SAMPLE_RATE);
  });

  it("forceReplaySamplingOff() forces the effective sample rate to 0 even if raised", () => {
    forceReplaySamplingOff();
    expect(getEffectiveSessionReplaySampleRate()).toBe(0);
    expect(isSessionInReplaySample("s_any", 1)).toBe(true); // explicit override still respected
    expect(isSessionInReplaySample("s_any")).toBe(false); // default now forced to 0
  });
});

describe("sessionReplayPolicy > env-based enablement clamp (PH-4.1 enablement)", () => {
  const ENV_KEY = "EXPO_PUBLIC_SESSION_REPLAY_SAMPLE_RATE";
  const originalValue = process.env[ENV_KEY];

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env[ENV_KEY];
    } else {
      process.env[ENV_KEY] = originalValue;
    }
    vi.resetModules();
  });

  it("given no env override > then defaults to 0", async () => {
    delete process.env[ENV_KEY];
    vi.resetModules();
    const mod = await import("@mobile/analytics/sessionReplayPolicy");
    expect(mod.SESSION_REPLAY_SAMPLE_RATE).toBe(0);
  });

  it("given an env value within range > then uses it verbatim", async () => {
    process.env[ENV_KEY] = "0.05";
    vi.resetModules();
    const mod = await import("@mobile/analytics/sessionReplayPolicy");
    expect(mod.SESSION_REPLAY_SAMPLE_RATE).toBe(0.05);
  });

  it("given an env value above the reviewed ceiling > then clamps to 0.1", async () => {
    process.env[ENV_KEY] = "0.5";
    vi.resetModules();
    const mod = await import("@mobile/analytics/sessionReplayPolicy");
    expect(mod.SESSION_REPLAY_SAMPLE_RATE).toBe(0.1);
  });

  it("given a negative or garbage env value > then clamps to 0", async () => {
    process.env[ENV_KEY] = "-3";
    vi.resetModules();
    let mod = await import("@mobile/analytics/sessionReplayPolicy");
    expect(mod.SESSION_REPLAY_SAMPLE_RATE).toBe(0);

    process.env[ENV_KEY] = "not-a-number";
    vi.resetModules();
    mod = await import("@mobile/analytics/sessionReplayPolicy");
    expect(mod.SESSION_REPLAY_SAMPLE_RATE).toBe(0);
  });
});

describe("sessionReplayPolicy > shouldRecordSessionReplay requires BOTH consents (PH-4.1)", () => {
  const anySessionId = "s_any_session";

  it("given consent + safe path > then still does not record while sample rate is paused", () => {
    expect(
      shouldRecordSessionReplay({
        productAnalyticsConsent: true,
        sessionReplayConsent: true,
        pathname: "/shops",
        sessionId: anySessionId,
      }),
    ).toBe(false);
  });

  it("given session_replay denied (product_analytics granted) > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        productAnalyticsConsent: true,
        sessionReplayConsent: false,
        pathname: "/shops",
        sessionId: anySessionId,
      }),
    ).toBe(false);
  });

  it("given product_analytics denied (session_replay granted) > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        productAnalyticsConsent: false,
        sessionReplayConsent: true,
        pathname: "/shops",
        sessionId: anySessionId,
      }),
    ).toBe(false);
  });

  it("given both consents denied > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        productAnalyticsConsent: false,
        sessionReplayConsent: false,
        pathname: "/shops",
        sessionId: anySessionId,
      }),
    ).toBe(false);
  });

  it("given a blocklisted (non-allowlisted) path > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        productAnalyticsConsent: true,
        sessionReplayConsent: true,
        pathname: "/withdraw",
        sessionId: anySessionId,
      }),
    ).toBe(false);
  });

  it("given an empty pathname > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        productAnalyticsConsent: true,
        sessionReplayConsent: true,
        pathname: "",
        sessionId: anySessionId,
      }),
    ).toBe(false);
  });
});

describe("sessionReplayPolicy > privacy-failure kill switch", () => {
  beforeEach(() => {
    _resetReplaySamplingForcedOffForTesting();
  });
  afterEach(() => {
    _resetReplaySamplingForcedOffForTesting();
  });

  it("given forceReplaySamplingOff was triggered > then shouldRecordSessionReplay never admits, even with sample rate 1", () => {
    forceReplaySamplingOff();
    expect(
      shouldRecordSessionReplay({
        productAnalyticsConsent: true,
        sessionReplayConsent: true,
        pathname: "/shops",
        sessionId: "s_would_have_sampled_in",
      }),
    ).toBe(false);
  });
});
