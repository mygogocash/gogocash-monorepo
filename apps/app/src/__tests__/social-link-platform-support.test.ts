import { describe, expect, it } from "vitest";

import { resolveSocialLinkProviderSupport } from "@mobile/account/socialLinkPlatformSupport";

describe("Profile social-link platform support", () => {
  const backend = {
    accountDataSource: "backend" as const,
    googleIosClientId: "google-ios-client",
    googleWebClientId: "google-client",
    nativeFacebookConfigured: true,
  };

  it("supports every configured provider on web", () => {
    for (const provider of [
      "google",
      "facebook",
      "line",
      "telegram",
    ] as const) {
      expect(
        resolveSocialLinkProviderSupport(provider, {
          ...backend,
          platform: "web",
        }),
      ).toBe(true);
    }
  });

  it("withdraws Google linking on iOS while Guideline 4.8 is unanswered", () => {
    // App Review rejected the build on 2026-08-13 under 4.8. Sign-in dropped
    // every third-party provider on iOS (api/backendIntegrationScope.ts), so
    // Profile must not keep offering "Link Google account" — a reviewer who
    // finds it can argue the app still uses a third-party login service. Fully
    // configured client ids are passed here on purpose: no environment may put
    // the row back before Sign in with Apple ships.
    expect(
      resolveSocialLinkProviderSupport("google", {
        ...backend,
        platform: "ios",
      }),
    ).toBe(false);
    expect(
      resolveSocialLinkProviderSupport("google", {
        ...backend,
        platform: "android",
      }),
    ).toBe(true);
  });

  it("supports configured Android Facebook without advertising web-only providers", () => {
    expect(
      resolveSocialLinkProviderSupport("facebook", {
        ...backend,
        platform: "android",
      }),
    ).toBe(true);
    expect(
      resolveSocialLinkProviderSupport("facebook", {
        ...backend,
        platform: "ios",
      }),
    ).toBe(false);
    expect(
      resolveSocialLinkProviderSupport("line", {
        ...backend,
        platform: "ios",
      }),
    ).toBe(false);
    expect(
      resolveSocialLinkProviderSupport("telegram", {
        ...backend,
        platform: "android",
      }),
    ).toBe(false);
  });

  it("fails closed when a native provider or backend is not configured", () => {
    expect(
      resolveSocialLinkProviderSupport("google", {
        ...backend,
        googleIosClientId: "",
        platform: "ios",
      }),
    ).toBe(false);
    expect(
      resolveSocialLinkProviderSupport("google", {
        ...backend,
        googleWebClientId: "",
        platform: "ios",
      }),
    ).toBe(false);
    expect(
      resolveSocialLinkProviderSupport("facebook", {
        ...backend,
        nativeFacebookConfigured: false,
        platform: "android",
      }),
    ).toBe(false);
    expect(
      resolveSocialLinkProviderSupport("google", {
        ...backend,
        accountDataSource: "fixtures",
        platform: "web",
      }),
    ).toBe(false);
  });
});
