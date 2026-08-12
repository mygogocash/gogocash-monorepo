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

  it("supports configured native Google/Android Facebook without advertising web-only providers", () => {
    expect(
      resolveSocialLinkProviderSupport("google", {
        ...backend,
        platform: "ios",
      }),
    ).toBe(true);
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
