import { describe, expect, it, vi } from "vitest";

import {
  BROWSER_SOCIAL_PROVIDER_IDS,
  buildNativeAuthCallbackDeepLink,
  buildNativeSocialBrowserLoginUrl,
  isBrowserSocialProviderId,
  mintMobileAuthHandoff,
} from "@mobile/auth/nativeSocialBrowserHandoff";

describe("nativeSocialBrowserHandoff", () => {
  it("isBrowserSocialProviderId > given the four providers > then it accepts only those ids", () => {
    for (const id of BROWSER_SOCIAL_PROVIDER_IDS) {
      expect(isBrowserSocialProviderId(id)).toBe(true);
    }
    expect(isBrowserSocialProviderId("apple")).toBe(false);
    expect(isBrowserSocialProviderId("microsoft")).toBe(false);
  });

  it("buildNativeSocialBrowserLoginUrl > given staging frontend + google > then it builds the nativeReturn login URL", () => {
    expect(
      buildNativeSocialBrowserLoginUrl({
        frontendUrl: "https://app-staging.gogocash.co/",
        provider: "google",
        callbackUrl: "/wallet",
      }),
    ).toBe(
      "https://app-staging.gogocash.co/login?provider=google&nativeReturn=1&callbackUrl=%2Fwallet",
    );
  });

  it("buildNativeSocialBrowserLoginUrl > given an unsafe callbackUrl > then it falls back to /profile", () => {
    expect(
      buildNativeSocialBrowserLoginUrl({
        frontendUrl: "https://app.gogocash.co",
        provider: "line",
        callbackUrl: "https://evil.example/steal",
      }),
    ).toBe(
      "https://app.gogocash.co/login?provider=line&nativeReturn=1&callbackUrl=%2Fprofile",
    );
  });

  it("buildNativeAuthCallbackDeepLink > given code+state > then it builds the gogocash callback deep link", () => {
    expect(
      buildNativeAuthCallbackDeepLink({
        code: "a".repeat(64),
        state: "b".repeat(32),
        callbackUrl: "/profile",
      }),
    ).toBe(
      `gogocash://auth/callback?code=${"a".repeat(64)}&state=${"b".repeat(32)}&callbackUrl=%2Fprofile`,
    );
  });

  it("mintMobileAuthHandoff > given a 201 with code+state > then it returns them", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: "c".repeat(64),
        state: "d".repeat(32),
      }),
    });

    await expect(
      mintMobileAuthHandoff({
        apiUrl: "https://api-staging.gogocash.co/",
        accessToken: "jwt.token",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).resolves.toEqual({
      code: "c".repeat(64),
      state: "d".repeat(32),
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/auth/mobile/handoff",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer jwt.token",
        }),
      }),
    );
  });

  it("mintMobileAuthHandoff > given a non-OK response > then it throws", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: false });

    await expect(
      mintMobileAuthHandoff({
        apiUrl: "https://api-staging.gogocash.co",
        accessToken: "jwt.token",
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow("Mobile auth handoff mint failed.");
  });
});
