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

  it("restores Google linking on iOS now that Sign in with Apple ships", () => {
    // Withdrawn between the 2026-08-13 rejection and the Apple sign-in release,
    // because the app offered Google with no equivalent option and a reviewer
    // finding "Link Google account" could argue Guideline 4.8 still applied. With
    // Apple present at sign-in the rule is satisfied, so the iOS client id gates
    // this again rather than the platform.
    expect(
      resolveSocialLinkProviderSupport("google", {
        ...backend,
        platform: "ios",
      }),
    ).toBe(true);
    expect(
      resolveSocialLinkProviderSupport("google", {
        ...backend,
        googleIosClientId: "",
        platform: "ios",
      }),
    ).toBe(false);
  });

  it("supports configured native Facebook (Android SDK, iOS Limited Login) without advertising web-only providers", () => {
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
    ).toBe(true);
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
