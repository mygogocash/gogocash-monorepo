import { describe, expect, it } from "vitest";

import {
  buildSignInBreakoutUrl,
  shouldFinishSignInInExternalBrowser,
} from "@mobile/auth/authExternalBrowser";

const LINE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Line/14.2.0";
const SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1";
const INSTAGRAM_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Instagram 300.0";

describe("shouldFinishSignInInExternalBrowser", () => {
  /**
   * Founder decision 2026-08-31: stay inside LINE when the method works there,
   * jump to Safari only when it cannot. Google, Apple and Facebook all run
   * through Firebase popup/redirect, which embedded webviews refuse.
   */
  it.each(["google", "apple", "facebook"] as const)(
    "given LINE's browser and %s > then jump",
    (provider) => {
      expect(
        shouldFinishSignInInExternalBrowser({ provider, userAgent: LINE_UA }),
      ).toBe(true);
    },
  );

  it.each(["phone", "email", "line"] as const)(
    "given LINE's browser and %s > then stay",
    (provider) => {
      expect(
        shouldFinishSignInInExternalBrowser({ provider, userAgent: LINE_UA }),
      ).toBe(false);
    },
  );

  it("given ordinary Safari > then stay, whatever the provider", () => {
    expect(
      shouldFinishSignInInExternalBrowser({
        provider: "google",
        userAgent: SAFARI_UA,
      }),
    ).toBe(false);
  });

  it("given another in-app browser > then jump too", () => {
    // Instagram/Facebook/TikTok webviews refuse the same popups LINE does.
    expect(
      shouldFinishSignInInExternalBrowser({
        provider: "google",
        userAgent: INSTAGRAM_UA,
      }),
    ).toBe(true);
  });

  it("given no user agent > then stay rather than bounce a browser we cannot read", () => {
    expect(
      shouldFinishSignInInExternalBrowser({ provider: "google", userAgent: "" }),
    ).toBe(false);
  });
});

describe("buildSignInBreakoutUrl", () => {
  /**
   * Safari is a DIFFERENT browser with its own storage, so the pending invite
   * held in LINE's localStorage does not travel with the member. Unless the code
   * rides on the URL, jumping out to finish sign-in silently drops the referral
   * — the exact failure this whole change set exists to remove.
   */
  it("given a pending referral > then carries it so the invite survives the jump", () => {
    const url = buildSignInBreakoutUrl({
      href: "https://app.gogocash.co/login?foo=bar",
      referralId: "K7M2QX",
    });
    expect(url).toBe("https://app.gogocash.co/login?ref=K7M2QX");
  });

  it("given a 24-hex referrer id > then uses the referral_id form", () => {
    const url = buildSignInBreakoutUrl({
      href: "https://app.gogocash.co/login",
      referralId: "64b7f2c1a2d4e5f6a7b8c9d0",
    });
    expect(url).toBe(
      "https://app.gogocash.co/login?referral_id=64b7f2c1a2d4e5f6a7b8c9d0",
    );
  });

  it("given no referral > then a plain sign-in url", () => {
    expect(
      buildSignInBreakoutUrl({ href: "https://app.gogocash.co/login" }),
    ).toBe("https://app.gogocash.co/login");
  });

  it("given a junk referral > then refuses to put it on the url", () => {
    expect(
      buildSignInBreakoutUrl({
        href: "https://app.gogocash.co/login",
        referralId: "not-a-code",
      }),
    ).toBe("https://app.gogocash.co/login");
  });

  it("given a non-http href > then returns null rather than opening it", () => {
    expect(
      buildSignInBreakoutUrl({ href: "javascript:alert(1)" }),
    ).toBeNull();
  });
});
