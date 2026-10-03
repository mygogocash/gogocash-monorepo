import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clearMobileAppSession,
  mobileSessionStorageKey,
  type MobileSessionStore,
} from "@mobile/auth/session";

/*
 * Contract v0 §10.6 (c): logout and the 401 session teardown delete both MWA
 * auth_token keys of the signed-in user. SecureStore cannot list keys, so the
 * teardown reads the account id from the raw (ungated) session item before
 * the session is deleted; it never reads through the biometric gate.
 */

const platformState = vi.hoisted(() => ({
  OS: "android" as "android" | "ios" | "web",
}));
const secureStoreMock = vi.hoisted(() => ({
  getItemAsync: vi.fn(async (_key: string): Promise<string | null> => null),
}));
const clearMobileWalletAuthTokens = vi.hoisted(() =>
  vi.fn(async (_userId: string) => {}),
);

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: platformState.OS };
    },
  };
});
vi.mock("expo-secure-store", () => secureStoreMock);
vi.mock("@mobile/solana/mobileWallet.tokenStore", () => ({
  clearMobileWalletAuthTokens,
}));
vi.mock("@mobile/auth/nativeSocialBrowserHandoff", () => ({
  clearPendingMobileAuthHandoff: vi.fn(async () => {}),
}));
vi.mock("@mobile/auth/firebaseClient", () => ({
  signOutFirebaseClient: vi.fn(async () => {}),
}));
vi.mock("@mobile/auth/firebaseIdTokenCache", () => ({
  clearFirebaseIdTokenCache: vi.fn(),
}));
vi.mock("@mobile/gototrack/detectorInstance", () => ({
  gototrackDetector: { kind: "test-detector" },
}));
vi.mock("@mobile/gototrack/syncBackgroundPromptMonitorConfig", () => ({
  syncBackgroundPromptMonitorConfig: vi.fn(async () => {}),
}));
vi.mock("@mobile/auth/lineLogin", () => ({
  clearLineAuthState: vi.fn(async () => {}),
}));

function sessionStore(matched = true): MobileSessionStore & {
  clearSession: ReturnType<typeof vi.fn>;
} {
  return {
    getSession: vi.fn(async () => ({ _id: "user-1", access_token: "token-1" })),
    setSession: vi.fn(),
    clearSession: vi.fn(async () => {}),
    clearSessionIfAccessTokenMatches: vi.fn(async () => matched),
  };
}

function storeRawSession(value: string | null) {
  secureStoreMock.getItemAsync.mockImplementation(async (key: string) =>
    key === mobileSessionStorageKey ? value : null,
  );
}

describe("logout teardown clears the Solana MWA auth_token (§10.6 c)", () => {
  afterEach(() => {
    platformState.OS = "android";
    vi.clearAllMocks();
  });

  it("explicit logout deletes the signed-in user's keys, reading the id before the session is cleared", async () => {
    storeRawSession(JSON.stringify({ _id: " user-1 ", access_token: "t" }));
    const store = sessionStore();

    await expect(
      clearMobileAppSession({ secureStore: store, webStore: null }),
    ).resolves.toBe(true);

    expect(clearMobileWalletAuthTokens).toHaveBeenCalledExactlyOnceWith(
      "user-1",
    );
    const readOrder = secureStoreMock.getItemAsync.mock.invocationCallOrder[0];
    const clearOrder = store.clearSession.mock.invocationCallOrder[0];
    expect(readOrder).toBeLessThan(clearOrder ?? 0);
  });

  it("the 401 teardown deletes the keys once it owns the failed credential", async () => {
    storeRawSession(JSON.stringify({ _id: "user-1", access_token: "token-1" }));
    await clearMobileAppSession({
      expectedAccessToken: "token-1",
      secureStore: sessionStore(true),
      webStore: null,
    });
    expect(clearMobileWalletAuthTokens).toHaveBeenCalledExactlyOnceWith(
      "user-1",
    );
  });

  it("a stale 401 that no longer owns the session leaves the keys alone", async () => {
    storeRawSession(JSON.stringify({ _id: "user-1", access_token: "newer" }));
    await expect(
      clearMobileAppSession({
        expectedAccessToken: "token-1",
        secureStore: sessionStore(false),
        webStore: null,
      }),
    ).resolves.toBe(false);
    expect(clearMobileWalletAuthTokens).not.toHaveBeenCalled();
  });

  it("does nothing when the stored session has no account id", async () => {
    storeRawSession(JSON.stringify({ access_token: "t" }));
    await clearMobileAppSession({
      secureStore: sessionStore(),
      webStore: null,
    });
    expect(clearMobileWalletAuthTokens).not.toHaveBeenCalled();
  });

  it("reports a failed key delete as an incomplete teardown", async () => {
    storeRawSession(JSON.stringify({ _id: "user-1", access_token: "t" }));
    clearMobileWalletAuthTokens.mockRejectedValue(new Error("keystore"));
    await expect(
      clearMobileAppSession({ secureStore: sessionStore(), webStore: null }),
    ).rejects.toMatchObject({ name: "MobileSessionTeardownError" });
    expect(clearMobileWalletAuthTokens).toHaveBeenCalledTimes(2);
    clearMobileWalletAuthTokens.mockReset();
  });

  it.each(["ios", "web"] as const)(
    "never reads SecureStore for it on %s",
    async (os) => {
      platformState.OS = os;
      storeRawSession(JSON.stringify({ _id: "user-1", access_token: "t" }));
      await clearMobileAppSession({
        secureStore: sessionStore(),
        webStore: null,
      });
      expect(clearMobileWalletAuthTokens).not.toHaveBeenCalled();
      expect(secureStoreMock.getItemAsync).not.toHaveBeenCalledWith(
        mobileSessionStorageKey,
      );
    },
  );
});
