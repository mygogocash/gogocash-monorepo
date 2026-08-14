import { describe, expect, it } from "vitest";

import {
  MOBILE_BACKEND_EXCLUDED_API_PREFIXES,
  MOBILE_BACKEND_EXCLUDED_INTEGRATIONS,
  resolveAuthSocialProviders,
  resolvePayoutMethodTabs,
} from "@mobile/api/backendIntegrationScope";
import { webAuthPage } from "@mobile/design/webDesignParity";

describe("backendIntegrationScope", () => {
  it("lists Crossmint and on-chain Web3 as out of scope for mobile backend", () => {
    expect(MOBILE_BACKEND_EXCLUDED_INTEGRATIONS).toEqual(
      expect.arrayContaining(["crossmint-auth", "web3-on-chain-withdraw"]),
    );
    expect(MOBILE_BACKEND_EXCLUDED_INTEGRATIONS).not.toContain("minipay-siwe");
    expect(MOBILE_BACKEND_EXCLUDED_API_PREFIXES).toEqual(["/auth/sign-in"]);
  });

  it("resolveAuthSocialProviders > backend web > keeps Google, LINE, Facebook, Telegram", () => {
    // Founder (2026-07-12): Apple, X, Microsoft disabled for launch; Wallet has no backend.
    // Facebook + Telegram RE-ENABLED 2026-07-22 (founder) — both sign-in seams were already
    // built (Facebook: Firebase FacebookAuthProvider; Telegram: /auth/log-in/telegram +
    // Login Widget). Order follows webAuthPage.socialProviders.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        platform: "web",
      }).map((p) => p.id),
    ).toEqual(["facebook", "google", "line", "telegram"]);
  });

  it("resolveAuthSocialProviders > backend iOS > offers Apple first, then Google", () => {
    // App Review Guideline 4.8 (rejection 2026-08-13, submission
    // 64251591-0394-46a3-a9d5-10d3111b83bd): offering a third-party login service
    // obliges an equivalent option, and Sign in with Apple is the one Apple names.
    //
    // Apple FIRST is the part worth pinning. The shared registry lists google at
    // index 1 and apple at index 4, so registry order would rank Google above the
    // option that satisfies the rule; 4.8 and the Sign in with Apple HIG both
    // expect the equivalent option to be at least as prominent.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: true,
        nativeFacebookEnabled: true,
        nativeGoogleEnabled: true,
        platform: "ios",
      }).map((p) => p.id),
    ).toEqual(["apple", "google"]);
  });

  it("resolveAuthSocialProviders > backend iOS > drops Google too when Apple is unavailable", () => {
    // The regression that would re-trigger 4.8, and the reason Apple is coupled
    // rather than merely ordered first: if the availability probe fails on a
    // device, Google must NOT be left standing alone. Falling back to phone plus
    // email is a worse screen and a shippable one; Google alone is a rejection.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: false,
        nativeGoogleEnabled: true,
        platform: "ios",
      }),
    ).toEqual([]);
  });

  it("resolveAuthSocialProviders > backend Android > never offers Apple", () => {
    // expo-apple-authentication has no Android implementation. The flag is passed
    // true on purpose: platform, not configuration, is the gate.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeAppleEnabled: true,
        nativeGoogleEnabled: true,
        platform: "android",
      }).map((p) => p.id),
    ).toEqual(["google"]);
  });

  it("resolveAuthSocialProviders > backend Android > keeps Google only, even when Facebook is configured", () => {
    // Guideline 4.8 is an App Store rule with no Play equivalent, so Android
    // keeps Google — removing it there would cost signups and buy nothing.
    // Founder (2026-08-13): mobile keeps phone + Google only. Facebook on
    // native failed with "[auth/unknown] Exception in HostFunction: Sign in
    // with Facebook is not supported via this method; the Facebook TOS dictate
    // that you must use the Facebook Android SDK", so the button is withdrawn
    // rather than left to fail. `nativeFacebookEnabled: true` is passed here on
    // purpose: no env configuration may put it back on a native surface.
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeFacebookEnabled: true,
        nativeGoogleEnabled: true,
        platform: "android",
      }).map((p) => p.id),
    ).toEqual(["google"]);
  });

  it("resolveAuthSocialProviders > backend native > omits unavailable SDK providers", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        nativeFacebookEnabled: false,
        nativeGoogleEnabled: false,
        platform: "android",
      }),
    ).toEqual([]);
  });

  it("resolveAuthSocialProviders > backend + MiniPay runtime > surfaces Connect Wallet", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "backend", {
        minipayRuntime: true,
        platform: "web",
      }).map((p) => p.id),
    ).toEqual(["facebook", "google", "line", "telegram", "wallet"]);
  });

  it("resolveAuthSocialProviders > fixtures > keeps Connect Wallet for parity UI", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "fixtures").map(
        (p) => p.id,
      ),
    ).toContain("wallet");
  });

  it("resolveAuthSocialProviders > native fixtures > keeps the full parity provider set", () => {
    expect(
      resolveAuthSocialProviders(webAuthPage.socialProviders, "fixtures", {
        nativeFacebookEnabled: false,
        nativeGoogleEnabled: false,
        platform: "android",
      }),
    ).toEqual(webAuthPage.socialProviders);
  });

  it("resolvePayoutMethodTabs > backend > omits crypto payout tab", () => {
    expect(resolvePayoutMethodTabs("backend")).toEqual(["promptpay", "bank"]);
  });

  it("resolvePayoutMethodTabs > backend + MiniPay runtime > keeps crypto tab", () => {
    expect(
      resolvePayoutMethodTabs("backend", { minipayRuntime: true }),
    ).toEqual(["promptpay", "bank", "crypto"]);
  });

  it("resolvePayoutMethodTabs > fixtures > keeps crypto tab", () => {
    expect(resolvePayoutMethodTabs("fixtures")).toEqual([
      "promptpay",
      "bank",
      "crypto",
    ]);
  });
});
