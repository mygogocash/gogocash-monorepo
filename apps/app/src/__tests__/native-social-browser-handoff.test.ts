import { describe, expect, it, vi } from "vitest";

import {
  BROWSER_SOCIAL_PROVIDER_IDS,
  buildNativeAuthCallbackDeepLink,
  buildNativeSocialBrowserLoginUrl,
  consumePendingMobileAuthHandoff,
  isBrowserSocialProviderId,
  mintMobileAuthHandoff,
  prepareNativeSocialBrowserLogin,
  requirePendingMobileAuthHandoff,
} from "@mobile/auth/nativeSocialBrowserHandoff";

const NATIVE_STATE = "b".repeat(32);
const CODE_VERIFIER = "a".repeat(64);
const CODE_CHALLENGE = "C".repeat(43);

function createPendingStore() {
  const values = new Map<string, string>();
  return {
    deleteItemAsync: vi.fn(async (key: string) => {
      values.delete(key);
    }),
    getItemAsync: vi.fn(async (key: string) => values.get(key) ?? null),
    setItemAsync: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
  };
}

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
        authMode: "login",
        codeChallenge: CODE_CHALLENGE,
        frontendUrl: "https://app-staging.gogocash.co/",
        nativeState: NATIVE_STATE,
        provider: "google",
        callbackUrl: "/wallet",
      }),
    ).toBe(
      `https://app-staging.gogocash.co/login?provider=google&nativeReturn=1&nativeState=${NATIVE_STATE}&codeChallenge=${CODE_CHALLENGE}&callbackUrl=%2Fwallet`,
    );
  });

  it("buildNativeSocialBrowserLoginUrl > given an unsafe callbackUrl > then it falls back to /profile", () => {
    expect(
      buildNativeSocialBrowserLoginUrl({
        authMode: "register",
        codeChallenge: CODE_CHALLENGE,
        frontendUrl: "https://app.gogocash.co",
        nativeState: NATIVE_STATE,
        provider: "line",
        callbackUrl: "https://evil.example/steal",
      }),
    ).toBe(
      `https://app.gogocash.co/register?provider=line&nativeReturn=1&nativeState=${NATIVE_STATE}&codeChallenge=${CODE_CHALLENGE}&callbackUrl=%2Fprofile`,
    );
  });

  it("prepareNativeSocialBrowserLogin > persists the verifier before returning a browser URL", async () => {
    const secureStore = createPendingStore();
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code_challenge: CODE_CHALLENGE,
        code_verifier: CODE_VERIFIER,
        state: NATIVE_STATE,
      }),
    });

    const url = await prepareNativeSocialBrowserLogin({
      apiUrl: "https://api.gogocash.co/",
      authMode: "register",
      callbackUrl: "/wallet",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      frontendUrl: "https://app.gogocash.co",
      now: () => 1_000,
      provider: "google",
      secureStore,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.gogocash.co/auth/mobile/init",
      expect.objectContaining({ method: "POST" }),
    );
    expect(secureStore.setItemAsync).toHaveBeenCalledTimes(1);
    expect(url).toContain(`/register?provider=google&nativeReturn=1`);
    await expect(
      requirePendingMobileAuthHandoff(NATIVE_STATE, {
        now: () => 1_001,
        secureStore,
      }),
    ).resolves.toMatchObject({
      authMode: "register",
      callbackPath: "/wallet",
      state: NATIVE_STATE,
      verifier: CODE_VERIFIER,
    });
  });

  it("pending handoff > rejects injected/expired state and consumes only the matching attempt", async () => {
    const secureStore = createPendingStore();
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code_challenge: CODE_CHALLENGE,
        code_verifier: CODE_VERIFIER,
        state: NATIVE_STATE,
      }),
    });
    await prepareNativeSocialBrowserLogin({
      apiUrl: "https://api.gogocash.co",
      authMode: "login",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      frontendUrl: "https://app.gogocash.co",
      now: () => 1_000,
      provider: "line",
      secureStore,
    });

    await expect(
      requirePendingMobileAuthHandoff("d".repeat(32), {
        now: () => 1_001,
        secureStore,
      }),
    ).rejects.toThrow("did not originate on this device");
    await expect(
      requirePendingMobileAuthHandoff(NATIVE_STATE, {
        now: () => 1_000 + 10 * 60 * 1_000,
        secureStore,
      }),
    ).rejects.toThrow("missing or expired");

    await prepareNativeSocialBrowserLogin({
      apiUrl: "https://api.gogocash.co",
      authMode: "login",
      fetchImpl: fetchImpl as unknown as typeof fetch,
      frontendUrl: "https://app.gogocash.co",
      provider: "line",
      secureStore,
    });
    await consumePendingMobileAuthHandoff(NATIVE_STATE, { secureStore });
    await expect(
      requirePendingMobileAuthHandoff(NATIVE_STATE, { secureStore }),
    ).rejects.toThrow("missing or expired");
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
        codeChallenge: CODE_CHALLENGE,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        nativeState: "d".repeat(32),
      }),
    ).resolves.toEqual({
      code: "c".repeat(64),
      state: "d".repeat(32),
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api-staging.gogocash.co/auth/mobile/handoff",
      expect.objectContaining({
        body: JSON.stringify({
          code_challenge: CODE_CHALLENGE,
          state: "d".repeat(32),
        }),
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
        codeChallenge: CODE_CHALLENGE,
        fetchImpl: fetchImpl as unknown as typeof fetch,
        nativeState: NATIVE_STATE,
      }),
    ).rejects.toThrow("Mobile auth handoff mint failed.");
  });
});
