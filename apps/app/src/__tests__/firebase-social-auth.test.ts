// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";
import {
  FIREBASE_SOCIAL_REDIRECT_PENDING_CODE,
  FirebaseSocialRedirectStartedError,
  completeFirebaseSocialRedirect,
  isFirebaseSocialProviderId,
  shouldPreferFirebaseRedirect,
  signInWithSocialProvider,
} from "@mobile/auth/firebaseSocialAuth";
import { markPendingFirebaseSocialRedirect } from "@mobile/auth/pendingFirebaseSocialRedirect";

vi.mock("react-native", () => ({
  Platform: { OS: "web" },
}));

const signInWithPopup = vi.fn();
const signInWithRedirect = vi.fn();
const getRedirectResult = vi.fn();
const getIdToken = vi.fn();
const signOut = vi.fn();
const setGoogleCustomParameters = vi.fn();

vi.mock("firebase/auth", () => ({
  FacebookAuthProvider: class FacebookAuthProvider {},
  GoogleAuthProvider: class GoogleAuthProvider {
    setCustomParameters = (...args: unknown[]) => setGoogleCustomParameters(...args);
  },
  OAuthProvider: class OAuthProvider {
    addScope = vi.fn();
    constructor(public providerId: string) {}
  },
  signInWithPopup: (...args: unknown[]) => signInWithPopup(...args),
  signInWithRedirect: (...args: unknown[]) => signInWithRedirect(...args),
  getRedirectResult: (...args: unknown[]) => getRedirectResult(...args),
  signOut: (...args: unknown[]) => signOut(...args),
}));

const authState = vi.hoisted(() => ({
  currentUser: null as { getIdToken: ReturnType<typeof vi.fn> } | null,
}));

vi.mock("@mobile/auth/firebaseClient", () => ({
  getClientAuth: () => ({ kind: "auth", get currentUser() {
    return authState.currentUser;
  } }),
  isFirebaseConfigured: vi.fn(() => true),
}));

describe("shouldPreferFirebaseRedirect (#990)", () => {
  it("given iPhone Safari UA > then prefers redirect", () => {
    expect(
      shouldPreferFirebaseRedirect(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe(true);
  });

  it("given desktop Chrome UA > then keeps popup", () => {
    expect(
      shouldPreferFirebaseRedirect(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        0,
      ),
    ).toBe(false);
  });

  it("given iPadOS desktop UA with touch > then prefers redirect", () => {
    expect(
      shouldPreferFirebaseRedirect(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
        5,
      ),
    ).toBe(true);
  });

  it("given Android Chrome mobile UA > then prefers redirect (Facebook/Google popup flaky)", () => {
    expect(
      shouldPreferFirebaseRedirect(
        "Mozilla/5.0 (Linux; Android 14; Seeker) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      ),
    ).toBe(true);
  });

  it("given Android tablet UA without Mobile token > then keeps popup", () => {
    expect(
      shouldPreferFirebaseRedirect(
        "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      ),
    ).toBe(false);
  });
});

describe("firebaseSocialAuth", () => {
  beforeEach(() => {
    signInWithPopup.mockReset();
    signInWithRedirect.mockReset();
    getRedirectResult.mockReset();
    getIdToken.mockReset();
    signOut.mockReset();
    signOut.mockResolvedValue(undefined);
    setGoogleCustomParameters.mockReset();
    authState.currentUser = null;
    sessionStorage.clear();
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    });
    Object.defineProperty(window.navigator, "maxTouchPoints", {
      configurable: true,
      value: 0,
    });
  });

  it("isFirebaseSocialProviderId > recognizes supported Firebase OAuth providers", () => {
    expect(isFirebaseSocialProviderId("google")).toBe(true);
    expect(isFirebaseSocialProviderId("telegram")).toBe(false);
  });

  it("signInWithSocialProvider > returns a Firebase ID token after popup sign-in", async () => {
    signInWithPopup.mockResolvedValue({
      user: { getIdToken: getIdToken.mockResolvedValue("social-id-token") },
    });

    await expect(signInWithSocialProvider("google")).resolves.toEqual({
      idToken: "social-id-token",
    });
    expect(signInWithPopup).toHaveBeenCalled();
    expect(setGoogleCustomParameters).toHaveBeenCalledWith({
      prompt: "select_account",
    });
    expect(signInWithRedirect).not.toHaveBeenCalled();
  });

  it("signInWithSocialProvider > on iPhone Safari > starts redirect and throws pending", async () => {
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1",
    });
    signInWithRedirect.mockResolvedValue(undefined);

    await expect(signInWithSocialProvider("google")).rejects.toMatchObject({
      name: "FirebaseSocialRedirectStartedError",
      code: FIREBASE_SOCIAL_REDIRECT_PENDING_CODE,
    });
    expect(signInWithRedirect).toHaveBeenCalled();
    expect(signInWithPopup).not.toHaveBeenCalled();
  });

  it("signInWithSocialProvider > on Android Chrome mobile > Facebook uses redirect without forceRedirect", async () => {
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (Linux; Android 14; Seeker) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
    });
    signInWithRedirect.mockResolvedValue(undefined);

    await expect(signInWithSocialProvider("facebook")).rejects.toBeInstanceOf(
      FirebaseSocialRedirectStartedError,
    );
    expect(signInWithRedirect).toHaveBeenCalled();
    expect(signInWithPopup).not.toHaveBeenCalled();
  });

  it("signInWithSocialProvider > when popup is blocked > falls back to redirect", async () => {
    signInWithPopup.mockRejectedValue(
      Object.assign(new Error("Popup blocked"), { code: "auth/popup-blocked" }),
    );
    signInWithRedirect.mockResolvedValue(undefined);

    await expect(signInWithSocialProvider("google")).rejects.toBeInstanceOf(
      FirebaseSocialRedirectStartedError,
    );
    expect(signInWithRedirect).toHaveBeenCalled();
  });

  it("signInWithSocialProvider > given forceRedirect on Android Chrome > skips popup and starts redirect", async () => {
    Object.defineProperty(window.navigator, "userAgent", {
      configurable: true,
      value:
        "Mozilla/5.0 (Linux; Android 14; Seeker) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
    });
    signInWithRedirect.mockResolvedValue(undefined);

    await expect(
      signInWithSocialProvider("google", { forceRedirect: true }),
    ).rejects.toBeInstanceOf(FirebaseSocialRedirectStartedError);
    expect(signInWithRedirect).toHaveBeenCalled();
    expect(signInWithPopup).not.toHaveBeenCalled();
    expect(
      sessionStorage.getItem("gogocash.firebaseSocial.redirectPending.google"),
    ).toContain('"attemptId":"web"');
  });

  it("signInWithSocialProvider > throws when Firebase is not configured", async () => {
    const { isFirebaseConfigured } = await import("@mobile/auth/firebaseClient");
    vi.mocked(isFirebaseConfigured).mockReturnValueOnce(false);

    await expect(signInWithSocialProvider("google")).rejects.toMatchObject({
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
  });

  it("completeFirebaseSocialRedirect > given a pending result > returns the id token", async () => {
    markPendingFirebaseSocialRedirect("google");
    getRedirectResult.mockResolvedValue({
      user: { getIdToken: getIdToken.mockResolvedValue("redirect-id-token") },
    });

    await expect(
      completeFirebaseSocialRedirect({ providerId: "google" }),
    ).resolves.toEqual({
      idToken: "redirect-id-token",
    });
  });

  it("completeFirebaseSocialRedirect > given no pending result > returns null", async () => {
    getRedirectResult.mockResolvedValue(null);
    await expect(
      completeFirebaseSocialRedirect({ providerId: "google" }),
    ).resolves.toBeNull();
  });

  it("completeFirebaseSocialRedirect > given null redirect but currentUser > returns that id token", async () => {
    markPendingFirebaseSocialRedirect("google", "native-state-b");
    getRedirectResult.mockResolvedValue(null);
    authState.currentUser = {
      getIdToken: getIdToken.mockResolvedValue("persisted-id-token"),
    };

    await expect(
      completeFirebaseSocialRedirect({
        clearUnboundUser: true,
        providerId: "google",
        redirectAttemptId: "native-state-b",
      }),
    ).resolves.toEqual({
      idToken: "persisted-id-token",
    });
  });

  it("completeFirebaseSocialRedirect > fresh native attempt rejects and clears stale Safari account", async () => {
    getRedirectResult.mockResolvedValue(null);
    authState.currentUser = {
      getIdToken: getIdToken.mockResolvedValue("attacker-account-a-token"),
    };

    await expect(
      completeFirebaseSocialRedirect({
        clearUnboundUser: true,
        providerId: "google",
        redirectAttemptId: "fresh-native-state-b",
      }),
    ).resolves.toBeNull();
    expect(getIdToken).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalledTimes(1);
  });
});
